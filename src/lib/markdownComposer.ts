export interface MarkdownEditResult {
  value: string;
  cursor: number;
}

const FENCE_LINE_RE = /^\s*```/;
const EMPTY_FENCE_LINE_RE = /^([ \t]*)```$/;
const OPEN_FENCE_WITH_LANG_RE = /^([ \t]*)```[a-zA-Z0-9_+#.-]*$/;
const TASK_LIST_RE = /^([ \t]*)([-*+])\s+\[[ xX]\]\s*(.*)$/;
const ORDERED_LIST_RE = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/;
const BULLET_LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const BLOCKQUOTE_RE = /^([ \t]*(?:>[ \t]?)+)(.*)$/;

function getLineBounds(value: string, cursor: number): { start: number; end: number } {
  const safeCursor = Math.max(0, Math.min(cursor, value.length));
  const start = value.lastIndexOf('\n', safeCursor - 1) + 1;
  const nextNl = value.indexOf('\n', safeCursor);
  const end = nextNl === -1 ? value.length : nextNl;
  return { start, end };
}

function countFencesBeforeLine(value: string, lineStart: number): number {
  if (lineStart <= 0) return 0;
  const before = value.slice(0, lineStart);
  let count = 0;
  const lines = before.split('\n');
  for (const line of lines) {
    if (FENCE_LINE_RE.test(line)) count++;
  }
  return count;
}

function hasClosingFenceAhead(value: string, fromIndex: number): boolean {
  const after = value.slice(fromIndex);
  const lines = after.split('\n');
  for (const line of lines) {
    if (FENCE_LINE_RE.test(line)) return true;
  }
  return false;
}

/**
 * Returns true when the cursor sits inside an active fenced code block
 * (an odd number of ``` fence lines appear strictly before the current line,
 * or the current line itself opens a block with a closing fence after it).
 */
export function isCursorInsideCodeFence(value: string, cursor: number): boolean {
  const { start, end } = getLineBounds(value, cursor);
  const fencesBefore = countFencesBeforeLine(value, start);
  if (fencesBefore % 2 === 0) return false;
  // If the cursor is sitting on the closing ``` fence line itself, treat it as outside the block.
  const currentLine = value.slice(start, end);
  if (FENCE_LINE_RE.test(currentLine)) return false;
  return true;
}

/**
 * Automatically expands a newly typed ``` at the start of a line into a
 * balanced fenced code block with the cursor positioned between the fences.
 *
 * Only triggers for a single backtick insertion (never on paste/multi-char edits).
 */
export function applyMarkdownAutoFenceOnChange(
  prevValue: string,
  nextValue: string,
  cursor: number
): MarkdownEditResult | null {
  if (nextValue.length !== prevValue.length + 1) return null;
  if (cursor < 3 || cursor > nextValue.length) return null;
  if (nextValue[cursor - 1] !== '`') return null;

  const { start, end } = getLineBounds(nextValue, cursor);
  const beforeOnLine = nextValue.slice(start, cursor);
  const afterOnLine = nextValue.slice(cursor, end);

  if (afterOnLine.trim().length > 0) return null;

  const match = EMPTY_FENCE_LINE_RE.exec(beforeOnLine);
  if (!match) return null;

  // Don't auto-close if this ``` is actually closing an already-open code block.
  if (countFencesBeforeLine(nextValue, start) % 2 === 1) return null;

  // Avoid duplicating a closing fence if one already sits on the next non-empty line.
  const afterCurrentLineStart = end < nextValue.length ? end + 1 : nextValue.length;
  const remainingLines = nextValue.slice(afterCurrentLineStart).split('\n');
  for (const line of remainingLines) {
    if (!line.trim()) continue;
    if (FENCE_LINE_RE.test(line)) return null;
    break;
  }

  const indent = match[1] ?? '';
  const inserted = `\n${indent}\n${indent}\`\`\``;
  const updated = nextValue.slice(0, cursor) + inserted + nextValue.slice(cursor);
  return {
    value: updated,
    cursor: cursor + 1 + indent.length,
  };
}

/**
 * Handles newline markdown continuation (code block fences, ordered lists,
 * bullet lists, task checklists, and blockquotes).
 *
 * Returns null when no special markdown formatting applies so the caller can
 * fall back to default newline behavior.
 */
export function applyMarkdownEnterContinuation(
  value: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownEditResult | null {
  if (selectionStart !== selectionEnd) return null;
  const cursor = Math.max(0, Math.min(selectionStart, value.length));
  const { start, end } = getLineBounds(value, cursor);
  const line = value.slice(start, end);
  const before = value.slice(start, cursor);
  const after = value.slice(cursor, end);

  const fencesAbove = countFencesBeforeLine(value, start);
  const insideFence = fencesAbove % 2 === 1;

  // Code block opening line (e.g. ``` or ```ts) outside an existing fence.
  if (!insideFence) {
    const fenceMatch = OPEN_FENCE_WITH_LANG_RE.exec(before);
    if (fenceMatch && after.trim().length === 0) {
      const indent = fenceMatch[1] ?? '';
      const afterLineIdx = end < value.length ? end + 1 : value.length;
      if (hasClosingFenceAhead(value, afterLineIdx)) {
        const insert = `\n${indent}`;
        return {
          value: value.slice(0, cursor) + insert + value.slice(cursor),
          cursor: cursor + insert.length,
        };
      }
      const insert = `\n${indent}\n${indent}\`\`\``;
      return {
        value: value.slice(0, cursor) + insert + value.slice(cursor),
        cursor: cursor + 1 + indent.length,
      };
    }
  }

  // Inside an open code fence: keep plain indentation, never auto-list.
  if (insideFence) {
    const indentMatch = /^([ \t]*)/.exec(before);
    const indent = indentMatch ? indentMatch[1] : '';
    const insert = `\n${indent}`;
    return {
      value: value.slice(0, cursor) + insert + value.slice(cursor),
      cursor: cursor + insert.length,
    };
  }

  // Task checklist: - [ ] item / * [x] item
  const taskMatch = TASK_LIST_RE.exec(line);
  if (taskMatch) {
    const indent = taskMatch[1];
    const bullet = taskMatch[2];
    const content = taskMatch[3];
    const prefixEnd = start + line.indexOf(bullet) + 1;
    // Match the full prefix length up to the content.
    const fullPrefixMatch = /^([ \t]*[-*+]\s+\[[ xX]\]\s*)/.exec(line);
    const prefixLen = fullPrefixMatch ? fullPrefixMatch[1].length : 0;
    if (cursor >= start + prefixLen && content.trim().length === 0 && after.trim().length === 0) {
      // Pressing Enter on an empty checkbox line exits the list.
      return {
        value: value.slice(0, start) + value.slice(end),
        cursor: start,
      };
    }
    if (cursor >= prefixEnd) {
      const insert = `\n${indent}${bullet} [ ] `;
      return {
        value: value.slice(0, cursor) + insert + value.slice(cursor),
        cursor: cursor + insert.length,
      };
    }
  }

  // Ordered list: 1. item / 2) item
  const orderedMatch = ORDERED_LIST_RE.exec(line);
  if (orderedMatch) {
    const indent = orderedMatch[1];
    const num = Number.parseInt(orderedMatch[2], 10);
    const delim = orderedMatch[3];
    const spacing = orderedMatch[4];
    const content = orderedMatch[5];
    const prefixLen = indent.length + orderedMatch[2].length + delim.length + spacing.length;
    if (Number.isFinite(num)) {
      if (cursor >= start + prefixLen && content.trim().length === 0 && after.trim().length === 0) {
        // Pressing Enter on an empty numbered item exits the list.
        return {
          value: value.slice(0, start) + value.slice(end),
          cursor: start,
        };
      }
      if (cursor >= start + indent.length + orderedMatch[2].length + delim.length) {
        const insert = `\n${indent}${num + 1}${delim} `;
        return {
          value: value.slice(0, cursor) + insert + value.slice(cursor),
          cursor: cursor + insert.length,
        };
      }
    }
  }

  // Bullet list: - item / * item / + item
  const bulletMatch = BULLET_LIST_RE.exec(line);
  if (bulletMatch) {
    const indent = bulletMatch[1];
    const bullet = bulletMatch[2];
    const spacing = bulletMatch[3];
    const content = bulletMatch[4];
    const prefixLen = indent.length + bullet.length + spacing.length;
    if (cursor >= start + prefixLen && content.trim().length === 0 && after.trim().length === 0) {
      return {
        value: value.slice(0, start) + value.slice(end),
        cursor: start,
      };
    }
    if (cursor >= start + indent.length + bullet.length) {
      const insert = `\n${indent}${bullet} `;
      return {
        value: value.slice(0, cursor) + insert + value.slice(cursor),
        cursor: cursor + insert.length,
      };
    }
  }

  // Blockquote: > quote / >> nested
  const quoteMatch = BLOCKQUOTE_RE.exec(line);
  if (quoteMatch) {
    const rawPrefix = quoteMatch[1];
    const content = quoteMatch[2];
    const normalizedPrefix = rawPrefix.endsWith(' ') || rawPrefix.endsWith('\t')
      ? rawPrefix
      : `${rawPrefix} `;
    if (cursor >= start + rawPrefix.length && content.trim().length === 0 && after.trim().length === 0) {
      return {
        value: value.slice(0, start) + value.slice(end),
        cursor: start,
      };
    }
    if (cursor >= start + rawPrefix.trimEnd().length) {
      const insert = `\n${normalizedPrefix}`;
      return {
        value: value.slice(0, cursor) + insert + value.slice(cursor),
        cursor: cursor + insert.length,
      };
    }
  }

  return null;
}

export interface MarkdownSelectionResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export function wrapMarkdownSelection(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  prefix: string,
  suffix: string,
  placeholder = 'text'
): MarkdownSelectionResult {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const selected = value.slice(start, end);

  // Toggle off if selection is already wrapped with prefix/suffix
  if (
    start >= prefix.length &&
    value.slice(start - prefix.length, start) === prefix &&
    value.slice(end, end + suffix.length) === suffix
  ) {
    const next =
      value.slice(0, start - prefix.length) + selected + value.slice(end + suffix.length);
    return {
      value: next,
      selectionStart: start - prefix.length,
      selectionEnd: end - prefix.length,
    };
  }

  if (
    selected.length >= prefix.length + suffix.length &&
    selected.startsWith(prefix) &&
    selected.endsWith(suffix)
  ) {
    const inner = selected.slice(prefix.length, selected.length - suffix.length);
    const next = value.slice(0, start) + inner + value.slice(end);
    return {
      value: next,
      selectionStart: start,
      selectionEnd: start + inner.length,
    };
  }

  const inner = selected || placeholder;
  const replacement = `${prefix}${inner}${suffix}`;
  const next = value.slice(0, start) + replacement + value.slice(end);
  return {
    value: next,
    selectionStart: start + prefix.length,
    selectionEnd: start + prefix.length + inner.length,
  };
}

export function toggleMarkdownLinePrefix(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  prefix: string
): MarkdownSelectionResult {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const nextNl = value.indexOf('\n', end);
  const lineEnd = nextNl === -1 ? value.length : nextNl;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const allPrefixed = lines.every((l) => !l.trim() || l.startsWith(prefix));
  const updated = lines
    .map((l) => {
      if (!l.trim()) return l;
      return allPrefixed ? l.slice(prefix.length) : `${prefix}${l}`;
    })
    .join('\n');
  const next = value.slice(0, lineStart) + updated + value.slice(lineEnd);
  return {
    value: next,
    selectionStart: lineStart,
    selectionEnd: lineStart + updated.length,
  };
}

export function applyMarkdownFormatAction(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  action:
    | 'bold'
    | 'italic'
    | 'strike'
    | 'code'
    | 'heading'
    | 'bullet'
    | 'ordered'
    | 'quote'
    | 'codeblock'
    | 'link'
): MarkdownSelectionResult {
  switch (action) {
    case 'bold':
      return wrapMarkdownSelection(value, selectionStart, selectionEnd, '**', '**', 'bold text');
    case 'italic':
      return wrapMarkdownSelection(value, selectionStart, selectionEnd, '*', '*', 'italic text');
    case 'strike':
      return wrapMarkdownSelection(value, selectionStart, selectionEnd, '~~', '~~', 'text');
    case 'code':
      return wrapMarkdownSelection(value, selectionStart, selectionEnd, '`', '`', 'code');
    case 'heading':
      return toggleMarkdownLinePrefix(value, selectionStart, selectionEnd, '## ');
    case 'bullet':
      return toggleMarkdownLinePrefix(value, selectionStart, selectionEnd, '- ');
    case 'ordered':
      return toggleMarkdownLinePrefix(value, selectionStart, selectionEnd, '1. ');
    case 'quote':
      return toggleMarkdownLinePrefix(value, selectionStart, selectionEnd, '> ');
    case 'codeblock': {
      const start = Math.max(0, Math.min(selectionStart, value.length));
      const end = Math.max(start, Math.min(selectionEnd, value.length));
      const selected = value.slice(start, end) || 'code';
      const leadNl = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
      const trailNl = end < value.length && value[end] !== '\n' ? '\n' : '';
      const inserted = `${leadNl}\`\`\`\n${selected}\n\`\`\`${trailNl}`;
      const next = value.slice(0, start) + inserted + value.slice(end);
      const innerStart = start + leadNl.length + 4;
      return {
        value: next,
        selectionStart: innerStart,
        selectionEnd: innerStart + selected.length,
      };
    }
    case 'link': {
      const start = Math.max(0, Math.min(selectionStart, value.length));
      const end = Math.max(start, Math.min(selectionEnd, value.length));
      const selected = value.slice(start, end) || 'link text';
      const inserted = `[${selected}](https://)`;
      const urlStart = start + selected.length + 3;
      return {
        value: value.slice(0, start) + inserted + value.slice(end),
        selectionStart: urlStart,
        selectionEnd: urlStart + 8,
      };
    }
  }
}
