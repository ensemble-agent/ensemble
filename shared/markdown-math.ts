/**
 * Normalizes LaTeX delimiters (`\[...\]` and `\(...\)`) into `$$...$$` and `$...$`
 * for `remark-math` while leaving fenced code blocks and inline code spans untouched.
 */
export function normalizeLatexDelimiters(markdown: string): string {
  if (!markdown || (!markdown.includes('\\[') && !markdown.includes('\\('))) {
    return markdown;
  }

  const lines = markdown.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);

    if (!inFence && fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      out.push(line);
      i++;
      continue;
    }

    if (inFence) {
      out.push(line);
      const closeMatch = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`).exec(line);
      if (closeMatch) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      i++;
      continue;
    }

    // Collect contiguous non-fence text so multi-line \[ ... \] blocks can be matched safely
    const chunkLines: string[] = [];
    while (i < lines.length) {
      if (/^ {0,3}(`{3,}|~{3,})/.test(lines[i])) break;
      chunkLines.push(lines[i]);
      i++;
    }
    out.push(transformOutsideInlineCode(chunkLines.join('\n')));
  }

  return out.join('\n');
}

function transformOutsideInlineCode(text: string): string {
  let result = '';
  let pos = 0;
  const len = text.length;

  while (pos < len) {
    if (text[pos] === '`') {
      let tickLen = 1;
      while (pos + tickLen < len && text[pos + tickLen] === '`') {
        tickLen++;
      }
      const closeMarker = '`'.repeat(tickLen);
      const closeIdx = text.indexOf(closeMarker, pos + tickLen);
      if (closeIdx !== -1) {
        result += text.slice(pos, closeIdx + tickLen);
        pos = closeIdx + tickLen;
        continue;
      }
      result += text.slice(pos, pos + tickLen);
      pos += tickLen;
      continue;
    }

    // Scan until next backtick
    const nextTick = text.indexOf('`', pos);
    const segment = nextTick === -1 ? text.slice(pos) : text.slice(pos, nextTick);
    result += replaceMathDelimiters(segment);
    pos = nextTick === -1 ? len : nextTick;
  }

  return result;
}

function isEscaped(str: string, index: number): boolean {
  let backslashes = 0;
  let k = index - 1;
  while (k >= 0 && str[k] === '\\') {
    backslashes++;
    k--;
  }
  return backslashes % 2 === 1;
}

function replaceMathDelimiters(segment: string): string {
  let out = '';
  let i = 0;
  const len = segment.length;

  while (i < len) {
    if (segment[i] === '\\' && !isEscaped(segment, i)) {
      const next = segment[i + 1];
      if (next === '[' || next === '(') {
        const closeToken = next === '[' ? '\\]' : '\\)';
        let searchFrom = i + 2;
        let closeIdx = -1;
        while (searchFrom < len) {
          const candidate = segment.indexOf(closeToken, searchFrom);
          if (candidate === -1) break;
          if (!isEscaped(segment, candidate)) {
            closeIdx = candidate;
            break;
          }
          searchFrom = candidate + 2;
        }
        if (closeIdx !== -1) {
          const inner = segment.slice(i + 2, closeIdx).trim();
          if (next === '[') {
            const prefix = out.length > 0 && !out.endsWith('\n') ? '\n' : '';
            const after = segment.slice(closeIdx + 2);
            const suffix = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
            out += `${prefix}$$\n${inner}\n$$${suffix}`;
          } else {
            out += `$${inner}$`;
          }
          i = closeIdx + 2;
          continue;
        }
      }
    }
    out += segment[i];
    i++;
  }

  return out;
}
