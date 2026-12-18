import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  DEVICE_PROTOCOL_VERSION,
  DEVICE_TOOL_NAMES,
  type DeviceApprovalMode,
  type DeviceCapability,
  type DeviceControlSiteSettings,
  type DevicePlatform,
  type DeviceServerMessage,
  type DeviceSummary,
  type DeviceToolCancelReason,
  type DeviceToolContent,
  type DeviceToolDescriptor,
  type DeviceToolError,
  type DeviceToolName,
  type DeviceToolOutputStream,
  type DeviceToolResult,
  type DeviceToolRisk,
} from '../shared/device-protocol.js';
import { getSiteSettings, getUserConversation } from './db.js';

export interface ModelDeviceTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AttachedDeviceInfo {
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  online: boolean;
  capabilities: Partial<Record<DeviceCapability, boolean>>;
  tools: string[];
}

export interface CallDeviceToolOptions {
  userId: string;
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
  onOutput?: (stream: 'stdout' | 'stderr' | 'log', chunk: string) => void;
  signal?: AbortSignal;
}

interface RegisteredDevice {
  userId: string;
  deviceId: string;
  ws: WebSocket | null;
  online: boolean;
  name: string;
  platform: DevicePlatform;
  capabilities: Partial<Record<DeviceCapability, boolean>>;
  tools: DeviceToolDescriptor[];
  approvalMode: DeviceApprovalMode;
  attached: Set<string>;
  offlineTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingDeviceRequest {
  requestId: string;
  userId: string;
  deviceId: string;
  conversationId: string;
  ws: WebSocket;
  timer: ReturnType<typeof setTimeout>;
  onOutput?: (stream: DeviceToolOutputStream, chunk: string) => void;
  resolve: (result: DeviceToolResult) => void;
  cleanupAbort?: () => void;
}

const ATTACHMENT_GRACE_MS = 10 * 60 * 1000;
const MAX_DEVICE_LABEL_LENGTH = 64;
const KNOWN_DEVICE_TOOL_NAMES = new Set<string>(DEVICE_TOOL_NAMES);

function sanitizeDeviceLabel(raw: string, maxLen = MAX_DEVICE_LABEL_LENGTH): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

const VALID_PLATFORMS = new Set<DevicePlatform>(['linux', 'windows', 'macos', 'android']);
const VALID_APPROVAL_MODES = new Set<DeviceApprovalMode>([
  'confirm_risky',
  'approve_all',
  'full_trust',
]);
const VALID_CAPABILITIES = new Set<DeviceCapability>([
  'shell',
  'files',
  'screen',
  'input',
  'uiTree',
  'apps',
  'info',
]);
const VALID_RISKS = new Set<DeviceToolRisk>(['read', 'write', 'dangerous']);
const VALID_OUTPUT_STREAMS = new Set<DeviceToolOutputStream>(['stdout', 'stderr', 'log']);
const DEVICE_TOOL_CAPABILITY_MAP: Record<DeviceToolName, DeviceCapability> = {
  device_info: 'info',
  shell_exec: 'shell',
  fs_list: 'files',
  fs_read: 'files',
  fs_write: 'files',
  fs_delete: 'files',
  fs_download: 'files',
  screen_capture: 'screen',
  input_click: 'input',
  input_type: 'input',
  input_key: 'input',
  input_scroll: 'input',
  input_drag: 'input',
  ui_tree: 'uiTree',
  ui_action: 'uiTree',
  app_launch: 'apps',
  app_install: 'apps',
};

function getCapabilityForDeviceTool(toolName: string): DeviceCapability | undefined {
  if (!Object.prototype.hasOwnProperty.call(DEVICE_TOOL_CAPABILITY_MAP, toolName)) {
    return undefined;
  }
  return DEVICE_TOOL_CAPABILITY_MAP[toolName as DeviceToolName];
}
const VALID_ERROR_CODES = new Set<DeviceToolError['code']>([
  'denied_by_user',
  'capability_disabled',
  'not_supported',
  'invalid_args',
  'timeout',
  'cancelled',
  'execution_failed',
  'device_offline',
  'outside_scope',
]);

// userId -> deviceId -> RegisteredDevice
const userDevices = new Map<string, Map<string, RegisteredDevice>>();
// requestId -> PendingDeviceRequest
const pendingRequests = new Map<string, PendingDeviceRequest>();
// State change listeners notified on register/unregister/attach/detach/disconnect/expiry
const stateChangeListeners = new Set<(userId: string) => void>();

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function sendWsMessage(ws: WebSocket | null, payload: DeviceServerMessage): boolean {
  if (!ws) return false;
  const openState = typeof ws.OPEN === 'number' ? ws.OPEN : 1;
  if (ws.readyState !== openState) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function notifyDeviceStateChange(userId: string): void {
  for (const listener of stateChangeListeners) {
    try {
      listener(userId);
    } catch {
      // Ignore listener failures so registry state stays consistent
    }
  }
}

function toDeviceSummary(device: RegisteredDevice): DeviceSummary {
  return {
    deviceId: device.deviceId,
    name: device.name,
    platform: device.platform,
    online: device.online,
    attachedConversationIds: Array.from(device.attached),
  };
}

function resolvePendingRequest(requestId: string, result: DeviceToolResult): boolean {
  const req = pendingRequests.get(requestId);
  if (!req) return false;
  pendingRequests.delete(requestId);
  clearTimeout(req.timer);
  req.cleanupAbort?.();
  req.resolve(result);
  return true;
}

function rejectPendingForPredicate(
  predicate: (req: PendingDeviceRequest) => boolean,
  error: DeviceToolError,
  cancelReason?: DeviceToolCancelReason
): void {
  for (const [requestId, req] of Array.from(pendingRequests.entries())) {
    if (!predicate(req)) continue;
    if (cancelReason) {
      sendWsMessage(req.ws, {
        type: 'device_tool_cancel',
        requestId,
        reason: cancelReason,
      });
    }
    resolvePendingRequest(requestId, { ok: false, error });
  }
}

function sanitizeCapabilities(raw: unknown): Partial<Record<DeviceCapability, boolean>> {
  if (!isPlainObject(raw)) return {};
  const result: Partial<Record<DeviceCapability, boolean>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (VALID_CAPABILITIES.has(k as DeviceCapability) && typeof v === 'boolean') {
      result[k as DeviceCapability] = v;
    }
  }
  return result;
}

function parseTools(raw: unknown): DeviceToolDescriptor[] | null {
  if (!Array.isArray(raw)) return null;
  const parsed: DeviceToolDescriptor[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) return null;
    if (!KNOWN_DEVICE_TOOL_NAMES.has(name)) continue;
    if (typeof item.description !== 'string') return null;
    if (!isPlainObject(item.inputSchema)) return null;
    if (!VALID_CAPABILITIES.has(item.capability as DeviceCapability)) return null;
    if (!VALID_RISKS.has(item.risk as DeviceToolRisk)) return null;
    parsed.push({
      name,
      description: item.description,
      inputSchema: { ...item.inputSchema },
      capability: item.capability as DeviceCapability,
      risk: item.risk as DeviceToolRisk,
    });
  }
  return parsed;
}

function sanitizeToolContent(raw: unknown): DeviceToolContent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: DeviceToolContent[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string') {
      items.push({ type: 'text', text: item.text });
    } else if (
      item.type === 'image' &&
      typeof item.mimeType === 'string' &&
      typeof item.data === 'string'
    ) {
      items.push({ type: 'image', mimeType: item.mimeType, data: item.data });
    }
  }
  return items;
}

function sanitizeToolError(raw: unknown): DeviceToolError {
  if (
    isPlainObject(raw) &&
    VALID_ERROR_CODES.has(raw.code as DeviceToolError['code']) &&
    typeof raw.message === 'string'
  ) {
    return {
      code: raw.code as DeviceToolError['code'],
      message: raw.message,
    };
  }
  return { code: 'execution_failed', message: 'Device tool execution failed' };
}

function getAttachedOnlineDeviceEntries(userId: string, conversationId: string): RegisteredDevice[] {
  const userMap = userDevices.get(userId);
  if (!userMap) return [];
  const attached: RegisteredDevice[] = [];
  for (const device of userMap.values()) {
    if (device.online && device.ws && device.attached.has(conversationId)) {
      attached.push(device);
    }
  }
  return attached;
}

function handleDeviceRegister(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const rawDeviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';

  if (!getDeviceControlSettings().enabled) {
    sendWsMessage(ws, {
      type: 'device_register_rejected',
      deviceId: rawDeviceId,
      reason: 'disabled_by_admin',
    });
    return;
  }

  if (msg.protocolVersion !== DEVICE_PROTOCOL_VERSION) {
    sendWsMessage(ws, {
      type: 'device_register_rejected',
      deviceId: rawDeviceId,
      reason: 'unsupported_protocol',
    });
    return;
  }

  const rawName = typeof msg.name === 'string' ? msg.name : '';
  const name = sanitizeDeviceLabel(rawName, MAX_DEVICE_LABEL_LENGTH);
  const deviceId = sanitizeDeviceLabel(rawDeviceId, MAX_DEVICE_LABEL_LENGTH);
  const platform = msg.platform as DevicePlatform;
  const approvalMode = msg.approvalMode as DeviceApprovalMode;
  const tools = parseTools(msg.tools);

  if (
    !rawDeviceId ||
    rawDeviceId !== deviceId ||
    !name ||
    !VALID_PLATFORMS.has(platform) ||
    !VALID_APPROVAL_MODES.has(approvalMode) ||
    !isPlainObject(msg.capabilities) ||
    tools === null
  ) {
    sendWsMessage(ws, {
      type: 'device_register_rejected',
      deviceId: rawDeviceId,
      reason: 'invalid',
    });
    return;
  }

  let userMap = userDevices.get(userId);
  if (!userMap) {
    userMap = new Map();
    userDevices.set(userId, userMap);
  }

  const existing = userMap.get(rawDeviceId);
  if (existing) {
    if (existing.offlineTimer) {
      clearTimeout(existing.offlineTimer);
      existing.offlineTimer = null;
    }
    if (existing.ws && existing.ws !== ws) {
      const oldWs = existing.ws;
      rejectPendingForPredicate(
        (req) => req.userId === userId && req.deviceId === rawDeviceId && req.ws === oldWs,
        { code: 'device_offline', message: 'Device re-registered on another connection' }
      );
    }
  }

  const attached = existing ? existing.attached : new Set<string>();
  const record: RegisteredDevice = {
    userId,
    deviceId: rawDeviceId,
    ws,
    online: true,
    name,
    platform,
    capabilities: sanitizeCapabilities(msg.capabilities),
    tools,
    approvalMode,
    attached,
    offlineTimer: null,
  };
  userMap.set(rawDeviceId, record);

  sendWsMessage(ws, {
    type: 'device_registered',
    deviceId: rawDeviceId,
    attachedConversationIds: Array.from(attached),
  });
  notifyDeviceStateChange(userId);
}

function handleDeviceUnregister(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const deviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';
  if (!deviceId) return;
  const userMap = userDevices.get(userId);
  const existing = userMap?.get(deviceId);
  if (!existing) return;
  if (existing.online && existing.ws !== ws) return;

  if (existing.offlineTimer) {
    clearTimeout(existing.offlineTimer);
    existing.offlineTimer = null;
  }
  rejectPendingForPredicate(
    (req) => req.userId === userId && req.deviceId === deviceId,
    { code: 'device_offline', message: 'Device unregistered' }
  );

  userMap!.delete(deviceId);
  if (userMap!.size === 0) {
    userDevices.delete(userId);
  }
  notifyDeviceStateChange(userId);
}

function handleDeviceAttach(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const deviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';
  const conversationId = typeof msg.conversationId === 'string' ? msg.conversationId.trim() : '';
  if (!deviceId || !conversationId) return;
  if (!getDeviceControlSettings().enabled) return;

  const existing = userDevices.get(userId)?.get(deviceId);
  if (!existing || !existing.online || existing.ws !== ws) return;

  const conv = getUserConversation(conversationId, userId);
  if (!conv) return;

  if (!existing.attached.has(conversationId)) {
    existing.attached.add(conversationId);
    notifyDeviceStateChange(userId);
  }
}

function handleDeviceDetach(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const deviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';
  const conversationId = typeof msg.conversationId === 'string' ? msg.conversationId.trim() : '';
  if (!deviceId || !conversationId) return;

  const existing = userDevices.get(userId)?.get(deviceId);
  if (!existing || !existing.online || existing.ws !== ws) return;

  if (existing.attached.delete(conversationId)) {
    rejectPendingForPredicate(
      (req) =>
        req.userId === userId &&
        req.deviceId === deviceId &&
        req.conversationId === conversationId,
      { code: 'cancelled', message: 'Device detached from conversation' }
    );
    notifyDeviceStateChange(userId);
  }
}

function handleDeviceToolOutput(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
  if (!requestId) return;
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  if (pending.ws !== ws || pending.userId !== userId) return;

  const stream = msg.stream as DeviceToolOutputStream;
  if (!VALID_OUTPUT_STREAMS.has(stream) || typeof msg.chunk !== 'string') return;

  try {
    pending.onOutput?.(stream, msg.chunk);
  } catch {
    // Ignore downstream streaming errors
  }
}

function handleDeviceToolResult(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
  if (!requestId) return;
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  if (pending.ws !== ws || pending.userId !== userId) return;

  const ok = Boolean(msg.ok);
  const content = sanitizeToolContent(msg.content);
  const meta = isPlainObject(msg.meta) ? msg.meta : undefined;
  const result: DeviceToolResult = ok
    ? { ok: true, ...(content ? { content } : {}), ...(meta ? { meta } : {}) }
    : {
        ok: false,
        ...(content ? { content } : {}),
        ...(meta ? { meta } : {}),
        error: sanitizeToolError(msg.error),
      };

  resolvePendingRequest(requestId, result);
}

export function handleDeviceWsMessage(
  ws: WebSocket,
  client: { userId: string },
  msg: unknown
): boolean {
  if (!isPlainObject(msg) || typeof msg.type !== 'string') return false;
  if (!msg.type.startsWith('device_')) return false;

  switch (msg.type) {
    case 'device_register':
      handleDeviceRegister(ws, client.userId, msg);
      return true;
    case 'device_unregister':
      handleDeviceUnregister(ws, client.userId, msg);
      return true;
    case 'device_attach':
      handleDeviceAttach(ws, client.userId, msg);
      return true;
    case 'device_detach':
      handleDeviceDetach(ws, client.userId, msg);
      return true;
    case 'device_tool_output':
      handleDeviceToolOutput(ws, client.userId, msg);
      return true;
    case 'device_tool_result':
      handleDeviceToolResult(ws, client.userId, msg);
      return true;
    default:
      return true;
  }
}

export function handleDeviceSocketClosed(ws: WebSocket): void {
  rejectPendingForPredicate(
    (req) => req.ws === ws,
    { code: 'device_offline', message: 'Device disconnected' }
  );

  const affectedUsers = new Set<string>();
  for (const [userId, userMap] of userDevices.entries()) {
    for (const device of userMap.values()) {
      if (device.ws !== ws) continue;
      device.online = false;
      device.ws = null;
      if (device.offlineTimer) {
        clearTimeout(device.offlineTimer);
      }
      device.offlineTimer = setTimeout(() => {
        if (device.online) return;
        const currentUserMap = userDevices.get(userId);
        if (!currentUserMap) return;
        if (currentUserMap.get(device.deviceId) !== device) return;
        device.attached.clear();
        currentUserMap.delete(device.deviceId);
        if (currentUserMap.size === 0) {
          userDevices.delete(userId);
        }
        notifyDeviceStateChange(userId);
      }, ATTACHMENT_GRACE_MS);
      device.offlineTimer.unref?.();
      affectedUsers.add(userId);
    }
  }

  for (const userId of affectedUsers) {
    notifyDeviceStateChange(userId);
  }
}

export function getAttachedDevices(userId: string, conversationId: string): DeviceSummary[] {
  return getAttachedOnlineDeviceEntries(userId, conversationId).map(toDeviceSummary);
}

export function getAttachedDeviceDetails(
  userId: string,
  conversationId: string
): AttachedDeviceInfo[] {
  const settings = getDeviceControlSettings();
  if (!settings.enabled) return [];
  const allowedSet = settings.allowedTools === null ? null : new Set(settings.allowedTools);
  return getAttachedOnlineDeviceEntries(userId, conversationId).map((d) => ({
    deviceId: sanitizeDeviceLabel(d.deviceId, MAX_DEVICE_LABEL_LENGTH),
    name: sanitizeDeviceLabel(d.name, MAX_DEVICE_LABEL_LENGTH),
    platform: d.platform,
    online: d.online,
    capabilities: { ...d.capabilities },
    tools: d.tools
      .filter(
        (t) =>
          KNOWN_DEVICE_TOOL_NAMES.has(t.name) &&
          (!allowedSet || allowedSet.has(t.name))
      )
      .map((t) => t.name),
  }));
}

export function listUserDevices(userId: string): DeviceSummary[] {
  const userMap = userDevices.get(userId);
  if (!userMap) return [];
  return Array.from(userMap.values()).map(toDeviceSummary);
}

export function listAllOnlineDevicesForAdmin(): Array<{
  userId: string;
  devices: DeviceSummary[];
}> {
  const result: Array<{ userId: string; devices: DeviceSummary[] }> = [];
  for (const [userId, userMap] of userDevices.entries()) {
    const onlineDevices = Array.from(userMap.values())
      .filter((d) => d.online)
      .map(toDeviceSummary);
    if (onlineDevices.length > 0) {
      result.push({ userId, devices: onlineDevices });
    }
  }
  return result;
}

export function getDeviceToolsForConversation(
  userId: string,
  conversationId: string
): ModelDeviceTool[] {
  const settings = getDeviceControlSettings();
  if (!settings.enabled) return [];

  const tools: ModelDeviceTool[] = [
    {
      name: 'device_list',
      description:
        "List the user's own remote devices (computers, laptops, phones) currently attached and online for this conversation, including their supported tools and input schemas. Use device tools — not the server sandbox shell — to inspect or act on the user's own machine.",
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'device_call',
      description:
        'Call a tool on one of the user\'s own remote devices attached to this conversation (not on the Ensemble server sandbox). If no device is attached yet, the user must attach one using "Share this device". Call device_list first to see attached devices and their supported tools and input schemas.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            enum: [...DEVICE_TOOL_NAMES],
            description: 'Canonical tool name from device_list (e.g. shell_exec, fs_list, screen_capture).',
          },
          args: {
            type: 'object',
            description: 'Tool arguments matching the input schema reported by device_list.',
          },
          device: {
            type: 'string',
            description:
              'Target device ID or name. Optional when one device is attached; required when multiple devices are attached.',
          },
        },
        required: ['tool'],
      },
    },
  ];

  const attached = getAttachedOnlineDeviceEntries(userId, conversationId);
  if (attached.length === 0) return tools;

  const allowedSet = settings.allowedTools === null ? null : new Set(settings.allowedTools);
  const byToolName = new Map<string, ModelDeviceTool>();

  for (const device of attached) {
    for (const desc of device.tools) {
      if (desc.name === 'list' || desc.name === 'call') continue;
      if (allowedSet && !allowedSet.has(desc.name)) continue;

      const baseSchema = isPlainObject(desc.inputSchema) ? desc.inputSchema : {};
      const baseProperties = isPlainObject(baseSchema.properties) ? baseSchema.properties : {};
      const existing = byToolName.get(desc.name);
      if (existing) {
        const existingProps = isPlainObject(existing.inputSchema.properties)
          ? existing.inputSchema.properties
          : {};
        existing.inputSchema = {
          ...existing.inputSchema,
          properties: {
            ...baseProperties,
            ...existingProps,
          },
        };
        continue;
      }

      const inputSchema: Record<string, unknown> = {
        ...baseSchema,
        type: 'object',
        properties: {
          ...baseProperties,
          device: {
            type: 'string',
            description:
              'Target device ID or name. Optional when one device is attached; required when multiple devices are attached.',
          },
        },
      };

      byToolName.set(desc.name, {
        name: `device_${desc.name}`,
        description: `${desc.description} (Operates on the user's own attached remote device, not the server sandbox.)`,
        inputSchema,
      });
    }
  }

  tools.push(...byToolName.values());
  return tools;
}

function resolveTargetDevice(
  attached: RegisteredDevice[],
  deviceArg: string
): { device?: RegisteredDevice; error?: DeviceToolError } {
  if (deviceArg) {
    const exactId = attached.find((d) => d.deviceId === deviceArg);
    if (exactId) return { device: exactId };

    const needle = deviceArg.toLowerCase();
    const nameMatches = attached.filter((d) => d.name.toLowerCase() === needle);
    if (nameMatches.length === 1) return { device: nameMatches[0] };
    if (nameMatches.length > 1) {
      return {
        error: {
          code: 'invalid_args',
          message: `Multiple attached devices match "${deviceArg}"; specify the deviceId instead.`,
        },
      };
    }
    return {
      error: {
        code: 'device_offline',
        message: `Attached device "${deviceArg}" was not found or is offline.`,
      },
    };
  }

  if (attached.length > 1) {
    return {
      error: {
        code: 'invalid_args',
        message: 'Multiple devices are attached; specify the "device" argument (deviceId or name).',
      },
    };
  }

  return { device: attached[0] };
}

export function callDeviceTool(opts: CallDeviceToolOptions): Promise<DeviceToolResult> {
  const settings = getDeviceControlSettings();
  if (!settings.enabled) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'capability_disabled',
        message: 'Remote device control is disabled by administrator.',
      },
    });
  }

  if (opts.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      error: { code: 'cancelled', message: 'Turn cancelled' },
    });
  }

  const attached = getAttachedOnlineDeviceEntries(opts.userId, opts.conversationId);

  if (opts.tool === 'device_list') {
    const payload = attached.map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      platform: d.platform,
      online: d.online,
      capabilities: d.capabilities,
      approvalMode: d.approvalMode,
      tools: d.tools
        .filter(
          (t) =>
            t.name !== 'list' &&
            t.name !== 'call' &&
            (settings.allowedTools === null || settings.allowedTools.includes(t.name))
        )
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          capability: t.capability,
          risk: t.risk,
        })),
    }));
    return Promise.resolve({
      ok: true,
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    });
  }

  let toolName: string;
  let forwardArgsSource: Record<string, unknown>;
  let deviceArg: string;

  if (opts.tool === 'device_call') {
    const rawTool = typeof opts.args?.tool === 'string' ? opts.args.tool.trim() : '';
    if (!rawTool) {
      return Promise.resolve({
        ok: false,
        error: { code: 'invalid_args', message: 'Missing required "tool" argument for device_call.' },
      });
    }
    if (opts.args?.args !== undefined && !isPlainObject(opts.args.args)) {
      return Promise.resolve({
        ok: false,
        error: { code: 'invalid_args', message: 'The "args" field for device_call must be an object.' },
      });
    }

    const canonicalSet = new Set<string>(DEVICE_TOOL_NAMES as readonly string[]);
    if (canonicalSet.has(rawTool)) {
      toolName = rawTool;
    } else if (rawTool.startsWith('device_') && canonicalSet.has(rawTool.slice('device_'.length))) {
      toolName = rawTool.slice('device_'.length);
    } else {
      toolName = rawTool;
    }

    forwardArgsSource = isPlainObject(opts.args?.args) ? opts.args.args : {};
    deviceArg =
      typeof opts.args?.device === 'string' && opts.args.device.trim()
        ? opts.args.device.trim()
        : typeof forwardArgsSource.device === 'string'
          ? forwardArgsSource.device.trim()
          : '';
  } else {
    if (!opts.tool.startsWith('device_')) {
      return Promise.resolve({
        ok: false,
        error: { code: 'not_supported', message: `Unknown device tool "${opts.tool}".` },
      });
    }
    toolName = opts.tool.slice('device_'.length);
    forwardArgsSource = opts.args ?? {};
    deviceArg = typeof opts.args?.device === 'string' ? opts.args.device.trim() : '';
  }

  if (settings.allowedTools !== null && !settings.allowedTools.includes(toolName)) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'not_supported',
        message: `Tool "${toolName}" is not allowed by administrator policy.`,
      },
    });
  }

  if (attached.length === 0) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'device_offline',
        message:
          'No remote device is attached to this conversation. Ask the user to attach one using "Share this device".',
      },
    });
  }

  const resolved = resolveTargetDevice(attached, deviceArg);
  if (!resolved.device) {
    return Promise.resolve({ ok: false, error: resolved.error });
  }
  const target = resolved.device;

  if (!target.tools.some((t) => t.name === toolName)) {
    const capability = getCapabilityForDeviceTool(toolName);
    if (capability && target.capabilities[capability] === false) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'capability_disabled',
          message: `Capability "${capability}" is disabled on device "${target.name}". Enable it in the client's Remote Control settings.`,
        },
      });
    }
    return Promise.resolve({
      ok: false,
      error: {
        code: 'not_supported',
        message: `Device "${target.name}" did not advertise tool "${toolName}".`,
      },
    });
  }

  if (!target.ws) {
    return Promise.resolve({
      ok: false,
      error: { code: 'device_offline', message: 'Device socket is closed.' },
    });
  }

  const cleanArgs: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(forwardArgsSource)) {
    if (key !== 'device') {
      cleanArgs[key] = val;
    }
  }

  const requestedTimeout =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.round(opts.timeoutMs)
      : settings.toolTimeoutMs;
  const timeoutMs = Math.max(1, Math.min(requestedTimeout, settings.toolTimeoutMs));

  const requestId = `dreq_${randomUUID()}`;
  const targetWs = target.ws;

  return new Promise<DeviceToolResult>((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingRequests.has(requestId)) return;
      sendWsMessage(targetWs, {
        type: 'device_tool_cancel',
        requestId,
        reason: 'timeout',
      });
      resolvePendingRequest(requestId, {
        ok: false,
        error: {
          code: 'timeout',
          message: `Device tool "${toolName}" timed out after ${timeoutMs}ms`,
        },
      });
    }, timeoutMs);
    timer.unref?.();

    let cleanupAbort: (() => void) | undefined;
    if (opts.signal) {
      const onAbort = () => {
        if (!pendingRequests.has(requestId)) return;
        sendWsMessage(targetWs, {
          type: 'device_tool_cancel',
          requestId,
          reason: 'turn_cancelled',
        });
        resolvePendingRequest(requestId, {
          ok: false,
          error: { code: 'cancelled', message: 'Turn cancelled' },
        });
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => {
        opts.signal?.removeEventListener('abort', onAbort);
      };
    }

    pendingRequests.set(requestId, {
      requestId,
      userId: opts.userId,
      deviceId: target.deviceId,
      conversationId: opts.conversationId,
      ws: targetWs,
      timer,
      onOutput: opts.onOutput,
      resolve,
      cleanupAbort,
    });

    const sent = sendWsMessage(targetWs, {
      type: 'device_tool_call',
      requestId,
      deviceId: target.deviceId,
      conversationId: opts.conversationId,
      tool: toolName,
      args: cleanArgs,
      timeoutMs,
    });

    if (!sent) {
      resolvePendingRequest(requestId, {
        ok: false,
        error: { code: 'device_offline', message: 'Failed to send tool call to device socket.' },
      });
    }
  });
}

export function onDeviceStateChange(listener: (userId: string) => void): () => void {
  stateChangeListeners.add(listener);
  return () => {
    stateChangeListeners.delete(listener);
  };
}

export function getDeviceControlSettings(): DeviceControlSiteSettings {
  const s = getSiteSettings();
  return {
    enabled: s.deviceControlEnabled,
    toolTimeoutMs: s.deviceToolTimeoutMs,
    allowedTools: s.deviceAllowedTools,
  };
}

export function cancelDeviceCallsForConversation(
  userId: string,
  conversationId: string,
  reason: 'turn_cancelled'
): void {
  rejectPendingForPredicate(
    (req) => req.userId === userId && req.conversationId === conversationId,
    { code: 'cancelled', message: 'Turn cancelled' },
    reason
  );
}

export function cancelAllDeviceCallsOnShutdown(): void {
  rejectPendingForPredicate(
    () => true,
    { code: 'device_offline', message: 'Server shutting down' },
    'server_shutdown'
  );
}

export function _resetDeviceBridgeForTests(): void {
  for (const requestId of Array.from(pendingRequests.keys())) {
    resolvePendingRequest(requestId, {
      ok: false,
      error: { code: 'device_offline', message: 'Test reset' },
    });
  }
  for (const userMap of userDevices.values()) {
    for (const device of userMap.values()) {
      if (device.offlineTimer) {
        clearTimeout(device.offlineTimer);
        device.offlineTimer = null;
      }
    }
  }
  userDevices.clear();
  stateChangeListeners.clear();
}
