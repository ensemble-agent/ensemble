import type {
  AgentConfig,
  ChatMessage,
  MessageBlock,
  ModelEntry,
  ProviderConfig,
  ThinkingLevel,
  ToolCallContentPart,
  ToolCallItem,
  UserRole,
  WsServerMessage,
} from '../shared/types.js';
import type { DeviceToolResult } from '../shared/device-protocol.js';
import {
  callDeviceTool,
  cancelDeviceCallsForConversation,
  getAttachedDeviceDetails,
  getDeviceControlSettings,
  getDeviceToolsForConversation,
  type ModelDeviceTool,
} from './device-bridge.js';
import { getConversationInternal, getSiteSettings, listUserMessages, saveMessage } from './db.js';
import {
  executeEnsembleListChatsTool,
  executeEnsembleReadChatTool,
  getEnsembleReadOnlyChatTools,
  getEnsembleWebTools,
} from './ensemble-mcp.js';
import { executeWebScrapeTool, executeWebSearchTool } from './web-search/index.js';
import {
  browserManager,
  isBrowserToolName,
  listBrowserToolsForModel,
} from './browser/manager.js';
import {
  buildAgentContextAddon,
  buildDeviceContextAddon,
  buildProjectContextAddon,
  buildSkillsContextAddon,
  syncAgentFilesToWorkspace,
  syncUserSkillsToWorkspace,
} from './agent-runtime.js';
import { prepareAttachmentContextForPrompt, type PreparedAttachmentBinary } from './attachments.js';
import {
  callCustomMcpToolDirect,
  closeConversationMcpTransports,
  listCustomMcpToolsForDirectApi,
  resolveActiveCustomMcpServerIds,
} from './custom-mcp.js';
import {
  handleRateLimitAndRotate,
  isRateLimitError,
  markAccountUsed,
  selectActiveAccount,
} from './account-rotator.js';
import { computeConversationContextUsage, recordRuntimeContextUsage } from './context-manager.js';

function appendBlock(message: ChatMessage, type: 'thought' | 'text', delta: string): void {
  const blocks: MessageBlock[] = message.blocks ? [...message.blocks] : [];
  const last = blocks[blocks.length - 1];
  if (last && (last.type === 'thought' || last.type === 'text') && last.type === type) {
    blocks[blocks.length - 1] = { ...last, text: last.text + delta };
  } else {
    blocks.push({
      id: `blk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      text: delta,
    });
  }
  message.blocks = blocks;
}

function appendToolCallBlock(message: ChatMessage, toolCall: ToolCallItem): void {
  const existing = message.toolCalls ?? [];
  const idx = existing.findIndex((t) => t.toolCallId === toolCall.toolCallId);
  if (idx >= 0) {
    existing[idx] = toolCall;
  } else {
    existing.push(toolCall);
  }
  message.toolCalls = existing;
  const blocks: MessageBlock[] = message.blocks ? [...message.blocks] : [];
  if (!blocks.some((b) => b.type === 'tool_call' && b.toolCallId === toolCall.toolCallId)) {
    blocks.push({ id: `blk_tc_${toolCall.toolCallId}`, type: 'tool_call', toolCallId: toolCall.toolCallId });
    message.blocks = blocks;
  }
}

const WORKSPACE_VISIBILITY_GUIDANCE =
  'Note: The only files the user can access, open, or see embedded in chat are inside the workspace directory (/workspace). If you create or save any file or image outside /workspace (such as /tmp), move or copy it into /workspace before referencing or embedding it.';

function buildApiSystemPrompt(
  modelSystemPrompt?: string | null,
  agent?: AgentConfig | null,
  userId?: string,
  userRole: UserRole = 'user',
  projectId?: string | null,
  deviceAddon?: string
): string {
  const agentAddon = agent
    ? buildAgentContextAddon({ agent, workspaceCwd: '/workspace' })
    : '';
  const skillsAddon = userId
    ? buildSkillsContextAddon({ userId, userRole, workspaceCwd: '/workspace' })
    : '';
  const projectAddon =
    userId && projectId
      ? buildProjectContextAddon({ userId, projectId, workspaceCwd: '/workspace' })
      : '';
  return [
    WORKSPACE_VISIBILITY_GUIDANCE,
    modelSystemPrompt?.trim() || '',
    agentAddon,
    skillsAddon,
    projectAddon,
    deviceAddon?.trim() || '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;
type UserBroadcastFn = (userId: string, msg: WsServerMessage) => void;

export interface DeviceApiDeps {
  getDeviceToolsForConversation: typeof getDeviceToolsForConversation;
  getAttachedDeviceDetails: typeof getAttachedDeviceDetails;
  callDeviceTool: typeof callDeviceTool;
  getDeviceControlSettings: typeof getDeviceControlSettings;
  cancelDeviceCallsForConversation: typeof cancelDeviceCallsForConversation;
}

export interface NormalizedDirectToolOutcome {
  isError: boolean;
  text: string;
  images: Array<{ mimeType: string; data: string }>;
}

interface DirectMcpToolEntry {
  serverId: string;
  toolName: string;
  fullName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ParsedToolCallInput {
  id: string;
  name: string;
  argumentsJson: string;
}

const STREAM_OUTPUT_THROTTLE_MS = 250;

function createAbortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

export function normalizeDeviceToolOutcome(
  result: DeviceToolResult,
  streamedFallback = ''
): NormalizedDirectToolOutcome {
  const textParts: string[] = [];
  const images: Array<{ mimeType: string; data: string }> = [];

  for (const part of result.content ?? []) {
    if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
      textParts.push(part.text);
    } else if (
      part.type === 'image' &&
      typeof part.data === 'string' &&
      typeof part.mimeType === 'string'
    ) {
      images.push({ mimeType: part.mimeType, data: part.data });
    }
  }

  if (result.meta && Object.keys(result.meta).length > 0) {
    textParts.push(JSON.stringify({ meta: result.meta }));
  }

  if (!result.ok) {
    const code = result.error?.code;
    const message = result.error?.message || 'Device tool execution failed';
    const errText = code ? `${code}: ${message}` : message;
    if (!textParts.some((t) => t.includes(errText))) {
      textParts.unshift(errText);
    }
    return {
      isError: true,
      text: textParts.join('\n'),
      images,
    };
  }

  if (textParts.length === 0 && streamedFallback) {
    textParts.push(streamedFallback);
  }
  if (textParts.length === 0 && images.length === 0) {
    textParts.push('ok');
  }

  return {
    isError: false,
    text: textParts.join('\n'),
    images,
  };
}

export function formatAnthropicToolResultBlock(
  toolUseId: string,
  outcome: NormalizedDirectToolOutcome
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    type: 'tool_result',
    tool_use_id: toolUseId,
    ...(outcome.isError ? { is_error: true } : {}),
  };
  if (outcome.images.length > 0) {
    const blocks: Array<Record<string, unknown>> = [];
    if (outcome.text) {
      blocks.push({ type: 'text', text: outcome.text });
    }
    for (const img of outcome.images) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType || 'image/jpeg',
          data: img.data,
        },
      });
    }
    return { ...base, content: blocks };
  }
  return { ...base, content: outcome.text };
}

export function formatOpenAiToolResultMessage(
  toolCallId: string,
  outcome: NormalizedDirectToolOutcome
): Record<string, unknown> {
  const parts: string[] = [];
  if (outcome.text) {
    parts.push(outcome.text);
  }
  for (const img of outcome.images) {
    parts.push(
      `[Image returned (${img.mimeType || 'image/jpeg'}) — omitted because this provider does not support image tool-result content]`
    );
  }
  return {
    role: 'tool',
    tool_call_id: toolCallId,
    content: parts.join('\n') || 'ok',
  };
}

async function executeDirectToolCall(params: {
  tc: ParsedToolCallInput;
  conversationId: string;
  userId: string;
  assistantMessage: ChatMessage;
  broadcast: BroadcastFn;
  mcpTools: DirectMcpToolEntry[];
  deviceTools: ModelDeviceTool[];
  deviceDeps: DeviceApiDeps;
  allowWeb: boolean;
  allowBrowser: boolean;
  signal: AbortSignal;
}): Promise<NormalizedDirectToolOutcome> {
  const {
    tc,
    conversationId,
    userId,
    assistantMessage,
    broadcast,
    mcpTools,
    deviceTools,
    deviceDeps,
    allowWeb,
    allowBrowser,
    signal,
  } = params;

  if (signal.aborted) {
    throw createAbortError();
  }

  let parsedArgs: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(tc.argumentsJson || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsedArgs = parsed as Record<string, unknown>;
    }
  } catch {
    parsedArgs = {};
  }

  const matchedMcpTool = mcpTools.find((t) => t.fullName === tc.name);
  const isEnsembleChatTool =
    !matchedMcpTool && (tc.name === 'list_chats' || tc.name === 'read_chat');
  const isEnsembleWebTool =
    !matchedMcpTool &&
    !isEnsembleChatTool &&
    (tc.name === 'web_search' || tc.name === 'web_scrape');
  const isBrowserTool =
    !matchedMcpTool &&
    !isEnsembleChatTool &&
    !isEnsembleWebTool &&
    isBrowserToolName(tc.name);
  const isDeviceTool =
    !matchedMcpTool &&
    !isEnsembleChatTool &&
    !isEnsembleWebTool &&
    !isBrowserTool &&
    (deviceTools.some((t) => t.name === tc.name) || tc.name.startsWith('device_'));

  const item: ToolCallItem = {
    toolCallId: tc.id,
    title: matchedMcpTool
      ? `MCP: ${matchedMcpTool.toolName}`
      : isEnsembleChatTool
        ? `Ensemble: ${tc.name}`
        : isEnsembleWebTool
          ? `Web: ${tc.name === 'web_search' ? 'Search' : 'Scrape'}`
          : isBrowserTool
            ? `Browser: ${tc.name.replace(/^browser_/, '')}`
            : isDeviceTool
              ? `Device: ${tc.name}`
              : tc.name,
    name: tc.name,
    kind: isEnsembleWebTool || isBrowserTool ? 'fetch' : 'execute',
    status: 'in_progress',
    rawInput: parsedArgs,
  };
  appendToolCallBlock(assistantMessage, item);
  broadcast(conversationId, {
    type: 'tool_call_update',
    conversationId,
    messageId: assistantMessage.id,
    toolCall: item,
  });

  let outcome: NormalizedDirectToolOutcome;

  if (matchedMcpTool) {
    const mcpOut = await callCustomMcpToolDirect({
      serverId: matchedMcpTool.serverId,
      conversationId,
      userId,
      toolName: matchedMcpTool.toolName,
      args: parsedArgs,
    });
    outcome = {
      isError: Boolean(mcpOut.isError),
      text: mcpOut.text,
      images: [],
    };
  } else if (isEnsembleChatTool) {
    const siteSettings = getSiteSettings();
    if (!siteSettings.ensembleMcpEnabled || !siteSettings.chatCollaborationEnabled) {
      outcome = {
        isError: true,
        text: 'Cross-chat tools are disabled by an administrator.',
        images: [],
      };
    } else {
      try {
        const result =
          tc.name === 'list_chats'
            ? executeEnsembleListChatsTool({
                userId,
                currentConversationId: conversationId,
                args: parsedArgs,
              })
            : executeEnsembleReadChatTool({
                userId,
                args: parsedArgs,
              });
        outcome = {
          isError: false,
          text: JSON.stringify(result, null, 2),
          images: [],
        };
      } catch (err) {
        outcome = {
          isError: true,
          text: err instanceof Error ? err.message : String(err),
          images: [],
        };
      }
    }
  } else if (isEnsembleWebTool) {
    const siteSettings = getSiteSettings();
    if (!allowWeb) {
      outcome = {
        isError: true,
        text: 'Web search tools are disabled for this agent.',
        images: [],
      };
    } else if (!siteSettings.webSearchEnabled) {
      outcome = {
        isError: true,
        text: 'Web search is currently disabled by an administrator.',
        images: [],
      };
    } else {
      try {
        const result =
          tc.name === 'web_search'
            ? await executeWebSearchTool({
                userId,
                args: parsedArgs,
                signal,
              })
            : await executeWebScrapeTool({
                userId,
                args: parsedArgs,
                signal,
              });
        outcome = {
          isError: false,
          text: JSON.stringify(result, null, 2),
          images: [],
        };
      } catch (err) {
        if (signal.aborted) {
          throw err instanceof Error && err.name === 'AbortError' ? err : createAbortError();
        }
        outcome = {
          isError: true,
          text: err instanceof Error ? err.message : String(err),
          images: [],
        };
      }
    }
  } else if (isBrowserTool) {
    const siteSettings = getSiteSettings();
    if (!allowBrowser) {
      outcome = {
        isError: true,
        text: 'Browser tools are disabled for this agent.',
        images: [],
      };
    } else if (!siteSettings.browserEnabled) {
      outcome = {
        isError: true,
        text: 'Browser automation is currently disabled by an administrator.',
        images: [],
      };
    } else {
      try {
        const res = await browserManager.callTool({
          conversationId,
          userId,
          toolName: tc.name,
          args: parsedArgs,
          signal,
        });
        outcome = {
          isError: res.isError,
          text: res.text,
          images: res.images,
        };
      } catch (err) {
        if (signal.aborted) {
          throw err instanceof Error && err.name === 'AbortError' ? err : createAbortError();
        }
        outcome = {
          isError: true,
          text: err instanceof Error ? err.message : String(err),
          images: [],
        };
      }
    }
  } else if (isDeviceTool) {
    const deviceSettings = deviceDeps.getDeviceControlSettings();
    if (!deviceSettings.enabled) {
      outcome = {
        isError: true,
        text: 'disabled_by_admin: Device control is disabled by an administrator.',
        images: [],
      };
    } else {
      let streamedOutput = '';
      let lastEmitAt = 0;
      let flushTimer: NodeJS.Timeout | null = null;
      let finished = false;

      const emitProgress = () => {
        if (finished) return;
        lastEmitAt = Date.now();
        const tail = streamedOutput.slice(-8000);
        const progressItem: ToolCallItem = {
          ...item,
          status: 'in_progress',
          rawOutput: streamedOutput.slice(-1200),
          content: tail ? [{ type: 'text', text: tail }] : undefined,
        };
        appendToolCallBlock(assistantMessage, progressItem);
        scheduleApiTurnSave(conversationId, false);
        broadcast(conversationId, {
          type: 'tool_call_update',
          conversationId,
          messageId: assistantMessage.id,
          toolCall: progressItem,
        });
      };

      try {
        const devRes = await deviceDeps.callDeviceTool({
          userId,
          conversationId,
          tool: tc.name,
          args: parsedArgs,
          timeoutMs: deviceSettings.toolTimeoutMs,
          signal,
          onOutput: (_stream, chunk) => {
            if (finished || !chunk) return;
            streamedOutput += chunk;
            if (streamedOutput.length > 32_000) {
              streamedOutput = streamedOutput.slice(-32_000);
            }
            const now = Date.now();
            const elapsed = now - lastEmitAt;
            if (elapsed >= STREAM_OUTPUT_THROTTLE_MS) {
              if (flushTimer) {
                clearTimeout(flushTimer);
                flushTimer = null;
              }
              emitProgress();
            } else if (!flushTimer) {
              flushTimer = setTimeout(() => {
                flushTimer = null;
                emitProgress();
              }, STREAM_OUTPUT_THROTTLE_MS - elapsed);
              flushTimer.unref?.();
            }
          },
        });
        outcome = normalizeDeviceToolOutcome(devRes, streamedOutput);
      } catch (err) {
        const isAbort = signal.aborted || (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          const cancelledItem: ToolCallItem = {
            ...item,
            status: 'failed',
            rawOutput: (streamedOutput || 'Cancelled').slice(-1200),
            content: [{ type: 'text', text: (streamedOutput || 'Cancelled').slice(-8000) }],
          };
          appendToolCallBlock(assistantMessage, cancelledItem);
          scheduleApiTurnSave(conversationId, true);
          broadcast(conversationId, {
            type: 'tool_call_update',
            conversationId,
            messageId: assistantMessage.id,
            toolCall: cancelledItem,
          });
          throw err instanceof Error && err.name === 'AbortError' ? err : createAbortError();
        }
        outcome = {
          isError: true,
          text: err instanceof Error ? err.message : String(err),
          images: [],
        };
      } finally {
        finished = true;
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
      }
    }
  } else {
    outcome = {
      isError: true,
      text: `Unknown tool: ${tc.name}`,
      images: [],
    };
  }

  const doneContent: ToolCallContentPart[] = [];
  if (outcome.text) {
    doneContent.push({ type: 'text', text: outcome.text.slice(0, 8000) });
  }
  for (const img of outcome.images) {
    doneContent.push({
      type: 'image',
      mimeType: img.mimeType,
      text: img.data.length <= 2_100_000 ? `data:${img.mimeType};base64,${img.data}` : undefined,
    });
  }

  const doneItem: ToolCallItem = {
    ...item,
    status: outcome.isError ? 'failed' : 'completed',
    rawOutput: (outcome.text || (outcome.images.length > 0 ? '[image]' : 'ok')).slice(0, 1200),
    content: doneContent,
  };
  appendToolCallBlock(assistantMessage, doneItem);
  scheduleApiTurnSave(conversationId, true);
  broadcast(conversationId, {
    type: 'tool_call_update',
    conversationId,
    messageId: assistantMessage.id,
    toolCall: doneItem,
  });

  if (signal.aborted) {
    throw createAbortError();
  }

  return outcome;
}

const activeApiControllers = new Map<string, AbortController>();
const activeApiTurns = new Map<
  string,
  {
    userId: string;
    message: ChatMessage;
    saveTimer: NodeJS.Timeout | null;
    cancelDeviceCalls?: typeof cancelDeviceCallsForConversation;
  }
>();

export function isApiTurnRunning(conversationId: string): boolean {
  return activeApiTurns.has(conversationId);
}

export function listRunningApiConversationIdsForUser(userId: string): string[] {
  const ids: string[] = [];
  for (const [convId, entry] of activeApiTurns.entries()) {
    if (entry.userId === userId) ids.push(convId);
  }
  return ids;
}

export function getActiveApiTurnMessage(conversationId: string): ChatMessage | null {
  const entry = activeApiTurns.get(conversationId);
  if (!entry) return null;
  return {
    ...(JSON.parse(JSON.stringify(entry.message)) as ChatMessage),
    isStreaming: true,
  };
}

function scheduleApiTurnSave(conversationId: string, immediate = false): void {
  const entry = activeApiTurns.get(conversationId);
  if (!entry) return;
  if (immediate) {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    saveMessage(entry.message);
    return;
  }
  if (entry.saveTimer) return;
  entry.saveTimer = setTimeout(() => {
    const cur = activeApiTurns.get(conversationId);
    if (!cur) return;
    cur.saveTimer = null;
    saveMessage(cur.message);
  }, 300);
  entry.saveTimer.unref();
}

export function cancelApiTurn(conversationId: string): boolean {
  const active = activeApiTurns.get(conversationId);
  if (active) {
    (active.cancelDeviceCalls ?? cancelDeviceCallsForConversation)(
      active.userId,
      conversationId,
      'turn_cancelled'
    );
  }
  const ctrl = activeApiControllers.get(conversationId);
  if (ctrl) {
    ctrl.abort();
    activeApiControllers.delete(conversationId);
    return true;
  }
  return false;
}

export async function runDirectApiTurn(params: {
  conversationId: string;
  userId: string;
  userRole?: UserRole;
  provider: ProviderConfig;
  modelEntry: ModelEntry;
  agent?: AgentConfig | null;
  thinkingLevel?: ThinkingLevel | null;
  assistantMessage: ChatMessage;
  broadcast: BroadcastFn;
  userBroadcast?: UserBroadcastFn;
  deviceDeps?: Partial<DeviceApiDeps>;
}): Promise<void> {
  const { conversationId, userId, provider, modelEntry, agent, assistantMessage, broadcast, userBroadcast } = params;
  const deviceDeps: DeviceApiDeps = {
    getDeviceToolsForConversation:
      params.deviceDeps?.getDeviceToolsForConversation ?? getDeviceToolsForConversation,
    getAttachedDeviceDetails:
      params.deviceDeps?.getAttachedDeviceDetails ?? getAttachedDeviceDetails,
    callDeviceTool: params.deviceDeps?.callDeviceTool ?? callDeviceTool,
    getDeviceControlSettings:
      params.deviceDeps?.getDeviceControlSettings ?? getDeviceControlSettings,
    cancelDeviceCallsForConversation:
      params.deviceDeps?.cancelDeviceCallsForConversation ?? cancelDeviceCallsForConversation,
  };
  const userRole: UserRole = params.userRole ?? 'user';
  const conv = getConversationInternal(conversationId);
  const effectiveThinking =
    params.thinkingLevel ??
    conv?.thinkingLevel ??
    modelEntry.defaultThinkingLevel ??
    null;
  const baseUrl = (provider.baseUrl ?? '').replace(/\/$/, '');
  if (!baseUrl) {
    assistantMessage.error = 'Provider has no Base URL configured.';
    assistantMessage.isStreaming = false;
    saveMessage(assistantMessage);
    broadcast(conversationId, {
      type: 'turn_complete',
      conversationId,
      messageId: assistantMessage.id,
      error: assistantMessage.error,
    });
    return;
  }

  syncUserSkillsToWorkspace({ userId, userRole, conversationId });
  if (agent) {
    syncAgentFilesToWorkspace({ agentId: agent.id, userId, conversationId });
  }

  const activeMcpServerIds = resolveActiveCustomMcpServerIds({
    userId,
    userRole,
    explicitAgentServerIds: agent?.enabledTools.mcpServerIds ?? null,
    explicitConversationServerIds: conv?.mcpServerIds ?? null,
  });
  const siteSettings = getSiteSettings();
  const allowWeb = !agent || agent.enabledTools.web;
  const allowBrowser = !agent || agent.enabledTools.browser;
  const ensembleChatTools =
    siteSettings.ensembleMcpEnabled && siteSettings.chatCollaborationEnabled
      ? getEnsembleReadOnlyChatTools()
      : [];
  const ensembleWebTools =
    siteSettings.webSearchEnabled && allowWeb ? getEnsembleWebTools() : [];
  const browserTools =
    siteSettings.browserEnabled && allowBrowser ? listBrowserToolsForModel() : [];
  const mcpTools =
    activeMcpServerIds.length > 0
      ? await listCustomMcpToolsForDirectApi({
          conversationId,
          userId,
          serverIds: activeMcpServerIds,
        })
      : [];

  const compactedBefore = conv?.compactedBeforeAt ?? 0;
  const rawHistory = listUserMessages(conversationId, userId).filter(
    (m) => m.id !== assistantMessage.id && m.createdAt > compactedBefore
  );
  const preparedByIndex = rawHistory.map((m) =>
    m.role === 'user' && m.attachments && m.attachments.length > 0
      ? prepareAttachmentContextForPrompt({ userId, conversationId, attachments: m.attachments })
      : null
  );
  const attachmentIndices = preparedByIndex
    .map((p, idx) => (p && p.binaries.some((b) => Boolean(b.base64Data)) ? idx : -1))
    .filter((idx) => idx >= 0);
  const keepBinarySet = new Set(attachmentIndices.slice(-2));
  const preparedHistory: Array<{
    role: 'user' | 'assistant';
    content: string;
    binaries?: PreparedAttachmentBinary[];
  }> = rawHistory.map((m, idx) => {
    const prep = preparedByIndex[idx];
    const combined = prep
      ? [m.content, prep.textSection].filter(Boolean).join('\n\n') || 'Please examine the attached file(s).'
      : m.content;
    return {
      role: m.role,
      content: combined,
      binaries: prep && keepBinarySet.has(idx) ? prep.binaries.filter((b) => Boolean(b.base64Data)) : undefined,
    };
  });
  const history = conv?.compactionSummary?.trim()
    ? [
        {
          role: 'user' as const,
          content: `[Compacted summary of earlier conversation]\n${conv.compactionSummary.trim()}`,
          binaries: undefined,
        },
        ...preparedHistory,
      ]
    : preparedHistory;
  let account = selectActiveAccount(provider.id);

  activeApiTurns.set(conversationId, {
    userId,
    message: assistantMessage,
    saveTimer: null,
    cancelDeviceCalls: deviceDeps.cancelDeviceCallsForConversation,
  });
  userBroadcast?.(userId, { type: 'conversation_running', conversationId, running: true });

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    activeApiControllers.set(conversationId, controller);

    try {
      const apiKey = account?.apiKey ?? '';
      const isOpenCodeEndpoint = /^https:\/\/([^/]+\.)?opencode\.ai(\/|$)/i.test(baseUrl);
      const convRecord = getConversationInternal(conversationId);
      const buildRoundContext = () => {
        const deviceSettings = deviceDeps.getDeviceControlSettings();
        const attachedDevices = deviceSettings.enabled
          ? deviceDeps.getAttachedDeviceDetails(userId, conversationId)
          : [];
        const deviceAddon = buildDeviceContextAddon({
          userId,
          conversationId,
          attachedDevices,
          deviceControlEnabled: deviceSettings.enabled,
        });
        const deviceTools = deviceSettings.enabled
          ? deviceDeps.getDeviceToolsForConversation(userId, conversationId)
          : [];
        const systemPromptText = buildApiSystemPrompt(
          modelEntry.systemPrompt,
          agent,
          userId,
          userRole,
          convRecord?.projectId ?? null,
          deviceAddon
        );
        return { deviceTools, systemPromptText };
      };
      const initialContext = buildRoundContext();

      if (provider.kind === 'anthropic') {
        const budgetByLevel: Record<string, number> = {
          minimal: 1024,
          low: 2048,
          medium: 6144,
          high: 16384,
          xhigh: 24576,
          max: 32768,
        };
        const thinkingBudget = effectiveThinking ? budgetByLevel[effectiveThinking] : undefined;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        };
        if (isOpenCodeEndpoint) {
          headers['x-opencode-session'] = conversationId;
        }
        const anthropicMessages: Array<Record<string, unknown>> = history.map((m) => {
          if (m.role === 'user' && m.binaries && m.binaries.length > 0) {
            const blocks: Array<Record<string, unknown>> = [];
            for (const att of m.binaries) {
              if (!att.base64Data) continue;
              if (att.category === 'image') {
                blocks.push({
                  type: 'image',
                  source: { type: 'base64', media_type: att.mimeType || 'image/png', data: att.base64Data },
                });
              } else if (att.category === 'doc' && att.mimeType === 'application/pdf') {
                blocks.push({
                  type: 'document',
                  source: { type: 'base64', media_type: 'application/pdf', data: att.base64Data },
                });
              }
            }
            if (m.content) blocks.push({ type: 'text', text: m.content });
            return { role: m.role, content: blocks.length > 0 ? blocks : m.content };
          }
          return { role: m.role, content: m.content };
        });
        for (let round = 0; ; round++) {
          if (controller.signal.aborted) break;
          const { deviceTools, systemPromptText } =
            round === 0 ? initialContext : buildRoundContext();
          const combinedAnthropicTools = [
            ...ensembleChatTools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema,
            })),
            ...ensembleWebTools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema,
            })),
            ...browserTools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema,
            })),
            ...mcpTools.map((t) => ({
              name: t.fullName,
              description: t.description,
              input_schema: t.inputSchema,
            })),
            ...deviceTools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema,
            })),
          ];
          const anthropicTools =
            combinedAnthropicTools.length > 0 ? combinedAnthropicTools : undefined;

          const res = await fetch(`${baseUrl}/v1/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: modelEntry.rawModelId,
              max_tokens: thinkingBudget ? Math.max(4096, thinkingBudget + 4096) : 4096,
              stream: true,
              system: systemPromptText,
              temperature: thinkingBudget ? undefined : (modelEntry.temperature ?? undefined),
              thinking: thinkingBudget ? { type: 'enabled', budget_tokens: thinkingBudget } : undefined,
              tools: anthropicTools,
              messages: anthropicMessages,
            }),
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            throw new Error(`HTTP ${res.status}: ${await res.text()}`);
          }
          if (account) markAccountUsed(account);

          let roundText = '';
          const blockTools = new Map<number, { id: string; name: string; argumentsJson: string }>();
          await readSseLines(res.body, (data) => {
            if (data.type === 'message_start' && data.message?.usage) {
              const u = data.message.usage;
              const used =
                Number(u.input_tokens ?? 0) +
                Number(u.cache_read_input_tokens ?? 0) +
                Number(u.cache_creation_input_tokens ?? 0);
              if (used > 0) {
                recordRuntimeContextUsage(conversationId, {
                  usedTokens: used,
                  modelEntryId: modelEntry.id,
                  source: 'usage_update',
                });
              }
            } else if (data.type === 'message_delta' && data.usage) {
              const u = data.usage;
              const inputTotal =
                Number(u.input_tokens ?? 0) +
                Number(u.cache_read_input_tokens ?? 0) +
                Number(u.cache_creation_input_tokens ?? 0);
              const outTotal = Number(u.output_tokens ?? 0);
              if (inputTotal > 0) {
                recordRuntimeContextUsage(conversationId, {
                  usedTokens: inputTotal + outTotal,
                  modelEntryId: modelEntry.id,
                  source: 'prompt_result',
                });
              }
            }
            if (data.type === 'content_block_start' && data.content_block?.type === 'tool_use') {
              blockTools.set(Number(data.index ?? 0), {
                id: String(data.content_block.id || `tc_${Date.now()}`),
                name: String(data.content_block.name || ''),
                argumentsJson: '',
              });
            } else if (data.type === 'content_block_delta') {
              if (data.delta?.type === 'thinking_delta' && data.delta.thinking) {
                assistantMessage.thought = (assistantMessage.thought ?? '') + data.delta.thinking;
                appendBlock(assistantMessage, 'thought', data.delta.thinking);
                scheduleApiTurnSave(conversationId, false);
                broadcast(conversationId, {
                  type: 'turn_delta',
                  conversationId,
                  messageId: assistantMessage.id,
                  deltaType: 'thought',
                  delta: data.delta.thinking,
                });
              } else if (data.delta?.type === 'text_delta' && data.delta.text) {
                roundText += data.delta.text;
                assistantMessage.content += data.delta.text;
                appendBlock(assistantMessage, 'text', data.delta.text);
                scheduleApiTurnSave(conversationId, false);
                broadcast(conversationId, {
                  type: 'turn_delta',
                  conversationId,
                  messageId: assistantMessage.id,
                  deltaType: 'text',
                  delta: data.delta.text,
                });
              } else if (data.delta?.type === 'input_json_delta' && data.delta.partial_json) {
                const entry = blockTools.get(Number(data.index ?? 0));
                if (entry) entry.argumentsJson += String(data.delta.partial_json);
              }
            }
          });

          const calls = Array.from(blockTools.values());
          if (calls.length === 0) break;

          const assistantBlocks: Array<Record<string, unknown>> = [];
          if (roundText) assistantBlocks.push({ type: 'text', text: roundText });
          for (const tc of calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.argumentsJson || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            assistantBlocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: parsedArgs });
          }
          anthropicMessages.push({ role: 'assistant', content: assistantBlocks });

          const resultBlocks: Array<Record<string, unknown>> = [];
          for (const tc of calls) {
            const outcome = await executeDirectToolCall({
              tc,
              conversationId,
              userId,
              assistantMessage,
              broadcast,
              mcpTools,
              deviceTools,
              deviceDeps,
              allowWeb,
              allowBrowser,
              signal: controller.signal,
            });
            resultBlocks.push(formatAnthropicToolResultBlock(tc.id, outcome));
          }
          anthropicMessages.push({ role: 'user', content: resultBlocks });
        }
      } else {
        const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        if (isOpenCodeEndpoint) headers['x-opencode-session'] = conversationId;

        const isFilePartGateway =
          baseUrl.includes('openrouter.ai') || baseUrl.includes('api.openai.com');
        const apiMessages: Array<Record<string, unknown>> = [
          { role: 'system', content: initialContext.systemPromptText },
          ...history.map((m) => {
            if (m.role === 'user' && m.binaries && m.binaries.length > 0) {
              const parts: Array<Record<string, unknown>> = [];
              if (m.content) parts.push({ type: 'text', text: m.content });
              for (const att of m.binaries) {
                if (!att.base64Data) continue;
                if (att.category === 'image') {
                  parts.push({
                    type: 'image_url',
                    image_url: { url: `data:${att.mimeType || 'image/png'};base64,${att.base64Data}` },
                  });
                } else if (att.category === 'video' && baseUrl.includes('openrouter.ai')) {
                  parts.push({
                    type: 'video_url',
                    video_url: { url: `data:${att.mimeType || 'video/mp4'};base64,${att.base64Data}` },
                  });
                } else if (att.category === 'doc' && att.mimeType === 'application/pdf' && isFilePartGateway) {
                  parts.push({
                    type: 'file',
                    file: {
                      filename: att.name,
                      file_data: `data:application/pdf;base64,${att.base64Data}`,
                    },
                  });
                }
              }
              return { role: m.role, content: parts.length > 0 ? parts : m.content };
            }
            return { role: m.role, content: m.content };
          }),
        ];

        const reasoningEffort =
          effectiveThinking && effectiveThinking !== 'off'
            ? effectiveThinking === 'max'
              ? 'high'
              : effectiveThinking
            : undefined;

        for (let round = 0; ; round++) {
          if (controller.signal.aborted) break;
          const { deviceTools, systemPromptText } =
            round === 0 ? initialContext : buildRoundContext();
          apiMessages[0] = { role: 'system', content: systemPromptText };
          const combinedOpenAiTools = [
            ...ensembleChatTools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
            ...ensembleWebTools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
            ...browserTools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
            ...mcpTools.map((t) => ({
              type: 'function',
              function: { name: t.fullName, description: t.description, parameters: t.inputSchema },
            })),
            ...deviceTools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
          ];
          const openaiTools = combinedOpenAiTools.length > 0 ? combinedOpenAiTools : undefined;

          const res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: modelEntry.rawModelId,
              stream: true,
              stream_options: { include_usage: true },
              temperature: modelEntry.temperature ?? undefined,
              reasoning_effort: reasoningEffort,
              tools: openaiTools,
              messages: apiMessages,
            }),
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            throw new Error(`HTTP ${res.status}: ${await res.text()}`);
          }
          if (account) markAccountUsed(account);

          let roundText = '';
          const tcByIndex = new Map<number, { id: string; name: string; argumentsJson: string }>();
          await readSseLines(res.body, (data) => {
            if (data.usage && typeof data.usage.prompt_tokens === 'number' && data.usage.prompt_tokens > 0) {
              recordRuntimeContextUsage(conversationId, {
                usedTokens: Number(data.usage.prompt_tokens) + Number(data.usage.completion_tokens ?? 0),
                modelEntryId: modelEntry.id,
                source: 'usage_update',
              });
            }
            const delta = data.choices?.[0]?.delta;
            if (!delta) return;
            if (delta.reasoning_content) {
              assistantMessage.thought = (assistantMessage.thought ?? '') + delta.reasoning_content;
              appendBlock(assistantMessage, 'thought', delta.reasoning_content);
              scheduleApiTurnSave(conversationId, false);
              broadcast(conversationId, {
                type: 'turn_delta',
                conversationId,
                messageId: assistantMessage.id,
                deltaType: 'thought',
                delta: delta.reasoning_content,
              });
            }
            if (delta.content) {
              roundText += delta.content;
              assistantMessage.content += delta.content;
              appendBlock(assistantMessage, 'text', delta.content);
              scheduleApiTurnSave(conversationId, false);
              broadcast(conversationId, {
                type: 'turn_delta',
                conversationId,
                messageId: assistantMessage.id,
                deltaType: 'text',
                delta: delta.content,
              });
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = Number(tc.index ?? 0);
                const existing = tcByIndex.get(idx) ?? {
                  id: tc.id ? String(tc.id) : `tc_${Date.now()}_${idx}`,
                  name: '',
                  argumentsJson: '',
                };
                if (tc.id) existing.id = String(tc.id);
                if (tc.function?.name) existing.name += String(tc.function.name);
                if (tc.function?.arguments) existing.argumentsJson += String(tc.function.arguments);
                tcByIndex.set(idx, existing);
              }
            }
          });

          const calls = Array.from(tcByIndex.values());
          if (calls.length === 0) break;

          apiMessages.push({
            role: 'assistant',
            content: roundText || null,
            tool_calls: calls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.argumentsJson },
            })),
          });

          for (const tc of calls) {
            const outcome = await executeDirectToolCall({
              tc,
              conversationId,
              userId,
              assistantMessage,
              broadcast,
              mcpTools,
              deviceTools,
              deviceDeps,
              allowWeb,
              allowBrowser,
              signal: controller.signal,
            });
            apiMessages.push(formatOpenAiToolResultMessage(tc.id, outcome));
          }
        }
      }

      assistantMessage.stopReason = 'end_turn';
      assistantMessage.isStreaming = false;
      scheduleApiTurnSave(conversationId, true);
      const latestUsage = computeConversationContextUsage({
        conversationId,
        userId,
        userRole,
      });
      broadcast(conversationId, {
        type: 'context_usage',
        conversationId,
        usage: latestUsage,
      });
      broadcast(conversationId, {
        type: 'turn_complete',
        conversationId,
        messageId: assistantMessage.id,
        stopReason: 'end_turn',
      });
      activeApiControllers.delete(conversationId);
      return;
    } catch (err) {
      activeApiControllers.delete(conversationId);
      const isAbort =
        controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
      const errMsg = err instanceof Error ? err.message : String(err);

      if (!isAbort && account && isRateLimitError(errMsg)) {
        const nextAcc = await handleRateLimitAndRotate(
          provider,
          account,
          errMsg,
          (notice, progressPct) => {
            broadcast(conversationId, {
              type: 'session_state',
              state: {
                conversationId,
                status: 'connecting',
                containerStatus: 'none',
                progress: {
                  step: 'harness',
                  progress: progressPct,
                  label: notice,
                },
                notice,
              },
            });
          },
          modelEntry
        );
        if (nextAcc) {
          account = nextAcc;
          continue;
        }
      }

      assistantMessage.stopReason = isAbort ? 'cancelled' : undefined;
      assistantMessage.error = isAbort ? undefined : errMsg;
      assistantMessage.isStreaming = false;
      scheduleApiTurnSave(conversationId, true);
      broadcast(conversationId, {
        type: 'turn_complete',
        conversationId,
        messageId: assistantMessage.id,
        stopReason: assistantMessage.stopReason,
        error: assistantMessage.error,
      });
      return;
    }
    }
  } finally {
    closeConversationMcpTransports(conversationId);
    const entry = activeApiTurns.get(conversationId);
    if (entry?.saveTimer) {
      clearTimeout(entry.saveTimer);
    }
    activeApiTurns.delete(conversationId);
    userBroadcast?.(userId, { type: 'conversation_running', conversationId, running: false });
  }
}

async function readSseLines(
  body: ReadableStream<Uint8Array>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onEvent: (parsed: any) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        // ignore partial lines
      }
    }
  }
}
