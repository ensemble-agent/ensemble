import type { ChatMessage, MessageBlock, ModelEntry, ProviderConfig, ThinkingLevel, WsServerMessage } from '../shared/types.js';
import { getConversationInternal, listUserMessages, saveMessage } from './db.js';
import {
  handleRateLimitAndRotate,
  isRateLimitError,
  markAccountUsed,
  selectActiveAccount,
} from './account-rotator.js';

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

const WORKSPACE_VISIBILITY_GUIDANCE =
  'Note: The only files the user can access, open, or see embedded in chat are inside the workspace directory (/workspace). If you create or save any file or image outside /workspace (such as /tmp), move or copy it into /workspace before referencing or embedding it.';

function buildApiSystemPrompt(modelSystemPrompt?: string | null): string {
  const custom = modelSystemPrompt?.trim();
  return custom ? `${WORKSPACE_VISIBILITY_GUIDANCE}\n\n${custom}` : WORKSPACE_VISIBILITY_GUIDANCE;
}

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;
type UserBroadcastFn = (userId: string, msg: WsServerMessage) => void;

const activeApiControllers = new Map<string, AbortController>();
const activeApiTurns = new Map<string, { userId: string; message: ChatMessage; saveTimer: NodeJS.Timeout | null }>();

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
  provider: ProviderConfig;
  modelEntry: ModelEntry;
  thinkingLevel?: ThinkingLevel | null;
  assistantMessage: ChatMessage;
  broadcast: BroadcastFn;
  userBroadcast?: UserBroadcastFn;
}): Promise<void> {
  const { conversationId, userId, provider, modelEntry, assistantMessage, broadcast, userBroadcast } = params;
  const effectiveThinking =
    params.thinkingLevel ??
    getConversationInternal(conversationId)?.thinkingLevel ??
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

  const history = listUserMessages(conversationId, userId).filter((m) => m.id !== assistantMessage.id);
  let account = selectActiveAccount(provider.id);

  activeApiTurns.set(conversationId, { userId, message: assistantMessage, saveTimer: null });
  userBroadcast?.(userId, { type: 'conversation_running', conversationId, running: true });

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    activeApiControllers.set(conversationId, controller);

    try {
      const apiKey = account?.apiKey ?? '';
      const isOpenCodeEndpoint = /^https:\/\/([^/]+\.)?opencode\.ai(\/|$)/i.test(baseUrl);

      if (provider.kind === 'anthropic') {
        const budgetByLevel: Record<string, number> = {
          minimal: 1024,
          low: 2048,
          medium: 6144,
          high: 16384,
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
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: modelEntry.rawModelId,
            max_tokens: thinkingBudget ? Math.max(4096, thinkingBudget + 4096) : 4096,
            stream: true,
            system: buildApiSystemPrompt(modelEntry.systemPrompt),
            temperature: thinkingBudget ? undefined : (modelEntry.temperature ?? undefined),
            thinking: thinkingBudget ? { type: 'enabled', budget_tokens: thinkingBudget } : undefined,
            messages: history.map((m) => ({ role: m.role, content: m.content })),
          }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        }
        if (account) markAccountUsed(account);

        await readSseLines(res.body, (data) => {
          if (data.type === 'content_block_delta' && data.delta?.type === 'thinking_delta' && data.delta.thinking) {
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
          }
          if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta' && data.delta.text) {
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
          }
        });
      } else {
        const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        if (isOpenCodeEndpoint) headers['x-opencode-session'] = conversationId;

        const apiMessages = [
          { role: 'system', content: buildApiSystemPrompt(modelEntry.systemPrompt) },
          ...history.map((m) => ({ role: m.role, content: m.content })),
        ];

        const reasoningEffort =
          effectiveThinking && effectiveThinking !== 'off'
            ? effectiveThinking === 'max'
              ? 'high'
              : effectiveThinking
            : undefined;

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: modelEntry.rawModelId,
            stream: true,
            temperature: modelEntry.temperature ?? undefined,
            reasoning_effort: reasoningEffort,
            messages: apiMessages,
          }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        }
        if (account) markAccountUsed(account);

        await readSseLines(res.body, (data) => {
          const delta = data.choices?.[0]?.delta;
          if (delta?.reasoning_content) {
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
          if (delta?.content) {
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
        });
      }

      assistantMessage.stopReason = 'end_turn';
      assistantMessage.isStreaming = false;
      scheduleApiTurnSave(conversationId, true);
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
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const errMsg = err instanceof Error ? err.message : String(err);

      if (!isAbort && account && isRateLimitError(errMsg)) {
        const nextAcc = await handleRateLimitAndRotate(provider, account, errMsg, (notice) => {
          broadcast(conversationId, {
            type: 'session_state',
            state: {
              conversationId,
              status: 'connecting',
              containerStatus: 'none',
              notice,
            },
          });
        });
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
