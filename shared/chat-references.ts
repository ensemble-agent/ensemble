export interface ReferencedChatMessageExcerpt {
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt?: number;
  attachmentNames?: string[];
}

export interface ReferencedChatContext {
  id: string;
  title: string;
  modelDisplayName?: string;
  totalMessages: number;
  messages?: ReferencedChatMessageExcerpt[];
  truncated?: boolean;
}

export const MAX_REFERENCED_CHATS = 5;
export const MAX_INLINE_CHARS_PER_CHAT = 6000;
export const MAX_INLINE_MESSAGES_PER_CHAT = 20;

export function sanitizeReferencedChatIds(raw: unknown, excludeId?: string): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || id.length > 128) continue;
    if (excludeId && id === excludeId) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_REFERENCED_CHATS) break;
  }
  return out;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function stripReferencedChatsBlock(promptContent: string): string {
  return promptContent
    .replace(/^<referenced_chats>[\s\S]*?<\/referenced_chats>\s*/i, '')
    .trim();
}

export function buildReferencedChatsContext(
  refs: ReferencedChatContext[],
  _opts?: { maxCharsPerChat?: number; maxMessagesPerChat?: number }
): string {
  if (refs.length === 0) return '';

  const sections: string[] = [
    '<referenced_chats>',
    'The user linked the following prior Ensemble chat(s) for reference. Their message histories are NOT embedded in this prompt. Use the internal `ensemble` MCP tools to inspect them: call `read_chat(conversationId, limit, beforePosition, maxCharsPerMessage, includeToolCalls)` to read messages and tool calls (long messages/tool calls are truncated with hints to untruncate via `messageId`/`toolCallId`/`charOffset`/`untruncate=true`), `send_chat_message(conversationId, content)` to message another chat, or `create_chat(...)` to start a new chat.',
  ];

  for (const ref of refs) {
    const safeTitle = escapeXmlAttr((ref.title || 'Untitled chat').slice(0, 160));
    const safeId = escapeXmlAttr(ref.id);
    const modelAttr = ref.modelDisplayName
      ? ` model="${escapeXmlAttr(ref.modelDisplayName.slice(0, 120))}"`
      : '';
    sections.push(
      `<chat id="${safeId}" title="${safeTitle}" totalMessages="${ref.totalMessages}"${modelAttr} />`
    );
  }

  sections.push('</referenced_chats>');
  return sections.join('\n');
}

export function prependReferencedChatsToPrompt(
  promptContent: string,
  refs: ReferencedChatContext[]
): string {
  const block = buildReferencedChatsContext(refs);
  if (!block) return promptContent;
  return promptContent ? `${block}\n\n${promptContent}` : block;
}
