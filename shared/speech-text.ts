import type { ChatMessage } from './types.js';

/**
 * Strip reasoning/tool markup, fenced code blocks, URLs, images, and Markdown syntax
 * so Read Aloud speaks only natural human-facing prose.
 */
export function sanitizeSpeechText(markdown: string): string {
  if (!markdown) return '';
  return markdown
    // Reasoning / thinking blocks (closed and unclosed trailing)
    .replace(/<(think|thinking|thought|reasoning|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(think|thinking|thought|reasoning|analysis)\b[^>]*>[\s\S]*$/gi, ' ')
    // Embedded XML tool calls / invocations / collapsible details blocks
    .replace(
      /<(tool_call|tool_calls|tool_result|function_calls|function_call|invoke|antml:function_calls|antml:invoke|details)\b[^>]*>[\s\S]*?<\/\1>/gi,
      ' '
    )
    .replace(/<\/?(?:tool_call|tool_calls|tool_result|function_calls|function_call|invoke|call:[^\s>]+)[^>]*\/?>/gi, ' ')
    // Fenced code blocks (``` or ~~~), closed or unclosed trailing — omit silently
    .replace(/^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$/gm, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/(?:```|~~~)[\s\S]*$/g, ' ')
    // Markdown table separator rows and pipe delimiters
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/gm, ' ')
    .replace(/^\s*\|\s*|\s*\|\s*$/gm, ' ')
    .replace(/\|/g, ', ')
    // Markdown images & bare URLs
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/[^\s<>]+?(?=[.,;:!?]*(?:\s|$))/g, ' ')
    // HTML tags (preserve math inequalities like "x < 5")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g, ' ')
    // LaTeX delimiters
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    // Inline code backticks (keep inline identifiers readable in prose)
    .replace(/`([^`\n]+)`/g, '$1')
    // Markdown block syntax (headings, horizontal rules, blockquotes, lists, emphasis)
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/[*_~]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/**
 * Extract only speakable prose from a chat message, skipping reasoning blocks,
 * tool calls, artifacts, and code blocks.
 */
export function extractSpeakableMessageText(
  message: Pick<ChatMessage, 'content' | 'blocks'>
): string {
  const rawText =
    message.blocks && message.blocks.length > 0
      ? message.blocks
          .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text)
          .join('\n\n')
      : message.content || '';
  return sanitizeSpeechText(rawText);
}
