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
  messages: ReferencedChatMessageExcerpt[];
  truncated: boolean;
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

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, Math.max(0, maxChars))}\n… [truncated]`,
    truncated: true,
  };
}

export function buildReferencedChatsContext(
  refs: ReferencedChatContext[],
  opts?: { maxCharsPerChat?: number; maxMessagesPerChat?: number }
): string {
  if (refs.length === 0) return '';
  const maxChars = Math.max(200, opts?.maxCharsPerChat ?? MAX_INLINE_CHARS_PER_CHAT);
  const maxMessages = Math.max(1, opts?.maxMessagesPerChat ?? MAX_INLINE_MESSAGES_PER_CHAT);

  const sections: string[] = [
    '<referenced_chats>',
    'The user attached the following prior Ensemble chat(s) for reference. Use `read_chat(conversationId)` for full history, `send_chat_message(conversationId, content)` to message another chat, or `create_chat(...)` to start a new chat.',
  ];

  for (const ref of refs) {
    const safeTitle = escapeXmlAttr((ref.title || 'Untitled chat').slice(0, 160));
    const safeId = escapeXmlAttr(ref.id);
    const modelAttr = ref.modelDisplayName
      ? ` model="${escapeXmlAttr(ref.modelDisplayName.slice(0, 120))}"`
      : '';
    sections.push(`<chat id="${safeId}" title="${safeTitle}" totalMessages="${ref.totalMessages}"${modelAttr}>`);

    const recent = ref.messages.slice(-maxMessages);
    let remaining = maxChars;
    let wasTruncated = ref.truncated || ref.messages.length > recent.length;
    const lines: string[] = [];

    for (let i = recent.length - 1; i >= 0; i--) {
      if (remaining <= 0) {
        wasTruncated = true;
        break;
      }
      const msg = recent[i];
      const header = `[${msg.role.toUpperCase()}]`;
      const attSuffix =
        msg.attachmentNames && msg.attachmentNames.length > 0
          ? ` (attachments: ${msg.attachmentNames.join(', ')})`
          : '';
      const rawBody = `${header}${attSuffix}: ${(msg.content || '').trim() || '(no text)'}`;
      const { text, truncated } = truncateText(rawBody, Math.min(remaining, 2500));
      if (truncated) wasTruncated = true;
      remaining -= text.length;
      lines.unshift(text);
    }

    if (wasTruncated) {
      sections.push(`(Showing recent excerpt; call read_chat with conversationId="${safeId}" for earlier messages.)`);
    }
    sections.push(lines.join('\n\n'));
    sections.push('</chat>');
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
