import { useEffect, useMemo, useRef, type RefObject } from 'react';
import hljs from 'highlight.js';

interface WorkspaceCodeEditorProps {
  value: string;
  filePath: string;
  highlightLine?: number;
  wordWrap?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  onChange: (nextValue: string) => void;
  onSave: () => void;
}

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonl: 'json',
  py: 'python',
  rs: 'rust',
  go: 'go',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  markdown: 'markdown',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  dockerfile: 'dockerfile',
  diff: 'diff',
  patch: 'diff',
};

function detectHighlightLang(filePath: string): string | null {
  const base = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  const ext = base.includes('.') ? base.split('.').pop() ?? '' : '';
  return LANG_BY_EXT[ext] ?? null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function WorkspaceCodeEditor({
  value,
  filePath,
  highlightLine,
  wordWrap = false,
  textareaRef: externalRef,
  onChange,
  onSave,
}: WorkspaceCodeEditorProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const taRef = externalRef ?? localRef;
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const lines = useMemo(() => value.split('\n'), [value]);
  const lang = useMemo(() => detectHighlightLang(filePath), [filePath]);

  const highlightedHtml = useMemo(() => {
    // Cap syntax highlighting on very large files to keep typing snappy
    if (value.length > 250_000) return escapeHtml(value) + (value.endsWith('\n') ? ' ' : '');
    try {
      const rendered =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(value, { language: lang, ignoreIllegals: true }).value
          : escapeHtml(value);
      // Trailing newline needs a space so scrollHeight matches textarea height
      return value.endsWith('\n') ? `${rendered} ` : rendered;
    } catch {
      return escapeHtml(value) + (value.endsWith('\n') ? ' ' : '');
    }
  }, [value, lang]);

  const syncScroll = () => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  useEffect(() => {
    if (!highlightLine || !taRef.current) return;
    const ta = taRef.current;
    const lineHeight = 20.8;
    ta.scrollTop = Math.max(0, (highlightLine - 4) * lineHeight);
    syncScroll();
  }, [highlightLine, filePath]);

  const whitespaceClass = wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre';

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden font-mono text-[13px] leading-[1.6]">
      {/* Line number gutter */}
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="shrink-0 select-none overflow-hidden border-r border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 py-4 pl-3 pr-2.5 text-right text-[12px] leading-[1.6] text-[var(--cgpt-text-muted)]"
      >
        {lines.map((_, idx) => {
          const lineNum = idx + 1;
          const isHighlighted = highlightLine === lineNum;
          return (
            <div
              key={lineNum}
              className={
                isHighlighted
                  ? 'rounded bg-amber-500/20 px-1 font-semibold text-amber-400'
                  : 'h-[20.8px]'
              }
            >
              {lineNum}
            </div>
          );
        })}
      </div>

      {/* Layered syntax-highlighted pre + transparent editable textarea */}
      <div className="relative min-w-0 flex-1 overflow-hidden">
        <pre
          ref={preRef}
          aria-hidden="true"
          className={`pointer-events-none m-0 h-full w-full overflow-hidden p-4 font-mono text-[13px] leading-[1.6] text-[var(--cgpt-text)] ${whitespaceClass}`}
        >
          <code
            className={lang ? `hljs language-${lang}` : 'hljs'}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        </pre>

        <textarea
          ref={taRef}
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onScroll={syncScroll}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              onSave();
              return;
            }
            if (e.key === 'Tab') {
              e.preventDefault();
              const ta = e.currentTarget;
              const start = ta.selectionStart;
              const end = ta.selectionEnd;
              const next = `${value.slice(0, start)}  ${value.slice(end)}`;
              onChange(next);
              requestAnimationFrame(() => {
                ta.selectionStart = start + 2;
                ta.selectionEnd = start + 2;
              });
            }
          }}
          data-no-swipe="true"
          className={`absolute inset-0 m-0 h-full w-full resize-none overflow-auto border-0 bg-transparent p-4 font-mono text-[13px] leading-[1.6] text-transparent caret-[var(--cgpt-text)] outline-none selection:bg-sky-500/30 ${whitespaceClass}`}
        />
      </div>
    </div>
  );
}
