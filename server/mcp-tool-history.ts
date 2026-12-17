import type { ToolCallContentPart } from '../shared/types.js';

export interface RecordedMcpExecution {
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  contentParts: ToolCallContentPart[];
  rawOutput: unknown;
  isError: boolean;
  timestamp: number;
  consumed: boolean;
}

const MAX_RECORDS_PER_CONV = 40;
const RECORD_TTL_MS = 5 * 60 * 1000;

const historyByConversation = new Map<string, RecordedMcpExecution[]>();

function pruneExpired(entries: RecordedMcpExecution[], now: number): RecordedMcpExecution[] {
  return entries
    .filter((e) => now - e.timestamp <= RECORD_TTL_MS)
    .slice(-MAX_RECORDS_PER_CONV);
}

/**
 * Extracts normalized display parts + rawOutput from a standard MCP tools/call result or JSON-RPC error.
 */
export function normalizeMcpCallOutput(
  resultOrError: unknown,
  isJsonRpcError = false
): {
  contentParts: ToolCallContentPart[];
  rawOutput: unknown;
  isError: boolean;
} {
  if (isJsonRpcError) {
    const msg =
      resultOrError && typeof resultOrError === 'object' && typeof (resultOrError as { message?: unknown }).message === 'string'
        ? (resultOrError as { message: string }).message
        : typeof resultOrError === 'string'
          ? resultOrError
          : JSON.stringify(resultOrError);
    return {
      contentParts: msg ? [{ type: 'text', text: msg.slice(0, 24_000) }] : [],
      rawOutput: resultOrError,
      isError: true,
    };
  }

  if (resultOrError === undefined || resultOrError === null) {
    return { contentParts: [], rawOutput: undefined, isError: false };
  }

  if (typeof resultOrError === 'string') {
    return {
      contentParts: resultOrError ? [{ type: 'text', text: resultOrError.slice(0, 24_000) }] : [],
      rawOutput: resultOrError,
      isError: false,
    };
  }

  if (typeof resultOrError !== 'object') {
    return {
      contentParts: [{ type: 'text', text: String(resultOrError) }],
      rawOutput: resultOrError,
      isError: false,
    };
  }

  const obj = resultOrError as Record<string, unknown>;
  const isError = Boolean(obj.isError);
  const parts: ToolCallContentPart[] = [];

  if (Array.isArray(obj.content)) {
    for (const item of obj.content) {
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        parts.push({ type: 'text', text: block.text.slice(0, 24_000) });
      } else if (block.type === 'image' && typeof block.mimeType === 'string') {
        parts.push({
          type: 'image',
          mimeType: block.mimeType,
          text:
            typeof block.data === 'string' && block.data.length <= 200_000
              ? `data:${block.mimeType};base64,${block.data}`
              : undefined,
        });
      } else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
        const res = block.resource as Record<string, unknown>;
        const txt = typeof res.text === 'string' ? res.text : typeof res.uri === 'string' ? res.uri : '';
        if (txt) parts.push({ type: 'text', text: txt.slice(0, 24_000) });
      } else if (block.type === 'resource_link') {
        const label =
          typeof block.name === 'string'
            ? `${block.name}${typeof block.uri === 'string' ? ` (${block.uri})` : ''}`
            : typeof block.uri === 'string'
              ? block.uri
              : '';
        if (label) parts.push({ type: 'text', text: label });
      }
    }
  }

  if (obj.structuredContent !== undefined) {
    const jsonText = JSON.stringify(obj.structuredContent, null, 2);
    if (jsonText && !parts.some((p) => p.type === 'text' && p.text?.trim() === jsonText.trim())) {
      parts.push({ type: 'text', text: jsonText.slice(0, 24_000) });
    }
  }

  if (parts.length === 0) {
    const fallbackText = JSON.stringify(obj, null, 2);
    if (fallbackText && fallbackText !== '{}') {
      parts.push({ type: 'text', text: fallbackText.slice(0, 24_000) });
    }
  }

  return {
    contentParts: parts,
    rawOutput: resultOrError,
    isError,
  };
}

export function recordMcpToolExecution(params: {
  conversationId: string;
  serverName: string;
  toolName: string;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}): void {
  if (!params.conversationId || !params.toolName) return;
  const now = Date.now();
  const normalized =
    params.error !== undefined
      ? normalizeMcpCallOutput(params.error, true)
      : normalizeMcpCallOutput(params.result, false);

  if (normalized.contentParts.length === 0 && normalized.rawOutput === undefined) {
    return;
  }

  const prev = pruneExpired(historyByConversation.get(params.conversationId) ?? [], now);
  prev.push({
    serverName: params.serverName,
    toolName: params.toolName,
    args: params.args ?? {},
    contentParts: normalized.contentParts,
    rawOutput: normalized.rawOutput,
    isError: normalized.isError,
    timestamp: now,
    consumed: false,
  });
  historyByConversation.set(params.conversationId, prev.slice(-MAX_RECORDS_PER_CONV));
}

function normalizeIdentifier(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function matchesToolName(candidate: string, toolName?: string | null, toolTitle?: string | null): boolean {
  const normTool = normalizeIdentifier(candidate);
  if (!normTool) return false;

  for (const label of [toolName, toolTitle]) {
    if (!label) continue;
    const normLabel = normalizeIdentifier(label);
    if (!normLabel) continue;
    if (
      normLabel === normTool ||
      normLabel.endsWith(`_${normTool}`) ||
      normLabel.includes(`_${normTool}_`) ||
      normLabel.includes(normTool)
    ) {
      return true;
    }
  }
  return false;
}

function safeJsonArgs(val: unknown): string | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  try {
    const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(Object.fromEntries(entries));
  } catch {
    return null;
  }
}

export function consumeMcpToolExecution(params: {
  conversationId: string;
  toolName?: string | null;
  toolTitle?: string | null;
  rawInput?: unknown;
}): RecordedMcpExecution | null {
  const now = Date.now();
  const entries = pruneExpired(historyByConversation.get(params.conversationId) ?? [], now);
  if (entries.length === 0) {
    historyByConversation.delete(params.conversationId);
    return null;
  }
  historyByConversation.set(params.conversationId, entries);

  const unconsumed = entries.filter((e) => !e.consumed);
  if (unconsumed.length === 0) return null;

  const inputJson = safeJsonArgs(params.rawInput);
  // 1. Prefer exact tool-name + argument match (oldest unconsumed)
  let match = unconsumed.find(
    (e) =>
      matchesToolName(e.toolName, params.toolName, params.toolTitle) &&
      inputJson !== null &&
      safeJsonArgs(e.args) === inputJson
  );
  // 2. Otherwise match by tool name (oldest unconsumed)
  if (!match) {
    match = unconsumed.find((e) => matchesToolName(e.toolName, params.toolName, params.toolTitle));
  }
  if (!match) return null;

  match.consumed = true;
  return match;
}

export function clearConversationMcpToolHistory(conversationId: string): void {
  historyByConversation.delete(conversationId);
}
