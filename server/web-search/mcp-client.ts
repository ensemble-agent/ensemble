import type { FetchLike } from './types.js';
import {
  ProviderError,
  asArray,
  asRecord,
  asString,
  cleanInlineText,
  truncate,
} from './util.js';

export interface CallMcpToolOptions {
  fetchImpl: FetchLike;
  provider: string;
  url: string;
  toolName: string;
  args: Record<string, unknown>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  clientName?: string;
  clientVersion?: string;
}

export interface McpToolCallResult {
  text: string;
  result: Record<string, unknown>;
}

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

const PROTOCOL_VERSION = '2025-06-18';

/** Extract the JSON-RPC response matching `id` from either JSON or an SSE body. */
export function extractRpcResponse(
  body: string,
  contentType: string,
  id: number
): RpcMessage {
  const isSse =
    contentType.toLowerCase().includes('text/event-stream') ||
    /^\s*(event|data):/m.test(body);

  const messages: unknown[] = [];
  if (isSse) {
    const events = body.split(/\r?\n\r?\n/);
    const eventPayloads: string[] = [];
    for (const event of events) {
      const dataLines = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart());
      if (dataLines.length > 0) eventPayloads.push(dataLines.join('\n'));
    }
    for (const payload of eventPayloads) {
      try {
        messages.push(JSON.parse(payload));
      } catch {
        // Ignore keep-alives or partial data, fall back to line scan below.
      }
    }
    if (messages.length === 0) {
      for (const line of body.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        try {
          messages.push(JSON.parse(line.slice(5).trimStart()));
        } catch {
          // Ignore.
        }
      }
    }
  } else {
    try {
      messages.push(JSON.parse(body));
    } catch {
      throw new ProviderError(
        `MCP server returned a non-JSON response: ${truncate(cleanInlineText(body), 180)}`
      );
    }
  }

  for (const message of messages) {
    const record = asRecord(message) as RpcMessage;
    if (record.id !== undefined && record.id !== null && String(record.id) === String(id)) {
      return record;
    }
  }
  throw new ProviderError('MCP server response did not contain the expected JSON-RPC reply.');
}

function rpcErrorText(error: RpcMessage['error']): string {
  if (!error) return 'unknown JSON-RPC error';
  const message = asString(error.message) ?? 'unknown JSON-RPC error';
  return error.code !== undefined ? `${message} (code ${error.code})` : message;
}

/**
 * Minimal MCP Streamable HTTP client: initialize, send initialized, call one
 * tool, and return the concatenated text content. Used for hosted search MCP
 * servers (Parallel, Exa) inside the fallback chain.
 */
export async function callMcpTool(options: CallMcpToolOptions): Promise<McpToolCallResult> {
  const { fetchImpl, provider, url, toolName, args, signal } = options;
  const baseHeaders: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(options.headers ?? {}),
  };
  let sessionId: string | undefined;
  let protocolVersion = PROTOCOL_VERSION;

  async function post(payload: unknown): Promise<{ text: string; contentType: string }> {
    const headers: Record<string, string> = { ...baseHeaders };
    if (sessionId) {
      headers['mcp-session-id'] = sessionId;
      headers['mcp-protocol-version'] = protocolVersion;
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ProviderError(`${provider} MCP request failed: ${(error as Error).message}`, {
        provider,
        cause: error,
      });
    }

    const returnedSession = response.headers.get('mcp-session-id');
    if (returnedSession) sessionId = returnedSession;
    const text = await response.text();
    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      let detail = cleanInlineText(text);
      try {
        const parsed = asRecord(JSON.parse(text));
        const err = asRecord(parsed.error);
        detail = asString(err.message) ?? asString(parsed.message) ?? detail;
      } catch {
        // Keep plain-text detail.
      }
      throw new ProviderError(
        `${provider} MCP HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}: ${truncate(detail, 240)}`,
        { status: response.status, provider }
      );
    }
    return { text, contentType };
  }

  // 1. initialize
  const init = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: {
        name: options.clientName ?? 'ensemble-web-search',
        version: options.clientVersion ?? '1.0.0',
      },
    },
  });
  const initMessage = extractRpcResponse(init.text, init.contentType, 1);
  if (initMessage.error) {
    throw new ProviderError(`${provider} MCP initialize failed: ${rpcErrorText(initMessage.error)}`, {
      provider,
    });
  }
  const initResult = asRecord(initMessage.result);
  protocolVersion = asString(initResult.protocolVersion) ?? protocolVersion;

  // 2. notifications/initialized (servers typically answer 202 with no body)
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' });

  // 3. tools/call
  const call = await post({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  });
  const callMessage = extractRpcResponse(call.text, call.contentType, 2);
  if (callMessage.error) {
    throw new ProviderError(`${provider} MCP tool error: ${rpcErrorText(callMessage.error)}`, {
      provider,
    });
  }
  const result = asRecord(callMessage.result);
  const text = asArray(result.content)
    .map((item) => asRecord(item))
    .filter((item) => item.type === 'text')
    .map((item) => asString(item.text) ?? '')
    .filter(Boolean)
    .join('\n');

  if (result.isError === true) {
    const detail = truncate(cleanInlineText(text) || 'tool returned an error', 300);
    throw new ProviderError(`${provider}: ${detail}`, { provider });
  }
  if (!text.trim()) {
    throw new ProviderError(`${provider} MCP tool returned no text content.`, { provider });
  }

  return { text, result };
}
