import type { Request, Response } from 'express';
import type { DeviceToolResult } from '../shared/device-protocol.js';
import { verifyMcpSessionToken } from './auth.js';
import { getUserConversation } from './db.js';
import {
  callDeviceTool,
  getDeviceControlSettings,
  getDeviceToolsForConversation,
} from './device-bridge.js';
import { recordMcpToolExecution } from './mcp-tool-history.js';

export const DEVICE_MCP_INSTRUCTIONS =
  "This MCP server operates on the USER'S own remote devices (computers, laptops, phones) attached to this conversation — NOT the Ensemble server sandbox. Use device_list, device_call, or device_* tools when acting on the user's own machine or device. When available, use device_push_file and device_pull_file to copy files or directories directly between the server workspace and the user's device instead of opening ports or ad-hoc HTTP uploads/downloads.";

export interface DeviceMcpDeps {
  getDeviceToolsForConversation: typeof getDeviceToolsForConversation;
  callDeviceTool: typeof callDeviceTool;
  getDeviceControlSettings: typeof getDeviceControlSettings;
  verifyMcpSessionToken: typeof verifyMcpSessionToken;
  getUserConversation: typeof getUserConversation;
}

type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

interface McpToolCallResult {
  isError?: boolean;
  content: McpContentBlock[];
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Converts a DeviceToolResult from the device bridge into an MCP tools/call result payload.
 */
export function mapDeviceToolResultToMcp(result: DeviceToolResult): McpToolCallResult {
  const content: McpContentBlock[] = [];

  for (const part of result.content ?? []) {
    if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
      content.push({ type: 'text', text: part.text });
    } else if (
      part.type === 'image' &&
      typeof part.data === 'string' &&
      typeof part.mimeType === 'string'
    ) {
      content.push({ type: 'image', data: part.data, mimeType: part.mimeType });
    }
  }

  if (result.meta && Object.keys(result.meta).length > 0) {
    content.push({ type: 'text', text: JSON.stringify({ meta: result.meta }) });
  }

  if (!result.ok) {
    const code = result.error?.code;
    const message = result.error?.message || 'Device tool execution failed';
    const errorText = code ? `${code}: ${message}` : message;
    const alreadyHasErrorText = content.some(
      (block) => block.type === 'text' && block.text.includes(errorText)
    );
    return {
      isError: true,
      content: alreadyHasErrorText
        ? content
        : [{ type: 'text', text: errorText }, ...content],
    };
  }

  if (content.length === 0) {
    content.push({ type: 'text', text: 'ok' });
  }

  return { content };
}

/**
 * Handles Streamable HTTP JSON-RPC requests for the built-in `/api/mcp/device` endpoint.
 */
export async function handleDeviceMcpHttp(
  req: Request,
  res: Response,
  deps?: Partial<DeviceMcpDeps>
): Promise<void> {
  if (req.method === 'GET') {
    res.status(405).json({ error: 'Use POST JSON-RPC for Device MCP endpoint' });
    return;
  }
  if (req.method === 'DELETE') {
    res.status(200).json({ ok: true });
    return;
  }

  const verifyToken = deps?.verifyMcpSessionToken ?? verifyMcpSessionToken;
  const getConversation = deps?.getUserConversation ?? getUserConversation;
  const getTools = deps?.getDeviceToolsForConversation ?? getDeviceToolsForConversation;
  const callTool = deps?.callDeviceTool ?? callDeviceTool;
  const getSettings = deps?.getDeviceControlSettings ?? getDeviceControlSettings;

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const scoped = verifyToken(token);
  if (!scoped) {
    res.status(401).json(jsonRpcError(null, -32001, 'Unauthorized MCP session token'));
    return;
  }

  const conv = getConversation(scoped.conversationId, scoped.userId);
  if (!conv) {
    res.status(404).json(jsonRpcError(null, -32004, 'Conversation not found for session scope'));
    return;
  }

  const socketConvId = (req as Request & { ensembleSocketConvId?: string }).ensembleSocketConvId;
  if (socketConvId && socketConvId !== conv.id) {
    res.status(403).json(jsonRpcError(null, -32003, 'MCP token does not match container scope'));
    return;
  }

  const rpc = (req.body ?? {}) as {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: Record<string, unknown>;
  };
  const id = rpc.id ?? null;

  if (rpc.method === 'notifications/initialized' || rpc.id === undefined) {
    res.status(202).end();
    return;
  }

  if (rpc.method === 'initialize') {
    res.json(
      jsonRpcResult(id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'ensemble-device', version: '0.1.0' },
        instructions: DEVICE_MCP_INSTRUCTIONS,
      })
    );
    return;
  }

  if (rpc.method === 'ping') {
    res.json(jsonRpcResult(id, {}));
    return;
  }

  if (rpc.method === 'tools/list') {
    const settings = getSettings();
    const tools = settings.enabled ? getTools(scoped.userId, conv.id) : [];
    res.json(jsonRpcResult(id, { tools }));
    return;
  }

  if (rpc.method === 'tools/call') {
    const params = rpc.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (!toolName) {
      res.json(jsonRpcError(id, -32602, 'Tool name is required'));
      return;
    }

    const abortController = new AbortController();
    const sendToolCallResult = (result: McpToolCallResult) => {
      if (!abortController.signal.aborted) {
        recordMcpToolExecution({
          conversationId: conv.id,
          serverName: 'device',
          toolName,
          args,
          result,
        });
      }
      if (!res.writableEnded) {
        res.json(jsonRpcResult(id, result));
      }
    };

    const settings = getSettings();
    if (!settings.enabled) {
      sendToolCallResult({
        isError: true,
        content: [{ type: 'text', text: 'disabled_by_admin: Device control is disabled by an administrator.' }],
      });
      return;
    }

    const onResClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    if (typeof res.on === 'function') {
      res.on('close', onResClose);
    }

    try {
      const result = await callTool({
        userId: scoped.userId,
        conversationId: conv.id,
        tool: toolName,
        args,
        timeoutMs: settings.toolTimeoutMs,
        signal: abortController.signal,
      });
      sendToolCallResult(mapDeviceToolResultToMcp(result));
    } catch (err) {
      sendToolCallResult({
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      });
    } finally {
      if (typeof res.off === 'function') {
        res.off('close', onResClose);
      }
    }
    return;
  }

  res.json(jsonRpcError(id, -32601, `Method not found: ${rpc.method ?? ''}`));
}
