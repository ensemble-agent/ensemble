/**
 * Math-aware markdown preprocessing shared by every markdown surface.
 *
 * `remark-math` only understands `$...$` and `$$...$$`, while models commonly
 * emit `\(...\)` and `\[...\]`. This module rewrites the latter into the former
 * (mirroring the native client's `normalizeLatexDelimiters`) and additionally:
 *
 * - leaves fenced code blocks and inline code spans untouched;
 * - keeps display math inside its list item / blockquote by re-indenting the
 *   generated `$$` block with the surrounding container prefix;
 * - promotes a `$$...$$` that sits alone on a line to a display block (as the
 *   native client does) instead of letting remark-math render it inline;
 * - escapes `$` signs that cannot delimit math (currency such as "$5 and $10")
 *   using Pandoc's rules, so they are not swallowed by `singleDollarTextMath`;
 * - copes with partially streamed content: an unclosed `\[` or `$$` at the end
 *   of the message becomes an open display block that renders once closed,
 *   without affecting anything before it.
 */

/** KaTeX options used by `rehype-katex`. Bad or partial LaTeX never throws. */
export const KATEX_OPTIONS = {
  throwOnError: false,
  strict: 'ignore',
  errorColor: 'var(--cgpt-text-secondary, currentColor)',
  trust: false,
} as const;

const FENCE_OPEN_RE = /^([ \t]*(?:>[ \t]?)*[ \t]*)(`{3,}|~{3,})(.*)$/;
const BLANK_LINE_RE = /\n[ \t>]*\n/;
const CONTAINER_PREFIX_RE = /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))?/;

export function normalizeLatexDelimiters(markdown: string): string {
  if (
    !markdown ||
    (!markdown.includes('$') && !markdown.includes('\\[') && !markdown.includes('\\('))
  ) {
    return markdown;
  }

  const lines = markdown.split('\n');
  const out: string[] = [];
  let fence: { char: string; len: number } | null = null;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (fence) {
      out.push(line);
      if (isFenceClose(line, fence)) fence = null;
      i++;
      continue;
    }

    const open = parseFenceOpen(line);
    if (open) {
      fence = open;
      out.push(line);
      i++;
      continue;
    }

    // Collect contiguous non-fence text so multi-line math can be matched safely.
    const chunkLines: string[] = [];
    while (i < lines.length && !parseFenceOpen(lines[i])) {
      chunkLines.push(lines[i]);
      i++;
    }
    out.push(transformText(chunkLines.join('\n'), i >= lines.length));
  }

  return out.join('\n');
}

function parseFenceOpen(line: string): { char: string; len: number } | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match) return null;
  const marker = match[2];
  // A backtick fence's info string may not contain backticks (``` `a` ``` is inline code).
  if (marker[0] === '`' && match[3].includes('`')) return null;
  return { char: marker[0], len: marker.length };
}

function isFenceClose(line: string, fence: { char: string; len: number }): boolean {
  const body = line.replace(/^[ \t]*(?:>[ \t]?)*[ \t]*/, '');
  let n = 0;
  while (n < body.length && body[n] === fence.char) n++;
  return n >= fence.len && body.slice(n).trim() === '';
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === '\\'; k--) backslashes++;
  return backslashes % 2 === 1;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

/** Finds an unescaped `token` after `from` without crossing a blank line (paragraph break). */
function findClose(text: string, from: number, token: string): number {
  let searchFrom = from;
  while (searchFrom < text.length) {
    const candidate = text.indexOf(token, searchFrom);
    if (candidate === -1) return -1;
    if (BLANK_LINE_RE.test(text.slice(from, candidate))) return -1;
    if (!isEscaped(text, candidate)) return candidate;
    searchFrom = candidate + token.length;
  }
  return -1;
}

/**
 * Pandoc-style inline `$` matching: the opener must be followed by a non-space,
 * and the first following `$` must be preceded by a non-space and not followed by
 * a digit. Returns the closing index, or -1 when this `$` is not math (currency).
 */
function findInlineDollarClose(text: string, open: number): number {
  const first = text[open + 1];
  if (first === undefined || first === '$' || isWhitespace(first)) return -1;
  for (let j = open + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === '`') return -1;
    if (ch === '\n' && /^[ \t>]*(?:\n|$)/.test(text.slice(j + 1))) return -1;
    if (ch === '$') {
      if (text[j + 1] === '$') return -1;
      if (isWhitespace(text[j - 1])) return -1;
      if (/[0-9]/.test(text[j + 1] ?? '')) return -1;
      return j;
    }
  }
  return -1;
}

/** Prefix (blockquote markers + list indentation) that keeps a new line inside the current container. */
function containerPrefixOf(currentLine: string): {
  prefix: string;
  /** Only blockquote markers / indentation so far: a block can start right here. */
  onlyPrefix: boolean;
  /** Nothing but container syntax (possibly a list marker) precedes this point. */
  atLineStart: boolean;
} {
  const match = CONTAINER_PREFIX_RE.exec(currentLine)!;
  const prefix = match[1] + match[2] + ' '.repeat(match[3]?.length ?? 0);
  const atLineStart = currentLine.slice(match[0].length).trim() === '';
  return { prefix, onlyPrefix: atLineStart && !match[3], atLineStart };
}

function currentLineOf(out: string): string {
  return out.slice(out.lastIndexOf('\n') + 1);
}

/** Emits a `$$` display block that stays inside the surrounding list item / blockquote. */
function emitDisplayBlock(out: string, inner: string, closed: boolean): string {
  const line = currentLineOf(out);
  const { prefix, onlyPrefix } = containerPrefixOf(line);
  let result = out;
  if (!onlyPrefix) {
    result = result.replace(/[ \t]+$/, '') + '\n' + prefix;
  }
  const body = inner
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  result += '$$';
  for (const l of body) result += `\n${prefix}${l}`;
  if (closed) result += `\n${prefix}$$`;
  return result;
}

function transformText(text: string, isLastChunk: boolean): string {
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    // Inline code spans are copied verbatim.
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < len && text[i + tickLen] === '`') tickLen++;
      const marker = '`'.repeat(tickLen);
      let closeIdx = text.indexOf(marker, i + tickLen);
      while (closeIdx !== -1 && text[closeIdx + tickLen] === '`') {
        let end = closeIdx;
        while (text[end] === '`') end++;
        closeIdx = text.indexOf(marker, end);
      }
      const end = closeIdx === -1 ? i + tickLen : closeIdx + tickLen;
      out += text.slice(i, end);
      i = end;
      continue;
    }

    if (ch === '\\') {
      const next = text[i + 1];
      if (next === '[' || next === '(') {
        const closeToken = next === '[' ? '\\]' : '\\)';
        const closeIdx = findClose(text, i + 2, closeToken);
        if (closeIdx !== -1) {
          const inner = text.slice(i + 2, closeIdx).trim();
          if (inner.length === 0) {
            out += text.slice(i, closeIdx + 2);
            i = closeIdx + 2;
            continue;
          }
          if (next === '(') {
            out += `$${inner.replace(/\s*\n\s*/g, ' ')}$`;
            i = closeIdx + 2;
            continue;
          }
          out = emitDisplayBlock(out, inner, true);
          i = closeIdx + 2;
          // Text after `\]` on the same line moves to its own line inside the same container.
          while (i < len && (text[i] === ' ' || text[i] === '\t')) i++;
          if (i < len && text[i] !== '\n') {
            out += '\n' + containerPrefixOf(currentLineOf(out)).prefix;
          }
          continue;
        }
        // Unclosed `\[` at the very end of a streaming message: render as an open block.
        if (next === '[' && isLastChunk && !BLANK_LINE_RE.test(text.slice(i))) {
          out = emitDisplayBlock(out, text.slice(i + 2), false);
          i = len;
          continue;
        }
        out += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      // Any other escape (`\$`, `\\`, `\*`, ...) is copied as a pair.
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === '$') {
      if (text[i + 1] === '$') {
        const closeIdx = findClose(text, i + 2, '$$');
        const { atLineStart } = containerPrefixOf(currentLineOf(out));
        if (closeIdx !== -1) {
          const inner = text.slice(i + 2, closeIdx);
          const restOfLine = text.slice(closeIdx + 2).split('\n', 1)[0];
          const alreadyBlock = inner.startsWith('\n') && /\n[ \t>]*$/.test(inner);
          if (atLineStart && restOfLine.trim() === '' && !alreadyBlock && inner.trim().length > 0) {
            out = emitDisplayBlock(out, inner, true);
            i = closeIdx + 2;
            continue;
          }
          out += text.slice(i, closeIdx + 2);
          i = closeIdx + 2;
          continue;
        }
        // Unclosed `$$`: at line start it opens a (streaming) display block, which
        // remark-math handles on its own; elsewhere it cannot be math, so escape it.
        if (atLineStart) {
          out += '$$';
        } else {
          out += '\\$\\$';
        }
        i += 2;
        continue;
      }

      const closeIdx = findInlineDollarClose(text, i);
      if (closeIdx !== -1) {
        out += text.slice(i, closeIdx + 1);
        i = closeIdx + 1;
        continue;
      }
      out += '\\$';
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}
