import type { WebSocket } from 'ws';
import {
  DEFAULT_DEVICE_CONTROL_SETTINGS,
  type DeviceControlSiteSettings,
  type DeviceSummary,
  type DeviceToolResult,
} from '../shared/device-protocol.js';

export interface ModelDeviceTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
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

export function handleDeviceWsMessage(
  ws: WebSocket,
  client: { userId: string },
  msg: unknown
): boolean {
  void ws;
  void client;
  void msg;
  return false;
}

export function handleDeviceSocketClosed(ws: WebSocket): void {
  void ws;
}

export function getAttachedDevices(userId: string, conversationId: string): DeviceSummary[] {
  void userId;
  void conversationId;
  return [];
}

export function listUserDevices(userId: string): DeviceSummary[] {
  void userId;
  return [];
}

export function getDeviceToolsForConversation(
  userId: string,
  conversationId: string
): ModelDeviceTool[] {
  void userId;
  void conversationId;
  return [];
}

export function callDeviceTool(opts: CallDeviceToolOptions): Promise<DeviceToolResult> {
  void opts;
  return Promise.reject(new Error('not implemented'));
}

export function onDeviceStateChange(listener: (userId: string) => void): () => void {
  void listener;
  return () => {};
}

export function getDeviceControlSettings(): DeviceControlSiteSettings {
  return { ...DEFAULT_DEVICE_CONTROL_SETTINGS };
}

export function cancelDeviceCallsForConversation(
  userId: string,
  conversationId: string,
  reason: 'turn_cancelled'
): void {
  void userId;
  void conversationId;
  void reason;
}
