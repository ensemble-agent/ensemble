import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import type { WebSocket } from 'ws';
import {
  DEVICE_PROTOCOL_VERSION,
  DEVICE_TOOL_NAMES,
  INTERNAL_DEVICE_TRANSFER_PRIMITIVES,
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
import { getDeviceTransferLimits, getSiteSettings, getUserConversation } from './db.js';
import {
  DeviceTransferError,
  _resetDeviceTransfersForTests,
  buildTarManifest,
  cancelTransferTokensForPredicate,
  createDownloadTransferToken,
  createUploadTransferToken,
  resolveWorkspaceTransferPath,
} from './device-transfer.js';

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
  toolName: string;
  timeoutMs: number;
  awaitingApproval: boolean;
  ws: WebSocket;
  timer: ReturnType<typeof setTimeout> | null;
  onOutput?: (stream: DeviceToolOutputStream, chunk: string) => void;
  resolve: (result: DeviceToolResult) => void;
  cleanupAbort?: () => void;
}

const ATTACHMENT_GRACE_MS = 10 * 60 * 1000;
const MAX_DEVICE_LABEL_LENGTH = 64;
const KNOWN_DEVICE_TOOL_NAMES = new Set<string>(DEVICE_TOOL_NAMES);
const INTERNAL_TRANSFER_PRIMITIVE_SET = new Set<string>(INTERNAL_DEVICE_TRANSFER_PRIMITIVES);
const PUBLIC_DEVICE_TOOL_NAMES = DEVICE_TOOL_NAMES.filter(
  (name) => !INTERNAL_TRANSFER_PRIMITIVE_SET.has(name)
);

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
  fs_transfer_download: 'files',
  fs_transfer_upload: 'files',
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
  'already_exists',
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
  if (req.timer) {
    clearTimeout(req.timer);
    req.timer = null;
  }
  req.cleanupAbort?.();
  req.resolve(result);
  return true;
}

function schedulePendingTimeout(req: PendingDeviceRequest): void {
  if (req.timer) {
    clearTimeout(req.timer);
    req.timer = null;
  }
  const timer = setTimeout(() => {
    if (!pendingRequests.has(req.requestId)) return;
    if (req.awaitingApproval) return;
    sendWsMessage(req.ws, {
      type: 'device_tool_cancel',
      requestId: req.requestId,
      reason: 'timeout',
    });
    resolvePendingRequest(req.requestId, {
      ok: false,
      error: {
        code: 'timeout',
        message: `Device tool "${req.toolName}" timed out after ${req.timeoutMs}ms`,
      },
    });
  }, req.timeoutMs);
  timer.unref?.();
  req.timer = timer;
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
  cancelTransferTokensForPredicate(
    (info) => info.userId === userId && info.deviceId === deviceId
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
    cancelTransferTokensForPredicate(
      (info) =>
        info.userId === userId &&
        info.deviceId === deviceId &&
        info.conversationId === conversationId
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

function handleDeviceToolApprovalWait(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
  if (!requestId) return;
  const req = pendingRequests.get(requestId);
  if (!req) return;
  if (req.userId !== userId || req.ws !== ws) return;
  req.awaitingApproval = true;
  if (req.timer) {
    clearTimeout(req.timer);
    req.timer = null;
  }
}

function handleDeviceToolApprovalResume(
  ws: WebSocket,
  userId: string,
  msg: Record<string, unknown>
): void {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
  if (!requestId) return;
  const req = pendingRequests.get(requestId);
  if (!req) return;
  if (req.userId !== userId || req.ws !== ws) return;
  if (!req.awaitingApproval && req.timer) return;
  req.awaitingApproval = false;
  schedulePendingTimeout(req);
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
    case 'device_tool_approval_wait':
      handleDeviceToolApprovalWait(ws, client.userId, msg);
      return true;
    case 'device_tool_approval_resume':
      handleDeviceToolApprovalResume(ws, client.userId, msg);
      return true;
    case 'device_tool_result':
      handleDeviceToolResult(ws, client.userId, msg);
      return true;
    default:
      return true;
  }
}

export function handleDeviceSocketClosed(ws: WebSocket): void {
  const closedDeviceIds = new Set<string>();
  for (const [userId, userMap] of userDevices.entries()) {
    for (const device of userMap.values()) {
      if (device.ws === ws) {
        closedDeviceIds.add(`${userId}\0${device.deviceId}`);
      }
    }
  }
  rejectPendingForPredicate(
    (req) => req.ws === ws,
    { code: 'device_offline', message: 'Device disconnected' }
  );
  if (closedDeviceIds.size > 0) {
    cancelTransferTokensForPredicate((info) =>
      closedDeviceIds.has(`${info.userId}\0${info.deviceId}`)
    );
  }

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

function deviceSupportsFileTransfer(device: RegisteredDevice): boolean {
  if (device.capabilities.files !== true) return false;
  return (
    device.tools.some((t) => t.name === 'fs_transfer_download') &&
    device.tools.some((t) => t.name === 'fs_transfer_upload')
  );
}

function deviceAdvertisesTransferPrimitives(device: RegisteredDevice): boolean {
  return (
    device.tools.some((t) => t.name === 'fs_transfer_download') &&
    device.tools.some((t) => t.name === 'fs_transfer_upload')
  );
}

function isTransferPrimitiveAllowedByAdmin(
  settings: DeviceControlSiteSettings,
  primitive: 'fs_transfer_download' | 'fs_transfer_upload'
): boolean {
  return settings.allowedTools === null || settings.allowedTools.includes(primitive);
}

export function getAttachedDeviceDetails(
  userId: string,
  conversationId: string
): AttachedDeviceInfo[] {
  const settings = getDeviceControlSettings();
  if (!settings.enabled) return [];
  const allowedSet = settings.allowedTools === null ? null : new Set(settings.allowedTools);
  return getAttachedOnlineDeviceEntries(userId, conversationId).map((d) => {
    const publicTools = d.tools
      .filter(
        (t) =>
          KNOWN_DEVICE_TOOL_NAMES.has(t.name) &&
          !INTERNAL_TRANSFER_PRIMITIVE_SET.has(t.name) &&
          (!allowedSet || allowedSet.has(t.name))
      )
      .map((t) => t.name);
    if (deviceSupportsFileTransfer(d)) {
      if (isTransferPrimitiveAllowedByAdmin(settings, 'fs_transfer_download')) {
        publicTools.push('push_file');
      }
      if (isTransferPrimitiveAllowedByAdmin(settings, 'fs_transfer_upload')) {
        publicTools.push('pull_file');
      }
    }
    return {
      deviceId: sanitizeDeviceLabel(d.deviceId, MAX_DEVICE_LABEL_LENGTH),
      name: sanitizeDeviceLabel(d.name, MAX_DEVICE_LABEL_LENGTH),
      platform: d.platform,
      online: d.online,
      capabilities: { ...d.capabilities },
      tools: publicTools,
    };
  });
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
            enum: [...PUBLIC_DEVICE_TOOL_NAMES],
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
      if (INTERNAL_TRANSFER_PRIMITIVE_SET.has(desc.name)) continue;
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

  const anySupportsTransfer = attached.some((d) => deviceSupportsFileTransfer(d));
  if (anySupportsTransfer) {
    if (isTransferPrimitiveAllowedByAdmin(settings, 'fs_transfer_download')) {
      byToolName.set('push_file', {
        name: 'device_push_file',
        description:
          "Copy a file or directory directly from the agent's server workspace to the user's attached remote device. Prefer this over opening ports or ad-hoc HTTP uploads.",
        inputSchema: {
          type: 'object',
          properties: {
            source: {
              type: 'string',
              description: 'Source file or directory path inside the conversation workspace.',
            },
            destination: {
              type: 'string',
              description: 'Destination file or directory path on the target device.',
            },
            overwrite: {
              type: 'boolean',
              description: 'Overwrite existing destination file or merge into existing directory (default false).',
            },
            device: {
              type: 'string',
              description:
                'Target device ID or name. Optional when one device is attached; required when multiple devices are attached.',
            },
          },
          required: ['source', 'destination'],
        },
      });
    }
    if (isTransferPrimitiveAllowedByAdmin(settings, 'fs_transfer_upload')) {
      byToolName.set('pull_file', {
        name: 'device_pull_file',
        description:
          "Copy a file or directory directly from the user's attached remote device into the agent's server workspace. Prefer this over opening ports or ad-hoc HTTP downloads.",
        inputSchema: {
          type: 'object',
          properties: {
            source: {
              type: 'string',
              description: 'Source file or directory path on the target device.',
            },
            destination: {
              type: 'string',
              description: 'Destination file or directory path inside the conversation workspace.',
            },
            overwrite: {
              type: 'boolean',
              description: 'Overwrite existing destination file or merge into existing directory (default false).',
            },
            device: {
              type: 'string',
              description:
                'Target device ID or name. Optional when one device is attached; required when multiple devices are attached.',
            },
          },
          required: ['source', 'destination'],
        },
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
            !INTERNAL_TRANSFER_PRIMITIVE_SET.has(t.name) &&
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

  if (opts.tool === 'device_push_file' || opts.tool === 'device_pull_file') {
    return executeDeviceTransferTool(opts, settings, attached);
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

  if (INTERNAL_TRANSFER_PRIMITIVE_SET.has(toolName)) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'not_supported',
        message: `Tool "${toolName}" is an internal transfer primitive and cannot be called directly. Use device_push_file or device_pull_file instead.`,
      },
    });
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

  return dispatchDeviceToolCall({
    userId: opts.userId,
    conversationId: opts.conversationId,
    target,
    toolName,
    args: cleanArgs,
    requestedTimeoutMs: opts.timeoutMs,
    maxTimeoutMs: settings.toolTimeoutMs,
    onOutput: opts.onOutput,
    signal: opts.signal,
  });
}

function parseDeviceJsonResult(result: DeviceToolResult): Record<string, unknown> | null {
  const firstText = result.content?.find((c) => c.type === 'text')?.text;
  if (!firstText) return null;
  try {
    const parsed = JSON.parse(firstText);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function executeDeviceTransferTool(
  opts: CallDeviceToolOptions,
  settings: DeviceControlSiteSettings,
  attached: RegisteredDevice[]
): Promise<DeviceToolResult> {
  const isPush = opts.tool === 'device_push_file';
  const requiredPrimitive: 'fs_transfer_download' | 'fs_transfer_upload' = isPush
    ? 'fs_transfer_download'
    : 'fs_transfer_upload';

  if (!isTransferPrimitiveAllowedByAdmin(settings, requiredPrimitive)) {
    return {
      ok: false,
      error: {
        code: 'not_supported',
        message: `Tool "${opts.tool}" is not allowed by administrator policy.`,
      },
    };
  }

  if (attached.length === 0) {
    return {
      ok: false,
      error: {
        code: 'device_offline',
        message:
          'No remote device is attached to this conversation. Ask the user to attach one using "Share this device".',
      },
    };
  }

  const args = opts.args ?? {};
  const deviceArg = typeof args.device === 'string' ? args.device.trim() : '';
  const source = typeof args.source === 'string' ? args.source.trim() : '';
  const destination = typeof args.destination === 'string' ? args.destination.trim() : '';
  const overwrite = typeof args.overwrite === 'boolean' ? args.overwrite : false;

  if (!source) {
    return {
      ok: false,
      error: { code: 'invalid_args', message: `Missing required "source" argument for ${opts.tool}.` },
    };
  }
  if (!destination) {
    return {
      ok: false,
      error: { code: 'invalid_args', message: `Missing required "destination" argument for ${opts.tool}.` },
    };
  }
  if (args.overwrite !== undefined && typeof args.overwrite !== 'boolean') {
    return {
      ok: false,
      error: { code: 'invalid_args', message: 'The "overwrite" argument must be a boolean.' },
    };
  }

  const resolved = resolveTargetDevice(attached, deviceArg);
  if (!resolved.device) {
    return { ok: false, error: resolved.error };
  }
  const target = resolved.device;

  if (target.capabilities.files === false) {
    return {
      ok: false,
      error: {
        code: 'capability_disabled',
        message: `Capability "files" is disabled on device "${target.name}". Enable it in the client's Remote Control settings.`,
      },
    };
  }
  if (!deviceAdvertisesTransferPrimitives(target)) {
    return {
      ok: false,
      error: {
        code: 'not_supported',
        message: `Device "${target.name}" does not support file transfers (missing fs_transfer_download/fs_transfer_upload).`,
      },
    };
  }
  if (target.capabilities.files !== true) {
    return {
      ok: false,
      error: {
        code: 'capability_disabled',
        message: `Capability "files" is not enabled on device "${target.name}".`,
      },
    };
  }
  if (!target.ws) {
    return {
      ok: false,
      error: { code: 'device_offline', message: 'Device socket is closed.' },
    };
  }

  if (isPush) {
    const maxBytes = settings.maxTransferDownloadBytes;
    let resolvedSource;
    try {
      resolvedSource = resolveWorkspaceTransferPath(opts.userId, opts.conversationId, source);
    } catch (err) {
      if (err instanceof DeviceTransferError) {
        return { ok: false, error: { code: err.code, message: err.message } };
      }
      return {
        ok: false,
        error: { code: 'outside_scope', message: 'Invalid workspace source path.' },
      };
    }

    let st;
    try {
      st = lstatSync(resolvedSource.hostPath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return {
          ok: false,
          error: { code: 'execution_failed', message: `Workspace source "${source}" does not exist.` },
        };
      }
      return {
        ok: false,
        error: { code: 'execution_failed', message: `Failed to inspect workspace source "${source}".` },
      };
    }

    let wireKind: 'file' | 'tar';
    let contentLength: number;
    let files: number;
    let skipped = 0;
    let manifest;

    if (st.isFile()) {
      wireKind = 'file';
      contentLength = st.size;
      files = 1;
      if (contentLength > maxBytes) {
        return {
          ok: false,
          error: {
            code: 'execution_failed',
            message: `File size (${contentLength} bytes) exceeds maxTransferDownloadBytes limit (${maxBytes} bytes).`,
          },
        };
      }
    } else if (st.isDirectory()) {
      wireKind = 'tar';
      try {
        manifest = buildTarManifest(resolvedSource.hostPath, maxBytes);
      } catch (err) {
        if (err instanceof DeviceTransferError) {
          return { ok: false, error: { code: err.code, message: err.message } };
        }
        return {
          ok: false,
          error: { code: 'execution_failed', message: 'Failed to prepare directory transfer.' },
        };
      }
      contentLength = manifest.archiveBytes;
      files = manifest.files;
      skipped = manifest.skipped;
    } else {
      return {
        ok: false,
        error: {
          code: 'invalid_args',
          message: `Workspace source "${source}" must be a regular file or directory.`,
        },
      };
    }

    const handle = createDownloadTransferToken({
      userId: opts.userId,
      deviceId: target.deviceId,
      conversationId: opts.conversationId,
      hostPath: resolvedSource.hostPath,
      wireKind,
      contentLength,
      files,
      skipped,
      maxBytes,
      manifest,
    });

    try {
      const result = await dispatchDeviceToolCall({
        userId: opts.userId,
        conversationId: opts.conversationId,
        target,
        toolName: 'fs_transfer_download',
        args: {
          url: handle.url,
          path: destination,
          kind: wireKind,
          overwrite,
          maxBytes,
        },
        requestedTimeoutMs: opts.timeoutMs,
        maxTimeoutMs: settings.toolTimeoutMs,
        onOutput: opts.onOutput,
        signal: opts.signal,
      });

      if (!result.ok) {
        return result;
      }

      const deviceJson = parseDeviceJsonResult(result);
      const outPath = typeof deviceJson?.path === 'string' ? deviceJson.path : destination;
      const outBytes =
        typeof deviceJson?.bytes === 'number' && Number.isFinite(deviceJson.bytes)
          ? deviceJson.bytes
          : manifest
            ? manifest.unpackedBytes
            : contentLength;
      const outFiles =
        typeof deviceJson?.files === 'number' && Number.isFinite(deviceJson.files)
          ? deviceJson.files
          : files;
      const outSkipped =
        typeof deviceJson?.skipped === 'number' && Number.isFinite(deviceJson.skipped)
          ? deviceJson.skipped
          : skipped;

      const summary = {
        kind: wireKind === 'tar' ? ('directory' as const) : ('file' as const),
        bytes: outBytes,
        files: outFiles,
        ...(outSkipped > 0 ? { skipped: outSkipped } : {}),
        destination: outPath,
      };
      return {
        ok: true,
        content: [{ type: 'text', text: JSON.stringify(summary) }],
      };
    } finally {
      handle.cancel();
    }
  }

  // device_pull_file
  const maxBytes = settings.maxTransferUploadBytes;
  let resolvedDest;
  try {
    resolvedDest = resolveWorkspaceTransferPath(opts.userId, opts.conversationId, destination);
  } catch (err) {
    if (err instanceof DeviceTransferError) {
      return { ok: false, error: { code: err.code, message: err.message } };
    }
    return {
      ok: false,
      error: { code: 'outside_scope', message: 'Invalid workspace destination path.' },
    };
  }

  if (!overwrite) {
    let exists = false;
    try {
      lstatSync(resolvedDest.hostPath);
      exists = true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        return {
          ok: false,
          error: { code: 'execution_failed', message: `Failed to inspect destination "${destination}".` },
        };
      }
    }
    if (exists) {
      return {
        ok: false,
        error: {
          code: 'already_exists',
          message: `Destination "${destination}" already exists in the workspace and overwrite is false.`,
        },
      };
    }
  }

  const handle = createUploadTransferToken({
    userId: opts.userId,
    deviceId: target.deviceId,
    conversationId: opts.conversationId,
    workspaceRoot: resolvedDest.rootDir,
    destinationHostPath: resolvedDest.hostPath,
    isRoot: resolvedDest.isRoot,
    overwrite,
    maxBytes,
  });

  try {
    const result = await dispatchDeviceToolCall({
      userId: opts.userId,
      conversationId: opts.conversationId,
      target,
      toolName: 'fs_transfer_upload',
      args: {
        url: handle.url,
        path: source,
        maxBytes,
      },
      requestedTimeoutMs: opts.timeoutMs,
      maxTimeoutMs: settings.toolTimeoutMs,
      onOutput: opts.onOutput,
      signal: opts.signal,
    });

    if (!result.ok) {
      return result;
    }

    const uploadResult = handle.getUploadResult();
    if (!uploadResult) {
      const serverErr = handle.getError();
      return {
        ok: false,
        error: serverErr
          ? { code: serverErr.code, message: serverErr.message }
          : {
              code: 'execution_failed',
              message: 'Device reported success but server did not receive the uploaded file.',
            },
      };
    }

    const summary = {
      kind: uploadResult.kind,
      bytes: uploadResult.bytes,
      files: uploadResult.files,
      ...(uploadResult.skipped > 0 ? { skipped: uploadResult.skipped } : {}),
      destination,
    };
    return {
      ok: true,
      content: [{ type: 'text', text: JSON.stringify(summary) }],
    };
  } finally {
    handle.cancel();
  }
}

function dispatchDeviceToolCall(params: {
  userId: string;
  conversationId: string;
  target: RegisteredDevice;
  toolName: string;
  args: Record<string, unknown>;
  requestedTimeoutMs?: number;
  maxTimeoutMs: number;
  onOutput?: (stream: 'stdout' | 'stderr' | 'log', chunk: string) => void;
  signal?: AbortSignal;
}): Promise<DeviceToolResult> {
  const { target, toolName, args: cleanArgs } = params;
  const targetWs = target.ws;
  if (!targetWs) {
    return Promise.resolve({
      ok: false,
      error: { code: 'device_offline', message: 'Device socket is closed.' },
    });
  }

  const requestedTimeout =
    typeof params.requestedTimeoutMs === 'number' &&
    Number.isFinite(params.requestedTimeoutMs) &&
    params.requestedTimeoutMs > 0
      ? Math.round(params.requestedTimeoutMs)
      : params.maxTimeoutMs;
  const timeoutMs = Math.max(1, Math.min(requestedTimeout, params.maxTimeoutMs));

  const requestId = `dreq_${randomUUID()}`;

  return new Promise<DeviceToolResult>((resolve) => {
    let cleanupAbort: (() => void) | undefined;
    if (params.signal) {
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
      params.signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => {
        params.signal?.removeEventListener('abort', onAbort);
      };
    }

    const pending: PendingDeviceRequest = {
      requestId,
      userId: params.userId,
      deviceId: target.deviceId,
      conversationId: params.conversationId,
      toolName,
      timeoutMs,
      awaitingApproval: false,
      ws: targetWs,
      timer: null,
      onOutput: params.onOutput,
      resolve,
      cleanupAbort,
    };
    pendingRequests.set(requestId, pending);
    schedulePendingTimeout(pending);

    const sent = sendWsMessage(targetWs, {
      type: 'device_tool_call',
      requestId,
      deviceId: target.deviceId,
      conversationId: params.conversationId,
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
  const limits = getDeviceTransferLimits();
  return {
    enabled: s.deviceControlEnabled,
    toolTimeoutMs: s.deviceToolTimeoutMs,
    allowedTools: s.deviceAllowedTools,
    maxTransferUploadBytes: limits.maxTransferUploadBytes,
    maxTransferDownloadBytes: limits.maxTransferDownloadBytes,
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
  cancelTransferTokensForPredicate(
    (info) => info.userId === userId && info.conversationId === conversationId
  );
}

export function cancelAllDeviceCallsOnShutdown(): void {
  rejectPendingForPredicate(
    () => true,
    { code: 'device_offline', message: 'Server shutting down' },
    'server_shutdown'
  );
  cancelTransferTokensForPredicate(() => true);
}

export function _resetDeviceBridgeForTests(): void {
  for (const requestId of Array.from(pendingRequests.keys())) {
    resolvePendingRequest(requestId, {
      ok: false,
      error: { code: 'device_offline', message: 'Test reset' },
    });
  }
  _resetDeviceTransfersForTests();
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
