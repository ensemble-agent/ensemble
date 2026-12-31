import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import type { Request, Response } from 'express';
import { clampPermissionPolicy } from '../shared/permissions.js';
import type { ArtifactType, ChatMessage, PermissionPolicy, ThinkingLevel, ToolCallItem, WsServerMessage } from '../shared/types.js';
import { verifyMcpSessionToken } from './auth.js';
import {
  DATA_DIR,
  createConversation,
  createPortForward,
  db,
  deletePortForward,
  getPortForwardById,
  getSiteSettings,
  getUserById,
  getUserConversation,
  getUserProject,
  listConversationArtifacts,
  listUserConversations,
  listUserMessages,
  listUserModelsAndAgents,
  listUserPortForwards,
  resolveModelOrAgentForUser,
  upsertConversationArtifact,
} from './db.js';
import { scanConversationListeningPorts, validatePortExposable } from './port-scanner.js';
import { recordMcpToolExecution } from './mcp-tool-history.js';
import { resolvePublicBaseUrl } from './public-url.js';
import {
  WEB_SEARCH_MCP_TOOLS,
  executeWebScrapeTool,
  executeWebSearchTool,
} from './web-search/index.js';
import {
  browserManager,
  isBrowserToolName,
  listBrowserToolsForModel,
} from './browser/manager.js';
import { readWorkspaceFileContent, writeWorkspaceTextFile } from './workspace-files.js';

export function inferArtifactTypeAndLanguage(
  relPath: string,
  requestedType?: string
): { type: ArtifactType; language: string | null } {
  const ext = extname(relPath).toLowerCase();
  const langMap: Record<string, string> = {
    '.html': 'html',
    '.htm': 'html',
    '.jsx': 'jsx',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.ts': 'typescript',
    '.svg': 'svg',
    '.mmd': 'mermaid',
    '.mermaid': 'mermaid',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.csv': 'csv',
    '.tsv': 'csv',
    '.css': 'css',
    '.json': 'json',
    '.py': 'python',
    '.sh': 'bash',
    '.bash': 'bash',
    '.sql': 'sql',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.xml': 'xml',
    '.rs': 'rust',
    '.go': 'go',
    '.txt': 'text',
  };
  const language = langMap[ext] || (ext ? ext.slice(1) : 'text');
  const explicit =
    requestedType &&
    ['html', 'react', 'svg', 'mermaid', 'markdown', 'csv', 'code'].includes(requestedType)
      ? (requestedType as ArtifactType)
      : null;

  if (explicit) {
    return { type: explicit, language };
  }
  if (ext === '.html' || ext === '.htm') return { type: 'html', language: 'html' };
  if (ext === '.jsx' || ext === '.tsx') return { type: 'react', language: ext.slice(1) };
  if (ext === '.svg') return { type: 'svg', language: 'svg' };
  if (ext === '.mmd' || ext === '.mermaid') return { type: 'mermaid', language: 'mermaid' };
  if (ext === '.md' || ext === '.markdown') return { type: 'markdown', language: 'markdown' };
  if (ext === '.csv' || ext === '.tsv') return { type: 'csv', language: 'csv' };
  return { type: 'code', language };
}

function buildForwardPublicUrl(baseUrl: string, f: { id: string; publicAccess: boolean; shareToken: string }): {
  proxyPath: string;
  url: string;
} {
  const proxyPath = f.publicAccess ? `/p/${f.id}/` : `/p/${f.id}/?token=${f.shareToken}`;
  return { proxyPath, url: `${baseUrl}${proxyPath}` };
}

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;
type BroadcastUserFn = (userId: string, msg: WsServerMessage) => void;
type SubmitChatPromptFn = (input: {
  conversationId: string;
  userId: string;
  content: string;
  modelEntryId: string;
  permissionPolicy: PermissionPolicy;
  thinkingLevel: ThinkingLevel | null;
  deliveryMode: 'steer' | 'queue';
}) => Promise<void>;

export interface EnsembleMcpCallbacks {
  onArtifactPresented?: (conversationId: string, artifactId: string) => string | null;
  broadcastUser?: BroadcastUserFn;
  onSubmitChatPrompt?: SubmitChatPromptFn;
}

export const MCP_BRIDGE_HOST_DIR = resolve(DATA_DIR, 'mcp');
export const MCP_BRIDGE_CONTAINER_DIR = '/opt/ensemble-mcp';

const MCP_TOOLS = [
  {
    name: 'scan_ports',
    description:
      'Scan all TCP and HTTP servers currently listening inside your chat container, showing process names, HTTP titles, and which ports are already exposed through Ensemble.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'expose_port',
    description:
      'Expose a running server port inside this container and return its URL. Bind to 0.0.0.0 and detach into a new session with `setsid -f <cmd> >/tmp/server.log 2>&1 </dev/null` — do NOT use `nohup ... &`, `IsDaemon: true`, or plain background shell jobs, as they stay in the command process group and get killed when your command or turn ends. Verify the port is still listening in a separate command before calling `expose_port`.',
    inputSchema: {
      type: 'object',
      properties: {
        port: {
          type: 'integer',
          minimum: 1,
          maximum: 65535,
          description: 'Container TCP port number to expose (e.g. 4173, 3000, 8080).',
        },
        label: {
          type: 'string',
          description: 'Short label for this forwarded endpoint (e.g. "Frontend Dev Server").',
        },
        publicAccess: {
          type: 'boolean',
          description: 'Whether anyone with the link can access it without logging into Ensemble (default false).',
        },
      },
      required: ['port'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_port_forwards',
    description: 'List all currently active forwarded ports for this conversation.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'remove_port_forward',
    description: 'Stop and delete a port forward created for this conversation by its forwardId.',
    inputSchema: {
      type: 'object',
      properties: {
        forwardId: {
          type: 'string',
          description: 'The ID of the port forward to remove (e.g. from list_port_forwards).',
        },
      },
      required: ['forwardId'],
      additionalProperties: false,
    },
  },
];

const ARTIFACT_EXT_BY_TYPE: Record<string, string> = {
  html: '.html',
  react: '.tsx',
  svg: '.svg',
  mermaid: '.mmd',
  markdown: '.md',
  csv: '.csv',
  code: '.txt',
};

function deriveArtifactRelPath(title: string, requestedType?: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'artifact';
  const ext = (requestedType && ARTIFACT_EXT_BY_TYPE[requestedType]) || '.md';
  return slug.endsWith(ext) ? slug : `${slug}${ext}`;
}

const ARTIFACT_MCP_TOOLS = [
  {
    name: 'present_artifact',
    description:
      'REQUIRED whenever the user asks to create, show, open, or display an Artifact. Displays an interactive Artifact directly in the side-by-side viewer (HTML apps, React JSX/TSX, SVG, Mermaid diagrams, Markdown reports, CSV tables, and formatted code) instead of pasting the full content into chat. Call directly with title and content in one step, or pass path to an existing /workspace file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path inside /workspace (e.g. "/workspace/dashboard.html" or "chart.svg"). Optional when content is provided.',
        },
        title: {
          type: 'string',
          description: 'Clear, short title displayed on the Artifact card and panel header.',
        },
        content: {
          type: 'string',
          description: 'Optional full file content. When provided, Ensemble saves it to /workspace/<path> and immediately displays it in the Artifact viewer.',
        },
        type: {
          type: 'string',
          enum: ['auto', 'html', 'react', 'svg', 'mermaid', 'markdown', 'csv', 'code'],
          description: 'Optional display renderer override. Defaults to "auto" (inferred from extension).',
        },
        artifactId: {
          type: 'string',
          description: 'Optional existing artifactId when updating an earlier artifact version.',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_artifacts',
    description: 'List all Artifacts currently published for this conversation.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

const CHAT_COLLAB_MCP_TOOLS = [
  {
    name: 'list_chats',
    description:
      'List the current user\'s Ensemble conversations (strictly scoped to this user), including IDs, titles, models, message counts, and updated timestamps.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional case-insensitive substring filter on conversation titles.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of chats to return (default 25, max 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_available_models',
    description:
      'List models and agents the current user is allowed to run (respecting admin visibility and access rules) so you can choose a valid modelEntryId when calling create_chat or send_chat_message.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'read_chat',
    description:
      'Read messages (including tool calls made) and metadata from another conversation belonging to the current user (e.g. a chat linked by the user or returned by list_chats). Long messages and tool call payloads are truncated by default; pass messageId (or position) and/or toolCallId with untruncate=true or charOffset/charLength to read full untruncated content.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'ID of the user\'s conversation to read.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of messages to return when listing messages (default 30, max 100).',
        },
        beforePosition: {
          type: 'integer',
          minimum: 0,
          description: 'Optional 0-based exclusive message index for paging backwards through older messages.',
        },
        maxCharsPerMessage: {
          type: 'integer',
          minimum: 100,
          maximum: 50000,
          description: 'Maximum characters returned per message content when truncated (default 2000, max 50000).',
        },
        includeToolCalls: {
          type: 'boolean',
          description: 'Whether to include tool calls made in each assistant message (default true).',
        },
        maxCharsPerToolCall: {
          type: 'integer',
          minimum: 100,
          maximum: 20000,
          description: 'Maximum characters returned for each tool call input and output when truncated (default 800, max 20000).',
        },
        untruncate: {
          type: 'boolean',
          description: 'Set true to bypass normal truncation and return full message/tool-call content (up to safe ceiling, or slice with charOffset/charLength).',
        },
        messageId: {
          type: 'string',
          description: 'Optional specific message ID to inspect or untruncate (with optional toolCallId, charOffset, charLength).',
        },
        position: {
          type: 'integer',
          minimum: 0,
          description: 'Optional 0-based message index to inspect or untruncate (alternative to messageId).',
        },
        toolCallId: {
          type: 'string',
          description: 'Optional specific toolCallId to inspect its full untruncated input/output/content.',
        },
        charOffset: {
          type: 'integer',
          minimum: 0,
          description: 'Optional 0-based character offset when paging/untruncating a single message or tool call payload (default 0).',
        },
        charLength: {
          type: 'integer',
          minimum: 100,
          maximum: 100000,
          description: 'Optional maximum characters to return starting at charOffset (default 20000, max 100000).',
        },
      },
      required: ['conversationId'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_chat_message',
    description:
      'Send a message to another conversation belonging to the current user and start/queue a turn there. Cannot target the current conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Target conversation ID belonging to the current user.',
        },
        content: {
          type: 'string',
          description: 'Prompt text to send to the target conversation.',
        },
        modelEntryId: {
          type: 'string',
          description: 'Optional modelEntryId override (must be allowed for the current user).',
        },
        deliveryMode: {
          type: 'string',
          enum: ['steer', 'queue'],
          description: 'Whether to steer an active turn or queue behind it (default "queue").',
        },
      },
      required: ['conversationId', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_chat',
    description:
      'Create a new Ensemble conversation for the current user using a selected model/agent (see list_available_models), optionally sending an initial prompt right away.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional conversation title (defaults to "New chat").',
        },
        modelEntryId: {
          type: 'string',
          description: 'Model or agent entry ID to use (must be allowed for the current user; defaults to the current chat\'s model).',
        },
        thinkingLevel: {
          type: 'string',
          enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          description: 'Optional thinking level override when supported by the chosen model.',
        },
        projectId: {
          type: 'string',
          description: 'Optional project folder ID belonging to the current user.',
        },
        message: {
          type: 'string',
          description: 'Optional initial prompt to submit immediately in the newly created chat.',
        },
      },
      additionalProperties: false,
    },
  },
];

export function ensureMcpBridgeScript(): string {
  mkdirSync(MCP_BRIDGE_HOST_DIR, { recursive: true });
  const scriptPath = resolve(MCP_BRIDGE_HOST_DIR, 'bridge.mjs');
  const script = `#!/usr/bin/env node
import readline from 'node:readline';

const url = process.env.ENSEMBLE_MCP_URL;
const token = process.env.ENSEMBLE_MCP_TOKEN;
if (!url || !token) {
  process.stderr.write('ENSEMBLE_MCP_URL and ENSEMBLE_MCP_TOKEN are required\\n');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(parsed),
    });
    const text = await res.text();
    if (text && parsed.id !== undefined) {
      process.stdout.write(text.trim() + '\\n');
    }
  } catch (err) {
    if (parsed.id !== undefined) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      }) + '\\n');
    }
  }
});
`;
  writeFileSync(scriptPath, script, { mode: 0o755 });
  try {
    chmodSync(scriptPath, 0o755);
  } catch {
    // ignore
  }
  return scriptPath;
}

function stringifyToolPayload(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function extractToolCallOutputText(tc: ToolCallItem): string {
  const parts: string[] = [];
  if (Array.isArray(tc.content)) {
    for (const part of tc.content) {
      if (!part) continue;
      if (part.type === 'text' && part.text) {
        parts.push(part.text);
      } else if (part.type === 'diff') {
        const diffPath = part.path ?? '';
        const newLen = part.newText?.length ?? 0;
        parts.push(`[diff ${diffPath}] (${newLen} chars)`);
      } else if (part.type === 'terminal') {
        parts.push(part.text || `[terminal ${part.terminalId ?? ''}]`);
      } else if (part.type === 'image') {
        parts.push(`[image ${part.mimeType ?? ''}]`);
      }
    }
  }
  if (parts.length > 0) return parts.join('\n');
  return stringifyToolPayload(tc.rawOutput);
}

function sliceWithHint(params: {
  text: string;
  offset: number;
  length: number;
  hint: string;
}): {
  text: string;
  totalChars: number;
  truncated: boolean;
  charOffset?: number;
  nextCharOffset?: number | null;
  untruncateHint?: string;
} {
  const totalChars = params.text.length;
  const start = Math.max(0, Math.min(params.offset, totalChars));
  const end = Math.min(totalChars, start + params.length);
  const sliced = params.text.slice(start, end);
  const truncated = end < totalChars;
  if (!truncated && start === 0) {
    return { text: sliced, totalChars, truncated: false };
  }
  return {
    text: truncated ? `${sliced}\n… [truncated: showing chars ${start}–${end} of ${totalChars}]` : sliced,
    totalChars,
    truncated,
    charOffset: start,
    nextCharOffset: truncated ? end : null,
    untruncateHint: truncated ? params.hint : undefined,
  };
}

function serializeToolCallSummary(params: {
  tc: ToolCallItem;
  conversationId: string;
  messageId: string;
  maxChars: number;
  untruncate: boolean;
}) {
  const { tc, conversationId, messageId, maxChars, untruncate } = params;
  const effectiveMax = untruncate ? 40000 : maxChars;
  const hint = `Call read_chat with conversationId="${conversationId}", messageId="${messageId}", toolCallId="${tc.toolCallId}", untruncate=true to read full tool call details.`;
  const rawInputText = stringifyToolPayload(tc.rawInput);
  const rawOutputText = extractToolCallOutputText(tc);
  const inputSlice = rawInputText
    ? sliceWithHint({ text: rawInputText, offset: 0, length: effectiveMax, hint })
    : null;
  const outputSlice = rawOutputText
    ? sliceWithHint({ text: rawOutputText, offset: 0, length: effectiveMax, hint })
    : null;

  return {
    toolCallId: tc.toolCallId,
    name: tc.name ?? null,
    title: tc.title,
    kind: tc.kind ?? null,
    status: tc.status,
    locations: tc.locations ?? undefined,
    input: inputSlice ? inputSlice.text : null,
    inputTotalChars: inputSlice?.totalChars ?? 0,
    inputTruncated: inputSlice?.truncated ?? false,
    output: outputSlice ? outputSlice.text : null,
    outputTotalChars: outputSlice?.totalChars ?? 0,
    outputTruncated: outputSlice?.truncated ?? false,
    untruncateHint:
      inputSlice?.truncated || outputSlice?.truncated ? hint : undefined,
  };
}

export function getEnsembleReadOnlyChatTools() {
  return CHAT_COLLAB_MCP_TOOLS.filter((t) => t.name === 'list_chats' || t.name === 'read_chat');
}

export function getEnsembleWebTools() {
  return WEB_SEARCH_MCP_TOOLS;
}

export function executeEnsembleListChatsTool(params: {
  userId: string;
  currentConversationId: string;
  args: Record<string, unknown>;
}) {
  const userRecord = getUserById(params.userId);
  const query = typeof params.args.query === 'string' ? params.args.query.trim().toLowerCase() : '';
  const limit = Math.min(50, Math.max(1, Number(params.args.limit) || 25));
  const userRole = userRecord?.role ?? 'user';
  const models = listUserModelsAndAgents(params.userId, userRole, true);
  const modelNames = new Map(models.map((m) => [m.id, m.displayName]));
  const chats = listUserConversations(params.userId)
    .filter((c) => !query || c.title.toLowerCase().includes(query))
    .slice(0, limit)
    .map((c) => ({
      id: c.id,
      title: c.title,
      modelEntryId: c.modelEntryId,
      modelDisplayName: modelNames.get(c.modelEntryId) ?? c.modelEntryId,
      projectId: c.projectId ?? null,
      pinned: Boolean(c.pinned),
      messageCount: c.messageCount ?? 0,
      updatedAt: c.updatedAt,
      isCurrent: c.id === params.currentConversationId,
    }));
  return { chats };
}

export function executeEnsembleReadChatTool(params: {
  userId: string;
  args: Record<string, unknown>;
}) {
  const { args } = params;
  const targetId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
  if (!targetId) throw new Error('conversationId is required.');
  const targetConv = getUserConversation(targetId, params.userId);
  if (!targetConv) {
    throw new Error('Conversation not found for this user.');
  }

  const allMessages: ChatMessage[] = listUserMessages(targetConv.id, params.userId);
  const untruncate = Boolean(args.untruncate);
  const includeToolCalls = args.includeToolCalls === undefined ? true : Boolean(args.includeToolCalls);
  const charOffset =
    typeof args.charOffset === 'number' && Number.isFinite(args.charOffset) && args.charOffset >= 0
      ? Math.floor(args.charOffset)
      : 0;
  const charLength = Math.min(
    100000,
    Math.max(100, Number(args.charLength) || (untruncate ? 100000 : 20000))
  );
  const requestedToolCallId = typeof args.toolCallId === 'string' ? args.toolCallId.trim() : '';
  const requestedMessageId = typeof args.messageId === 'string' ? args.messageId.trim() : '';
  const hasPosition = typeof args.position === 'number' && Number.isFinite(args.position);

  const convSummary = {
    id: targetConv.id,
    title: targetConv.title,
    modelEntryId: targetConv.modelEntryId,
    projectId: targetConv.projectId ?? null,
    totalMessages: allMessages.length,
    updatedAt: targetConv.updatedAt,
  };

  // Single tool call inspection / untruncation mode.
  if (requestedToolCallId) {
    for (let i = 0; i < allMessages.length; i++) {
      const m = allMessages[i];
      if (requestedMessageId && m.id !== requestedMessageId) continue;
      if (hasPosition && i !== Math.floor(args.position as number)) continue;
      const tc = (m.toolCalls ?? []).find((t) => t.toolCallId === requestedToolCallId);
      if (!tc) continue;
      const rawInputText = stringifyToolPayload(tc.rawInput);
      const rawOutputText = extractToolCallOutputText(tc);
      const maxLen = Math.min(100000, charLength);
      const inSlice = sliceWithHint({
        text: rawInputText,
        offset: charOffset,
        length: maxLen,
        hint: `Call read_chat with conversationId="${targetConv.id}", messageId="${m.id}", toolCallId="${tc.toolCallId}", charOffset=${charOffset + maxLen}, charLength=${maxLen}, untruncate=true to read more.`,
      });
      const outSlice = sliceWithHint({
        text: rawOutputText,
        offset: charOffset,
        length: maxLen,
        hint: `Call read_chat with conversationId="${targetConv.id}", messageId="${m.id}", toolCallId="${tc.toolCallId}", charOffset=${charOffset + maxLen}, charLength=${maxLen}, untruncate=true to read more.`,
      });
      return {
        conversation: convSummary,
        messageId: m.id,
        position: i,
        toolCall: {
          toolCallId: tc.toolCallId,
          name: tc.name ?? null,
          title: tc.title,
          kind: tc.kind ?? null,
          status: tc.status,
          locations: tc.locations ?? undefined,
          input: inSlice.text,
          inputTotalChars: inSlice.totalChars,
          inputTruncated: inSlice.truncated,
          inputNextCharOffset: inSlice.nextCharOffset ?? null,
          output: outSlice.text,
          outputTotalChars: outSlice.totalChars,
          outputTruncated: outSlice.truncated,
          outputNextCharOffset: outSlice.nextCharOffset ?? null,
          contentParts: untruncate
            ? (tc.content ?? []).map((p) =>
                p.type === 'diff'
                  ? {
                      type: 'diff',
                      path: p.path,
                      oldText: p.oldText ?? null,
                      newText: p.newText ?? '',
                    }
                  : p
              )
            : undefined,
        },
      };
    }
    throw new Error(`Tool call "${requestedToolCallId}" not found in conversation "${targetConv.id}".`);
  }

  // Single message inspection / untruncation mode.
  if (requestedMessageId || hasPosition) {
    const idx = requestedMessageId
      ? allMessages.findIndex((m) => m.id === requestedMessageId)
      : Math.floor(args.position as number);
    const m = idx >= 0 && idx < allMessages.length ? allMessages[idx] : null;
    if (!m) {
      throw new Error('Requested message not found in conversation.');
    }
    const text = m.content || '';
    const sliced = sliceWithHint({
      text,
      offset: charOffset,
      length: charLength,
      hint: `Call read_chat with conversationId="${targetConv.id}", messageId="${m.id}", charOffset=${charOffset + charLength}, charLength=${charLength}, untruncate=true to continue reading.`,
    });
    const maxToolChars = Math.min(20000, Math.max(100, Number(args.maxCharsPerToolCall) || (untruncate ? 40000 : 1200)));
    return {
      conversation: convSummary,
      message: {
        position: idx,
        id: m.id,
        role: m.role,
        content: sliced.text,
        totalChars: sliced.totalChars,
        charOffset: sliced.charOffset ?? 0,
        contentTruncated: sliced.truncated,
        nextCharOffset: sliced.nextCharOffset ?? null,
        untruncateHint: sliced.untruncateHint,
        modelDisplayName: m.modelDisplayName ?? null,
        attachments: (m.attachments ?? []).map((a) => ({
          name: a.name,
          category: a.category,
          mimeType: a.mimeType,
        })),
        toolCalls:
          includeToolCalls && m.toolCalls && m.toolCalls.length > 0
            ? m.toolCalls.map((tc) =>
                serializeToolCallSummary({
                  tc,
                  conversationId: targetConv.id,
                  messageId: m.id,
                  maxChars: maxToolChars,
                  untruncate,
                })
              )
            : [],
        createdAt: m.createdAt,
      },
    };
  }

  // Paginated message list mode.
  const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
  const maxChars = untruncate
    ? 100000
    : Math.min(50000, Math.max(100, Number(args.maxCharsPerMessage) || 2000));
  const maxToolChars = untruncate
    ? 40000
    : Math.min(20000, Math.max(100, Number(args.maxCharsPerToolCall) || 800));
  const rawBefore =
    typeof args.beforePosition === 'number' && Number.isFinite(args.beforePosition)
      ? Math.floor(args.beforePosition)
      : allMessages.length;
  const end = Math.min(allMessages.length, Math.max(0, rawBefore));
  const start = Math.max(0, end - limit);

  const slice = allMessages.slice(start, end).map((m, idx) => {
    const position = start + idx;
    const text = m.content || '';
    const contentSlice = sliceWithHint({
      text,
      offset: 0,
      length: maxChars,
      hint: `Call read_chat with conversationId="${targetConv.id}", messageId="${m.id}", untruncate=true (or charOffset=${maxChars}) to read the full message.`,
    });
    const toolCalls =
      includeToolCalls && m.toolCalls && m.toolCalls.length > 0
        ? m.toolCalls.map((tc) =>
            serializeToolCallSummary({
              tc,
              conversationId: targetConv.id,
              messageId: m.id,
              maxChars: maxToolChars,
              untruncate,
            })
          )
        : [];
    return {
      position,
      id: m.id,
      role: m.role,
      content: contentSlice.text,
      totalChars: contentSlice.totalChars,
      contentTruncated: contentSlice.truncated,
      nextCharOffset: contentSlice.nextCharOffset ?? null,
      untruncateHint: contentSlice.untruncateHint,
      modelDisplayName: m.modelDisplayName ?? null,
      attachments: (m.attachments ?? []).map((a) => ({
        name: a.name,
        category: a.category,
        mimeType: a.mimeType,
      })),
      toolCallCount: m.toolCalls?.length ?? 0,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      createdAt: m.createdAt,
    };
  });

  return {
    conversation: convSummary,
    hasEarlier: start > 0,
    earlierBeforePosition: start > 0 ? start : null,
    messages: slice,
  };
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export async function handleEnsembleMcpHttp(
  req: Request,
  res: Response,
  broadcast: BroadcastFn,
  callbacksOrAttach?: ((conversationId: string, artifactId: string) => string | null) | EnsembleMcpCallbacks
): Promise<void> {
  const callbacks: EnsembleMcpCallbacks =
    typeof callbacksOrAttach === 'function'
      ? { onArtifactPresented: callbacksOrAttach }
      : callbacksOrAttach ?? {};
  const onArtifactPresented = callbacks.onArtifactPresented;
  if (req.method === 'GET') {
    res.status(405).json({ error: 'Use POST JSON-RPC for Ensemble MCP endpoint' });
    return;
  }
  if (req.method === 'DELETE') {
    res.status(200).json({ ok: true });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const scoped = verifyMcpSessionToken(token);
  if (!scoped) {
    res.status(401).json(jsonRpcError(null, -32001, 'Unauthorized MCP session token'));
    return;
  }

  const conv = getUserConversation(scoped.conversationId, scoped.userId);
  if (!conv) {
    res.status(404).json(jsonRpcError(null, -32004, 'Conversation not found for session scope'));
    return;
  }

  const userRecord = getUserById(scoped.userId);
  const resolvedAgent = resolveModelOrAgentForUser(
    conv.modelEntryId,
    scoped.userId,
    userRecord?.role ?? 'user'
  )?.agent;
  const allowPorts = resolvedAgent ? resolvedAgent.enabledTools.ports : true;
  const allowArtifacts = resolvedAgent ? resolvedAgent.enabledTools.artifacts : true;
  const allowWeb = resolvedAgent ? resolvedAgent.enabledTools.web : true;
  const allowBrowser = resolvedAgent ? resolvedAgent.enabledTools.browser : true;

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
        serverInfo: { name: 'ensemble', version: '0.3.0' },
      })
    );
    return;
  }

  if (rpc.method === 'ping') {
    res.json(jsonRpcResult(id, {}));
    return;
  }

  if (rpc.method === 'tools/list') {
    const settings = getSiteSettings();
    const portTools = allowPorts ? MCP_TOOLS : [];
    const artTools = settings.artifactsEnabled && allowArtifacts ? ARTIFACT_MCP_TOOLS : [];
    const chatTools = settings.chatCollaborationEnabled ? CHAT_COLLAB_MCP_TOOLS : [];
    const webTools = settings.webSearchEnabled && allowWeb ? WEB_SEARCH_MCP_TOOLS : [];
    const browserTools =
      settings.browserEnabled && allowBrowser ? listBrowserToolsForModel() : [];
    const tools = [...portTools, ...artTools, ...chatTools, ...webTools, ...browserTools];
    res.json(jsonRpcResult(id, { tools }));
    return;
  }

  if (rpc.method === 'tools/call') {
    const params = rpc.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};

    const settings = getSiteSettings();
    if (!settings.ensembleMcpEnabled) {
      res.json(
        jsonRpcResult(id, {
          isError: true,
          content: [{ type: 'text', text: 'The Ensemble MCP server is disabled by an administrator.' }],
        })
      );
      return;
    }

    const sendToolCallResult = (result: unknown) => {
      recordMcpToolExecution({
        conversationId: conv.id,
        serverName: 'ensemble',
        toolName,
        args,
        result,
      });
      res.json(jsonRpcResult(id, result));
    };

    try {
      if (toolName === 'scan_ports') {
        if (!allowPorts) throw new Error('Port tools are disabled for this agent.');
        const detected = await scanConversationListeningPorts(conv.id, scoped.userId);
        const forwards = listUserPortForwards(scoped.userId, conv.id);
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify({ detected, forwards }, null, 2) }],
        });
        return;
      }

      if (toolName === 'list_port_forwards') {
        if (!allowPorts) throw new Error('Port tools are disabled for this agent.');
        const baseUrl = resolvePublicBaseUrl(conv.id);
        const forwards = listUserPortForwards(scoped.userId, conv.id).map((f) => ({
          ...f,
          ...buildForwardPublicUrl(baseUrl, f),
        }));
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify({ baseUrl, forwards }, null, 2) }],
        });
        return;
      }

      if (toolName === 'expose_port') {
        if (!allowPorts) throw new Error('Port tools are disabled for this agent.');
        if (!settings.portForwardingEnabled) {
          throw new Error('Port forwarding is currently disabled by an administrator.');
        }
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('port must be an integer between 1 and 65535.');
        }
        const check = await validatePortExposable(conv.id, scoped.userId, port);
        if (!check.allowed) {
          throw new Error(check.reason || `Port ${port} is an internal port and cannot be exposed.`);
        }
        const baseUrl = resolvePublicBaseUrl(conv.id);
        const existingForwards = listUserPortForwards(scoped.userId, conv.id);
        const already = existingForwards.find((f) => f.containerPort === port && f.status === 'active');
        if (already) {
          const { proxyPath, url } = buildForwardPublicUrl(baseUrl, already);
          sendToolCallResult({
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    forward: already,
                    url,
                    proxyPath,
                    message: `The website is running on ${url}`,
                  },
                  null,
                  2
                ),
              },
            ],
          });
          return;
        }

        const totalForUser = listUserPortForwards(scoped.userId).filter((f) => f.status === 'active');
        if (totalForUser.length >= settings.maxPortForwardsPerUser) {
          throw new Error(`Maximum active port forwards reached (${settings.maxPortForwardsPerUser}).`);
        }

        const label =
          typeof args.label === 'string' && args.label.trim() ? args.label.trim() : `Port ${port}`;
        const publicAccess = Boolean(args.publicAccess);

        const created = createPortForward({
          userId: scoped.userId,
          conversationId: conv.id,
          containerName: conv.containerName || '',
          containerPort: port,
          label,
          publicAccess,
        });
        broadcast(conv.id, {
          type: 'forwards_updated',
          conversationId: conv.id,
          forwards: listUserPortForwards(scoped.userId, conv.id),
        });
        const { proxyPath, url } = buildForwardPublicUrl(baseUrl, created);

        sendToolCallResult({
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  forward: created,
                  url,
                  proxyPath,
                  message: `The website is running on ${url}`,
                },
                null,
                2
              ),
            },
          ],
        });
        return;
      }

      if (toolName === 'remove_port_forward') {
        if (!allowPorts) throw new Error('Port tools are disabled for this agent.');
        const forwardId = typeof args.forwardId === 'string' ? args.forwardId.trim() : '';
        const existing = getPortForwardById(forwardId);
        if (!existing || existing.userId !== scoped.userId || existing.conversationId !== conv.id) {
          throw new Error('Port forward not found in this conversation.');
        }
        deletePortForward(forwardId);
        broadcast(conv.id, {
          type: 'forwards_updated',
          conversationId: conv.id,
          forwards: listUserPortForwards(scoped.userId, conv.id),
        });
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify({ removed: true, forwardId }) }],
        });
        return;
      }

      if (toolName === 'list_artifacts') {
        if (!allowArtifacts) throw new Error('Artifact tools are disabled for this agent.');
        if (!settings.artifactsEnabled) {
          throw new Error('Artifacts are currently disabled by an administrator.');
        }
        const artifacts = listConversationArtifacts(conv.id, scoped.userId).map((a) => ({
          id: a.id,
          title: a.title,
          filePath: a.filePath,
          type: a.type,
          version: a.version,
          updatedAt: a.updatedAt,
        }));
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify({ artifacts }, null, 2) }],
        });
        return;
      }

      if (toolName === 'present_artifact') {
        if (!allowArtifacts) throw new Error('Artifact tools are disabled for this agent.');
        if (!settings.artifactsEnabled) {
          throw new Error('Artifacts are currently disabled by an administrator.');
        }
        const rawContent = typeof args.content === 'string' ? args.content : undefined;
        let rawPath = typeof args.path === 'string' ? args.path.trim() : '';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (!title) {
          throw new Error('title is required.');
        }
        if (!rawPath && rawContent === undefined) {
          throw new Error('path is required (or pass content to write and display a new workspace artifact).');
        }
        const requestedType = typeof args.type === 'string' ? args.type : undefined;
        if (!rawPath && rawContent !== undefined) {
          rawPath = deriveArtifactRelPath(title, requestedType);
        }
        if (rawContent !== undefined) {
          if (Buffer.byteLength(rawContent, 'utf8') > 2 * 1024 * 1024) {
            throw new Error('Artifact content exceeds 2 MB artifact preview limit.');
          }
          writeWorkspaceTextFile(scoped.userId, conv.id, rawPath, rawContent);
        }
        const file = readWorkspaceFileContent(scoped.userId, conv.id, rawPath);
        if (file.tooLarge) {
          throw new Error('File exceeds 2 MB artifact preview limit.');
        }
        if (file.isBinary) {
          throw new Error(
            'Binary files cannot be displayed as a text/interactive artifact; link the workspace file in markdown instead.'
          );
        }
        const { type, language } = inferArtifactTypeAndLanguage(
          file.path,
          requestedType
        );
        const containerFilePath = `/workspace/${file.path}`;
        let saved = upsertConversationArtifact({
          id: typeof args.artifactId === 'string' && args.artifactId.trim() ? args.artifactId.trim() : undefined,
          conversationId: conv.id,
          userId: scoped.userId,
          title,
          filePath: containerFilePath,
          type,
          language,
          content: file.content,
        });
        const attachedMessageId = onArtifactPresented?.(conv.id, saved.id) ?? null;
        if (attachedMessageId && saved.messageId !== attachedMessageId) {
          db.prepare('UPDATE artifacts SET message_id = ? WHERE id = ? AND conversation_id = ? AND user_id = ?').run(
            attachedMessageId,
            saved.id,
            conv.id,
            scoped.userId
          );
          saved = { ...saved, messageId: attachedMessageId };
        }
        broadcast(conv.id, {
          type: 'artifact_updated',
          conversationId: conv.id,
          messageId: attachedMessageId,
          artifact: saved,
          focus: true,
        });
        sendToolCallResult({
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  artifact: {
                    id: saved.id,
                    title: saved.title,
                    filePath: saved.filePath,
                    type: saved.type,
                    version: saved.version,
                  },
                  message: `Artifact "${saved.title}" (v${saved.version}) from ${saved.filePath} is now displayed to the user.`,
                },
                null,
                2
              ),
            },
          ],
        });
        return;
      }

      if (toolName === 'list_chats') {
        if (!settings.chatCollaborationEnabled) {
          throw new Error('Cross-chat tools are disabled by an administrator.');
        }
        const payload = executeEnsembleListChatsTool({
          userId: scoped.userId,
          currentConversationId: conv.id,
          args,
        });
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        });
        return;
      }

      if (toolName === 'list_available_models') {
        if (!settings.chatCollaborationEnabled) {
          throw new Error('Cross-chat tools are disabled by an administrator.');
        }
        const userRole = userRecord?.role ?? 'user';
        const models = listUserModelsAndAgents(scoped.userId, userRole, false).map((m) => ({
          id: m.id,
          displayName: m.displayName,
          description: m.description ?? '',
          thinkingLevels: m.thinkingLevels ?? [],
          defaultThinkingLevel: m.defaultThinkingLevel ?? null,
          isAgent: m.kind === 'agent',
        }));
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify({ models }, null, 2) }],
        });
        return;
      }

      if (toolName === 'read_chat') {
        if (!settings.chatCollaborationEnabled) {
          throw new Error('Cross-chat tools are disabled by an administrator.');
        }
        const payload = executeEnsembleReadChatTool({
          userId: scoped.userId,
          args,
        });
        sendToolCallResult({
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        });
        return;
      }

      if (toolName === 'send_chat_message') {
        if (!settings.chatCollaborationEnabled) {
          throw new Error('Cross-chat tools are disabled by an administrator.');
        }
        if (!callbacks.onSubmitChatPrompt) {
          throw new Error('Cross-chat message submission is unavailable.');
        }
        const targetId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (!targetId) throw new Error('conversationId is required.');
        if (!content) throw new Error('content is required.');
        if (targetId === conv.id) {
          throw new Error('Cannot send a cross-chat message to the current conversation.');
        }
        const targetConv = getUserConversation(targetId, scoped.userId);
        if (!targetConv) {
          throw new Error('Target conversation not found for this user.');
        }
        const userRole = userRecord?.role ?? 'user';
        const requestedModel =
          typeof args.modelEntryId === 'string' && args.modelEntryId.trim()
            ? args.modelEntryId.trim()
            : targetConv.modelEntryId;
        const resolved = resolveModelOrAgentForUser(requestedModel, scoped.userId, userRole);
        if (!resolved) {
          throw new Error('Selected model is unavailable or restricted for this user.');
        }
        const effectivePolicy = clampPermissionPolicy(
          targetConv.permissionPolicy ?? resolved.defaultPermissionPolicy,
          resolved.maxPermissionPolicy
        );
        const deliveryMode = args.deliveryMode === 'steer' ? 'steer' : 'queue';
        const attributedContent = `[Message from chat "${conv.title}" (${conv.id})]\n\n${content}`;
        await callbacks.onSubmitChatPrompt({
          conversationId: targetConv.id,
          userId: scoped.userId,
          content: attributedContent,
          modelEntryId: resolved.agent ? resolved.agent.id : resolved.modelEntry.id,
          permissionPolicy: effectivePolicy,
          thinkingLevel: targetConv.thinkingLevel ?? resolved.modelEntry.defaultThinkingLevel ?? null,
          deliveryMode,
        });
        callbacks.broadcastUser?.(scoped.userId, {
          type: 'conversation_updated',
          conversation: getUserConversation(targetConv.id, scoped.userId) ?? targetConv,
        });
        sendToolCallResult({
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  submitted: true,
                  conversationId: targetConv.id,
                  title: targetConv.title,
                  deliveryMode,
                },
                null,
                2
              ),
            },
          ],
        });
        return;
      }

      if (toolName === 'create_chat') {
        if (!settings.chatCollaborationEnabled) {
          throw new Error('Cross-chat tools are disabled by an administrator.');
        }
        const userRole = userRecord?.role ?? 'user';
        const requestedModel =
          typeof args.modelEntryId === 'string' && args.modelEntryId.trim()
            ? args.modelEntryId.trim()
            : conv.modelEntryId;
        const resolved = resolveModelOrAgentForUser(requestedModel, scoped.userId, userRole);
        if (!resolved) {
          throw new Error('Requested model is unavailable or restricted for this user.');
        }
        const projectId =
          typeof args.projectId === 'string' && args.projectId.trim()
            ? args.projectId.trim()
            : null;
        if (projectId && !getUserProject(projectId, scoped.userId)) {
          throw new Error('Project not found for this user.');
        }
        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim().slice(0, 160)
            : 'New chat';
        const allowedThinking = resolved.modelEntry.thinkingLevels ?? [];
        const requestedThinking =
          typeof args.thinkingLevel === 'string' &&
          allowedThinking.includes(args.thinkingLevel as ThinkingLevel)
            ? (args.thinkingLevel as ThinkingLevel)
            : resolved.modelEntry.defaultThinkingLevel ?? null;
        const effectiveModelId = resolved.agent ? resolved.agent.id : resolved.modelEntry.id;
        const effectivePolicy = clampPermissionPolicy(
          resolved.defaultPermissionPolicy,
          resolved.maxPermissionPolicy
        );
        const newId = `conv_${randomUUID().slice(0, 12)}`;
        const created = createConversation({
          id: newId,
          userId: scoped.userId,
          projectId,
          title,
          modelEntryId: effectiveModelId,
          permissionPolicy: effectivePolicy,
          thinkingLevel: requestedThinking,
        });
        callbacks.broadcastUser?.(scoped.userId, {
          type: 'conversation_updated',
          conversation: created,
        });
        const initialMessage =
          typeof args.message === 'string' && args.message.trim() ? args.message.trim() : '';
        let submitted = false;
        if (initialMessage && callbacks.onSubmitChatPrompt) {
          const attributedContent = `[Started by chat "${conv.title}" (${conv.id})]\n\n${initialMessage}`;
          await callbacks.onSubmitChatPrompt({
            conversationId: created.id,
            userId: scoped.userId,
            content: attributedContent,
            modelEntryId: effectiveModelId,
            permissionPolicy: effectivePolicy,
            thinkingLevel: requestedThinking,
            deliveryMode: 'queue',
          });
          submitted = true;
        }
        sendToolCallResult({
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  conversationId: created.id,
                  title: created.title,
                  modelEntryId: effectiveModelId,
                  modelDisplayName: resolved.agent?.name ?? resolved.modelEntry.displayName,
                  projectId,
                  submitted,
                },
                null,
                2
              ),
            },
          ],
        });
        return;
      }

      if (toolName === 'web_search') {
        if (!allowWeb) throw new Error('Web search tools are disabled for this agent.');
        if (!settings.webSearchEnabled) {
          throw new Error('Web search is currently disabled by an administrator.');
        }
        const payload = await executeWebSearchTool({
          userId: scoped.userId,
          args,
        });
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        });
        return;
      }

      if (toolName === 'web_scrape') {
        if (!allowWeb) throw new Error('Web scrape tools are disabled for this agent.');
        if (!settings.webSearchEnabled) {
          throw new Error('Web search is currently disabled by an administrator.');
        }
        const payload = await executeWebScrapeTool({
          userId: scoped.userId,
          args,
        });
        sendToolCallResult({
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        });
        return;
      }

      if (isBrowserToolName(toolName)) {
        if (!allowBrowser) throw new Error('Browser tools are disabled for this agent.');
        if (!settings.browserEnabled) {
          throw new Error('Browser automation is currently disabled by an administrator.');
        }
        const out = await browserManager.callTool({
          conversationId: conv.id,
          userId: scoped.userId,
          toolName,
          args,
        });
        const content: Array<Record<string, unknown>> = [];
        if (out.text) content.push({ type: 'text', text: out.text });
        for (const img of out.images) {
          content.push({ type: 'image', data: img.data, mimeType: img.mimeType });
        }
        sendToolCallResult({
          isError: out.isError,
          content: content.length > 0 ? content : [{ type: 'text', text: 'ok' }],
        });
        return;
      }

      res.json(jsonRpcError(id, -32601, `Unknown tool: ${toolName}`));
    } catch (err) {
      sendToolCallResult({
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      });
    }
    return;
  }

  res.json(jsonRpcError(id, -32601, `Method not found: ${rpc.method ?? ''}`));
}
