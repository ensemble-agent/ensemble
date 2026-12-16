import type { ChatMessage, HarnessConfig, WsServerMessage } from '../shared/types.js';
import { listMessages, saveMessage } from './db.js';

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
  harness: HarnessConfig;
  modelId: string;
  systemPrompt?: string | null;
  assistantMessage: ChatMessage;
  broadcast: BroadcastFn;
}): Promise<void> {
  const { conversationId, harness, modelId, systemPrompt, assistantMessage, broadcast } = params;
  const controller = new AbortController();
  activeApiControllers.set(conversationId, controller);

  const baseUrl = (harness.baseUrl ?? '').replace(/\/$/, '');
  if (!baseUrl) {
    assistantMessage.error = 'No Base URL configured for this endpoint.';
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

  const history = listMessages(conversationId).filter((m) => m.id !== assistantMessage.id);

  try {
    if (harness.kind === 'anthropic') {
      const res = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': harness.apiKey ?? '',
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: 4096,
          stream: true,
          system: systemPrompt || undefined,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`Anthropic API HTTP ${res.status}: ${await res.text()}`);
      }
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
      const apiMessages = [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...history.map((m) => ({ role: m.role, content: m.content })),
      ];
      const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (harness.apiKey) headers.Authorization = `Bearer ${harness.apiKey}`;

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          stream: true,
          messages: apiMessages,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`Endpoint HTTP ${res.status}: ${await res.text()}`);
      }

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
            conversationId: conversationId,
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    assistantMessage.stopReason = isAbort ? 'cancelled' : undefined;
    assistantMessage.error = isAbort ? undefined : err instanceof Error ? err.message : String(err);
    assistantMessage.isStreaming = false;
    saveMessage(assistantMessage);
    broadcast(conversationId, {
      type: 'turn_complete',
      conversationId,
      messageId: assistantMessage.id,
      stopReason: assistantMessage.stopReason,
      error: assistantMessage.error,
    });
  } finally {
    activeApiControllers.delete(conversationId);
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
        // ignore partial/non-JSON SSE lines
      }
    }
  }
}
