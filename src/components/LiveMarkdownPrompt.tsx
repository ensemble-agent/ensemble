import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export interface LiveMarkdownBlock {
  startLine: number;
  endLine: number; // inclusive
  startOffset: number;
  endOffset: number; // exclusive
  text: string;
  isFence: boolean;
}

const FENCE_RE = /^\s*```/;
const MARKDOWN_SYNTAX_RE =
  /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|---+$|\*\*\*+$)|(\*\*|__|~~|`[^`]+`|\[[^\]]+\]\([^)]+\)|(^|[\s(])\*[^*\n]+\*($|[\s).,!?])|(^|[\s(])_[^_\n]+_($|[\s).,!?]))/;

export function splitIntoMarkdownBlocks(value: string): LiveMarkdownBlock[] {
  const lines = value.split('\n');
  const blocks: LiveMarkdownBlock[] = [];
  let offset = 0;
  let i = 0;

  while (i < lines.length) {
    const startLine = i;
    const startOffset = offset;
    if (FENCE_RE.test(lines[i])) {
      // Group fenced code block lines together
      let j = i;
      offset += lines[j].length + (j < lines.length - 1 ? 1 : 0);
      j++;
      while (j < lines.length) {
        const line = lines[j];
        offset += line.length + (j < lines.length - 1 ? 1 : 0);
        if (FENCE_RE.test(line)) {
          j++;
          break;
        }
        j++;
      }
      const endLine = j - 1;
      const text = lines.slice(startLine, endLine + 1).join('\n');
      blocks.push({
        startLine,
        endLine,
        startOffset,
        endOffset: startOffset + text.length,
        text,
        isFence: true,
      });
      i = j;
    } else {
      const line = lines[i];
      blocks.push({
        startLine: i,
        endLine: i,
        startOffset,
        endOffset: startOffset + line.length,
        text: line,
        isFence: false,
      });
      offset += line.length + (i < lines.length - 1 ? 1 : 0);
      i++;
    }
  }

  if (blocks.length === 0) {
    return [{ startLine: 0, endLine: 0, startOffset: 0, endOffset: 0, text: '', isFence: false }];
  }
  return blocks;
}

export function blockIndexForOffset(blocks: LiveMarkdownBlock[], offset: number): number {
  const clamped = Math.max(0, offset);
  for (let i = 0; i < blocks.length; i++) {
    if (clamped >= blocks[i].startOffset && clamped <= blocks[i].endOffset) {
      return i;
    }
  }
  return Math.max(0, blocks.length - 1);
}

export function hasMarkdownSyntax(text: string): boolean {
  return MARKDOWN_SYNTAX_RE.test(text);
}

interface LiveMarkdownPromptProps {
  value: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  enterKeyHint: 'send' | 'enter';
  cursorRequest?: { start: number; end: number; nonce: number } | null;
  onChange: (nextValue: string, nextCursor?: number | null) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onPointerDown: (e: React.PointerEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
    fullSelectionStart: number,
    fullSelectionEnd: number
  ) => void;
}

export function LiveMarkdownPrompt({
  value,
  textareaRef,
  placeholder,
  enterKeyHint,
  cursorRequest,
  onChange,
  onPaste,
  onPointerDown,
  onKeyDown,
}: LiveMarkdownPromptProps) {
  const [focused, setFocused] = useState(false);
  const [activeBlockIdx, setActiveBlockIdx] = useState(0);
  const [selectAllExpanded, setSelectAllExpanded] = useState(false);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const lastCursorNonceRef = useRef<number | null>(null);
  const intendedFocusRef = useRef(false);
  const ignoreBlurUntilRef = useRef(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const blocks = useMemo(() => splitIntoMarkdownBlocks(value), [value]);
  const safeActiveIdx = Math.min(Math.max(0, activeBlockIdx), blocks.length - 1);

  const guardRemountBlur = useCallback(() => {
    if (typeof performance !== 'undefined') {
      ignoreBlurUntilRef.current = performance.now() + 150;
    }
  }, []);

  const handleTextareaBlur = useCallback((e: React.FocusEvent<HTMLTextAreaElement>) => {
    if (typeof performance !== 'undefined' && performance.now() < ignoreBlurUntilRef.current) {
      return;
    }
    if (wrapperRef.current?.contains(e.relatedTarget as Node)) {
      return;
    }
    intendedFocusRef.current = false;
    setSelectAllExpanded(false);
    setFocused(false);
  }, []);

  useLayoutEffect(() => {
    if (!cursorRequest) return;
    // Apply each cursor request strictly ONCE (never re-apply stale cursorRequest on subsequent typing)
    if (lastCursorNonceRef.current === cursorRequest.nonce) return;
    lastCursorNonceRef.current = cursorRequest.nonce;
    const nextBlocks = splitIntoMarkdownBlocks(value);
    const nextIdx = blockIndexForOffset(nextBlocks, cursorRequest.start);
    const targetBlock = nextBlocks[nextIdx];
    const localStart = Math.max(0, cursorRequest.start - targetBlock.startOffset);
    const localEnd = Math.max(localStart, cursorRequest.end - targetBlock.startOffset);
    intendedFocusRef.current = true;
    guardRemountBlur();
    setFocused(true);
    setActiveBlockIdx(nextIdx);
    const willSplit =
      hasMarkdownSyntax(value) &&
      nextBlocks.length > 1 &&
      nextBlocks.some((b, idx) => idx !== nextIdx && hasMarkdownSyntax(b.text));
    pendingSelectionRef.current = willSplit
      ? { start: localStart, end: localEnd }
      : { start: cursorRequest.start, end: cursorRequest.end };
  }, [cursorRequest, value, guardRemountBlur]);

  // Determine whether we should show the Obsidian-style live preview split mode
  const useLiveBlocks = useMemo(() => {
    if (!value) return false;
    if (selectAllExpanded) return false;
    if (!hasMarkdownSyntax(value)) return false;
    if (!focused) return true; // render all markdown when blurred
    // While focused, split if there is at least one other block with markdown
    return blocks.length > 1 && blocks.some((b, idx) => idx !== safeActiveIdx && hasMarkdownSyntax(b.text));
  }, [value, selectAllExpanded, focused, blocks, safeActiveIdx]);

  const resizeActiveTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, [textareaRef]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    const pending = pendingSelectionRef.current;
    if (el && (pending || (intendedFocusRef.current && document.activeElement !== el))) {
      el.focus({ preventScroll: true });
      if (pending) {
        const clampedStart = Math.max(0, Math.min(pending.start, el.value.length));
        const clampedEnd = Math.max(clampedStart, Math.min(pending.end, el.value.length));
        el.setSelectionRange(clampedStart, clampedEnd);
        pendingSelectionRef.current = null;
      }
    }
    resizeActiveTextarea();
  }, [value, useLiveBlocks, safeActiveIdx, focused, textareaRef, resizeActiveTextarea]);

  const focusBlockAt = (blockIdx: number, localOffset?: number) => {
    const target = blocks[Math.min(Math.max(0, blockIdx), blocks.length - 1)];
    if (!target) return;
    const pos = localOffset ?? target.text.length;
    intendedFocusRef.current = true;
    guardRemountBlur();
    setActiveBlockIdx(blockIdx);
    setFocused(true);
    pendingSelectionRef.current = { start: pos, end: pos };
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const s = Math.max(0, Math.min(pos, el.value.length));
      el.setSelectionRange(s, s);
      resizeActiveTextarea();
    });
  };

  // Helper to convert active-block textarea edit back into full document string + cursor
  const updateFromActiveBlock = (blockText: string, localCursor?: number | null) => {
    const block = blocks[safeActiveIdx];
    const before = value.slice(0, block.startOffset);
    const after = value.slice(block.endOffset);
    const nextValue = `${before}${blockText}${after}`;
    const fullCursor =
      localCursor === undefined || localCursor === null
        ? undefined
        : block.startOffset + localCursor;

    const nextBlocks = splitIntoMarkdownBlocks(nextValue);
    if (fullCursor !== undefined) {
      const nextIdx = blockIndexForOffset(nextBlocks, fullCursor);
      const nextBlock = nextBlocks[nextIdx];
      const willSplit =
        hasMarkdownSyntax(nextValue) &&
        nextBlocks.length > 1 &&
        nextBlocks.some((b, idx) => idx !== nextIdx && hasMarkdownSyntax(b.text));
      if (nextIdx !== safeActiveIdx || willSplit !== useLiveBlocks) {
        guardRemountBlur();
        const targetPos = willSplit ? fullCursor - nextBlock.startOffset : fullCursor;
        pendingSelectionRef.current = {
          start: targetPos,
          end: targetPos,
        };
      }
      setActiveBlockIdx(nextIdx);
    }
    onChange(nextValue, fullCursor);
  };

  const renderPreviewBlock = (block: LiveMarkdownBlock, idx: number) => {
    if (!block.text.trim()) {
      return (
        <div
          key={`empty-${idx}`}
          role="button"
          tabIndex={-1}
          onMouseDown={(e) => {
            e.preventDefault();
            focusBlockAt(idx, 0);
          }}
          className="h-5 cursor-text px-1.5"
        />
      );
    }

    return (
      <div
        key={`prev-${idx}-${block.startLine}`}
        role="button"
        tabIndex={-1}
        onMouseDown={(e) => {
          e.preventDefault();
          focusBlockAt(idx, block.text.length);
        }}
        title="Click to edit line"
        className="cursor-text rounded-md px-1.5 py-0.5 text-[15.5px] leading-relaxed text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]/45 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--cgpt-text-muted)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--cgpt-text-secondary)] [&_code]:rounded [&_code]:bg-[var(--cgpt-surface)] [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[13.5px] [&_h1]:text-[18px] [&_h1]:font-semibold [&_h2]:text-[16.5px] [&_h2]:font-semibold [&_h3]:text-[15.5px] [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--cgpt-code-bg)] [&_pre]:p-2.5 [&_pre]:text-[13px] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:pl-5"
      >
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{block.text}</ReactMarkdown>
      </div>
    );
  };

  // Standard unified textarea when not splitting into live preview blocks
  if (!useLiveBlocks) {
    return (
      <textarea
        ref={textareaRef}
        value={value}
        rows={1}
        onFocus={() => {
          intendedFocusRef.current = true;
          setFocused(true);
          const el = textareaRef.current;
          if (el) {
            setActiveBlockIdx(blockIndexForOffset(blocks, el.selectionStart ?? value.length));
          }
        }}
        onBlur={handleTextareaBlur}
        onSelect={(e) => {
          if (!focused) return;
          const el = e.currentTarget;
          if (selectAllExpanded && !pendingSelectionRef.current && el.selectionStart === el.selectionEnd) {
            // Selection collapsed after Select All; wait to return to live preview cleanly
            return;
          }
          setActiveBlockIdx(blockIndexForOffset(blocks, el.selectionStart ?? 0));
        }}
        onPaste={onPaste}
        enterKeyHint={enterKeyHint}
        onPointerDown={(e) => {
          if (selectAllExpanded) {
            guardRemountBlur();
            setSelectAllExpanded(false);
          }
          onPointerDown(e);
        }}
        onChange={(e) => {
          const el = e.target;
          const nextValue = el.value;
          const cursor = el.selectionStart ?? nextValue.length;
          if (selectAllExpanded) {
            setSelectAllExpanded(false);
          }
          const nextBlocks = splitIntoMarkdownBlocks(nextValue);
          const nextIdx = blockIndexForOffset(nextBlocks, cursor);
          const willSplit =
            hasMarkdownSyntax(nextValue) &&
            nextBlocks.length > 1 &&
            nextBlocks.some((b, idx) => idx !== nextIdx && hasMarkdownSyntax(b.text));
          if (willSplit) {
            guardRemountBlur();
            const nextBlock = nextBlocks[nextIdx];
            pendingSelectionRef.current = {
              start: Math.max(0, cursor - nextBlock.startOffset),
              end: Math.max(0, cursor - nextBlock.startOffset),
            };
          }
          setActiveBlockIdx(nextIdx);
          onChange(nextValue, cursor);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.shiftKey) {
            intendedFocusRef.current = true;
            guardRemountBlur();
          }
          const el = e.currentTarget;
          const start = el.selectionStart ?? value.length;
          const end = el.selectionEnd ?? start;
          onKeyDown(e, start, end);
        }}
        placeholder={placeholder}
        className="max-h-[192px] w-full resize-none bg-transparent px-1.5 py-2 text-[15.5px] leading-relaxed text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
      />
    );
  }

  // Obsidian-style live preview mode: inactive blocks render Markdown, active block is raw editable textarea
  const activeBlock = blocks[safeActiveIdx];
  const showActiveTextarea = focused;

  return (
    <div
      ref={wrapperRef}
      onClick={() => {
        if (!focused) {
          focusBlockAt(blocks.length - 1, blocks[blocks.length - 1]?.text.length ?? 0);
        }
      }}
      className="max-h-[192px] w-full overflow-y-auto py-1"
    >
      {blocks.map((block, idx) => {
        if (showActiveTextarea && idx === safeActiveIdx) {
          return (
            <textarea
              key={`active-${idx}-${block.startLine}`}
              ref={textareaRef}
              value={block.text}
              rows={Math.max(1, block.text.split('\n').length)}
              onFocus={() => {
                intendedFocusRef.current = true;
                setFocused(true);
              }}
              onBlur={handleTextareaBlur}
              onPaste={(e) => {
                // File paste goes to parent handler; text paste splices cleanly inside active block
                const hasFiles = e.clipboardData?.files?.length > 0;
                if (hasFiles) {
                  onPaste(e);
                  return;
                }
                const pasted = e.clipboardData?.getData('text/plain');
                if (pasted !== undefined) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const s = el.selectionStart ?? block.text.length;
                  const end = el.selectionEnd ?? s;
                  const nextBlockText = `${block.text.slice(0, s)}${pasted}${block.text.slice(end)}`;
                  updateFromActiveBlock(nextBlockText, s + pasted.length);
                }
              }}
              enterKeyHint={enterKeyHint}
              onPointerDown={onPointerDown}
              onChange={(e) => {
                const el = e.target;
                updateFromActiveBlock(el.value, el.selectionStart ?? el.value.length);
              }}
              onKeyDown={(e) => {
                const el = e.currentTarget;
                const localStart = el.selectionStart ?? block.text.length;
                const localEnd = el.selectionEnd ?? localStart;
                const fullStart = block.startOffset + localStart;
                const fullEnd = block.startOffset + localEnd;

                // Ctrl/Cmd+A inside split block expands to unified textarea and selects the entire prompt
                if (
                  (e.ctrlKey || e.metaKey) &&
                  !e.shiftKey &&
                  !e.altKey &&
                  e.key.toLowerCase() === 'a'
                ) {
                  e.preventDefault();
                  intendedFocusRef.current = true;
                  guardRemountBlur();
                  pendingSelectionRef.current = { start: 0, end: value.length };
                  setSelectAllExpanded(true);
                  return;
                }

                // Navigate to previous/next rendered block with ArrowUp / ArrowDown
                if (
                  e.key === 'ArrowUp' &&
                  !e.shiftKey &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  idx > 0
                ) {
                  const firstNl = block.text.indexOf('\n');
                  if (firstNl === -1 || localStart <= firstNl) {
                    e.preventDefault();
                    focusBlockAt(idx - 1, blocks[idx - 1].text.length);
                    return;
                  }
                }
                if (
                  e.key === 'ArrowDown' &&
                  !e.shiftKey &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  idx < blocks.length - 1
                ) {
                  const lastNl = block.text.lastIndexOf('\n');
                  if (lastNl === -1 || localEnd > lastNl) {
                    e.preventDefault();
                    focusBlockAt(idx + 1, 0);
                    return;
                  }
                }
                if (
                  e.key === 'Backspace' &&
                  localStart === 0 &&
                  localEnd === 0 &&
                  idx > 0
                ) {
                  e.preventDefault();
                  const prevBlock = blocks[idx - 1];
                  const mergePos = prevBlock.text.length;
                  const nextValue =
                    value.slice(0, prevBlock.endOffset) + value.slice(block.startOffset);
                  const nextBlocks = splitIntoMarkdownBlocks(nextValue);
                  const nextIdx = blockIndexForOffset(nextBlocks, mergePos);
                  setActiveBlockIdx(nextIdx);
                  pendingSelectionRef.current = { start: mergePos, end: mergePos };
                  onChange(nextValue, mergePos);
                  return;
                }

                if (e.key === 'Enter' && e.shiftKey) {
                  intendedFocusRef.current = true;
                  guardRemountBlur();
                }

                onKeyDown(e, fullStart, fullEnd);
              }}
              placeholder={placeholder}
              className="block w-full resize-none bg-transparent px-1.5 py-0.5 text-[15.5px] leading-relaxed text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
            />
          );
        }
        return renderPreviewBlock(block, idx);
      })}
      {!showActiveTextarea && (
        // Hidden keep-alive ref target when blurred so external focus/shortcut calls never crash
        <textarea
          ref={textareaRef}
          value={activeBlock.text}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          onFocus={() => focusBlockAt(blocks.length - 1, blocks[blocks.length - 1]?.text.length ?? 0)}
          className="sr-only"
        />
      )}
    </div>
  );
}
