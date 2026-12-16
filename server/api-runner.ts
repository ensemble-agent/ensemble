import type { ChatMessage, ModelEntry, ProviderConfig, WsServerMessage } from '../shared/types.js';
import { listUserMessages, saveMessage } from './db.js';
import {
  handleRateLimitAndRotate,
  isRateLimitError,
  markAccountUsed,
  selectActiveAccount,
} from './account-rotator.js';

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;

const activeApiControllers = new Map<string, AbortController>();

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
  assistantMessage: ChatMessage;
  broadcast: BroadcastFn;
}): Promise<void> {
  const { conversationId, userId, provider, modelEntry, assistantMessage, broadcast } = params;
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

  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    activeApiControllers.set(conversationId, controller);

    try {
      const apiKey = account?.apiKey ?? '';

      if (provider.kind === 'anthropic') {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: modelEntry.rawModelId,
            max_tokens: 4096,
            stream: true,
            system: modelEntry.systemPrompt || undefined,
            temperature: modelEntry.temperature ?? undefined,
            messages: history.map((m) => ({ role: m.role, content: m.content })),
          }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        }
        if (account) markAccountUsed(account);

        await readSseLines(res.body, (data) => {
          if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta' && data.delta.text) {
            assistantMessage.content += data.delta.text;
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

        const apiMessages = [
          ...(modelEntry.systemPrompt ? [{ role: 'system', content: modelEntry.systemPrompt }] : []),
          ...history.map((m) => ({ role: m.role, content: m.content })),
        ];

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: modelEntry.rawModelId,
            stream: true,
            temperature: modelEntry.temperature ?? undefined,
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
      saveMessage(assistantMessage);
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
      saveMessage(assistantMessage);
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
