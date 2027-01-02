export const DEVICE_PROTOCOL_VERSION = 1 as const;

export type DevicePlatform = 'linux' | 'windows' | 'macos' | 'android';

export type DeviceCapability =
  | 'shell'
  | 'files'
  | 'screen'
  | 'input'
  | 'uiTree'
  | 'apps'
  | 'info';

export type DeviceApprovalMode = 'confirm_risky' | 'approve_all' | 'full_trust';

export type DeviceErrorCode =
  | 'denied_by_user'
  | 'capability_disabled'
  | 'not_supported'
  | 'invalid_args'
  | 'timeout'
  | 'cancelled'
  | 'execution_failed'
  | 'device_offline'
  | 'outside_scope'
  | 'already_exists';

export type DeviceToolRisk = 'read' | 'write' | 'dangerous';

export const DEVICE_TOOL_NAMES = [
  'device_info',
  'shell_exec',
  'fs_list',
  'fs_read',
  'fs_write',
  'fs_delete',
  'fs_download',
  'fs_transfer_download',
  'fs_transfer_upload',
  'screen_capture',
  'input_click',
  'input_type',
  'input_key',
  'input_scroll',
  'input_drag',
  'ui_tree',
  'ui_action',
  'app_launch',
  'app_install',
] as const;

export type DeviceToolName = (typeof DEVICE_TOOL_NAMES)[number];

/** Device primitives invoked only by the server during device_push_file / device_pull_file. */
export const INTERNAL_DEVICE_TRANSFER_PRIMITIVES = [
  'fs_transfer_download',
  'fs_transfer_upload',
] as const;

export type InternalDeviceTransferPrimitive =
  (typeof INTERNAL_DEVICE_TRANSFER_PRIMITIVES)[number];

export const MIN_DEVICE_TRANSFER_BYTES = 1 * 1024 * 1024;
export const MAX_DEVICE_TRANSFER_BYTES = 2048 * 1024 * 1024;
export const DEFAULT_DEVICE_TRANSFER_BYTES = 20 * 1024 * 1024;

export interface DeviceToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capability: DeviceCapability;
  risk: DeviceToolRisk;
}

export type DeviceToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

export interface DeviceToolError {
  code: DeviceErrorCode;
  message: string;
}

export interface DeviceToolResult {
  ok: boolean;
  content?: DeviceToolContent[];
  meta?: Record<string, unknown>;
  error?: DeviceToolError;
}

export interface DeviceSummary {
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  online: boolean;
  attachedConversationIds: string[];
}

export interface DeviceControlSiteSettings {
  enabled: boolean;
  toolTimeoutMs: number;
  allowedTools: string[] | null;
  maxTransferUploadBytes: number;
  maxTransferDownloadBytes: number;
}

export const DEFAULT_DEVICE_CONTROL_SETTINGS: DeviceControlSiteSettings = {
  enabled: true,
  toolTimeoutMs: 120_000,
  allowedTools: null,
  maxTransferUploadBytes: DEFAULT_DEVICE_TRANSFER_BYTES,
  maxTransferDownloadBytes: DEFAULT_DEVICE_TRANSFER_BYTES,
};

export type DeviceToolOutputStream = 'stdout' | 'stderr' | 'log';

export type DeviceRegisterRejectReason =
  | 'disabled_by_admin'
  | 'unsupported_protocol'
  | 'invalid';

export type DeviceToolCancelReason = 'timeout' | 'turn_cancelled' | 'server_shutdown';

// Client -> server device messages

export interface DeviceRegisterMessage {
  type: 'device_register';
  protocolVersion: number;
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  capabilities: Partial<Record<DeviceCapability, boolean>>;
  tools: DeviceToolDescriptor[];
  approvalMode: DeviceApprovalMode;
}

export interface DeviceUnregisterMessage {
  type: 'device_unregister';
  deviceId: string;
}

export interface DeviceAttachMessage {
  type: 'device_attach';
  deviceId: string;
  conversationId: string;
}

export interface DeviceDetachMessage {
  type: 'device_detach';
  deviceId: string;
  conversationId: string;
}

export interface DeviceToolOutputMessage {
  type: 'device_tool_output';
  requestId: string;
  stream: DeviceToolOutputStream;
  chunk: string;
}

export interface DeviceToolApprovalWaitMessage {
  type: 'device_tool_approval_wait';
  requestId: string;
}

export interface DeviceToolApprovalResumeMessage {
  type: 'device_tool_approval_resume';
  requestId: string;
}

export interface DeviceToolResultMessage extends DeviceToolResult {
  type: 'device_tool_result';
  requestId: string;
}

export type DeviceClientMessage =
  | DeviceRegisterMessage
  | DeviceUnregisterMessage
  | DeviceAttachMessage
  | DeviceDetachMessage
  | DeviceToolOutputMessage
  | DeviceToolApprovalWaitMessage
  | DeviceToolApprovalResumeMessage
  | DeviceToolResultMessage;

// Server -> client device messages

export interface DeviceRegisteredMessage {
  type: 'device_registered';
  deviceId: string;
  attachedConversationIds: string[];
}

export interface DeviceRegisterRejectedMessage {
  type: 'device_register_rejected';
  deviceId: string;
  reason: DeviceRegisterRejectReason;
}

export interface DeviceToolCallMessage {
  type: 'device_tool_call';
  requestId: string;
  deviceId: string;
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs: number;
}

export interface DeviceToolCancelMessage {
  type: 'device_tool_cancel';
  requestId: string;
  reason: DeviceToolCancelReason;
}

export interface DeviceStateMessage {
  type: 'device_state';
  devices: DeviceSummary[];
}

export type DeviceServerMessage =
  | DeviceRegisteredMessage
  | DeviceRegisterRejectedMessage
  | DeviceToolCallMessage
  | DeviceToolCancelMessage
  | DeviceStateMessage;
