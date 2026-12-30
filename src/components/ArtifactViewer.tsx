import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { transform as transformSucrase } from 'sucrase';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  RefreshCw,
  Table as TableIcon,
  X,
} from 'lucide-react';
import type { ArtifactItem, ArtifactType } from '../../shared/types';
import { copyToClipboard } from '../lib/clipboard';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ThemedSelect } from './ThemedSelect';
import { useImageLightbox } from './ImageLightbox';

interface ArtifactViewerProps {
  artifact: ArtifactItem;
  artifacts: ArtifactItem[];
  onSelectArtifact: (artifact: ArtifactItem) => void;
  onRefreshArtifact: (artifactId: string) => Promise<void> | void;
  onOpenInWorkspace: (filePath: string) => void;
  onClose: () => void;
  embedded?: boolean;
  disablePointerEvents?: boolean;
}

export function artifactIcon(type: ArtifactType) {
  switch (type) {
    case 'html':
      return Globe;
    case 'react':
      return Code2;
    case 'svg':
      return ImageIcon;
    case 'mermaid':
      return GitBranch;
    case 'markdown':
      return FileText;
    case 'csv':
      return TableIcon;
    default:
      return FileCode2;
  }
}

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

function buildReactSandboxHtml(sourceCode: string): { html: string; compileError: string | null } {
  try {
    const transformed = transformSucrase(sourceCode, {
      transforms: ['jsx', 'typescript', 'imports'],
      jsxRuntime: 'classic',
    }).code;

    const escaped = JSON.stringify(transformed);
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    html, body, #root { margin: 0; min-height: 100%; font-family: system-ui, -apple-system, sans-serif; }
    body { background: #ffffff; color: #111827; padding: 16px; box-sizing: border-box; }
    .err-box { padding: 14px; border-radius: 12px; border: 1px solid #fecaca; background: #fef2f2; color: #991b1b; font-family: ui-monospace, monospace; font-size: 12px; white-space: pre-wrap; }
  </style>
</head>
<body>
  <div id="root">Loading React preview...</div>
  <script type="module">
    import * as React from 'https://esm.sh/react@19';
    import { createRoot } from 'https://esm.sh/react-dom@19/client';
    window.React = React;
    const rootEl = document.getElementById('root');
    try {
      const exports = {};
      const module = { exports };
      const require = (id) => {
        if (id === 'react' || id === 'react/jsx-runtime') return React;
        if (id === 'react-dom' || id === 'react-dom/client') return { createRoot };
        throw new Error('External package "' + id + '" is unavailable in inline React sandbox. Use HTML artifact with importmap/CDN or bundle assets.');
      };
      const compiled = ${escaped};
      const fn = new Function('require', 'module', 'exports', 'React', compiled + '\\n;return module.exports.default || exports.default || (typeof App !== "undefined" ? App : null);');
      const Comp = fn(require, module, exports, React);
      if (!Comp) {
        rootEl.innerHTML = '<div class="err-box">No default React component exported (export default function App() { ... }).</div>';
      } else {
        createRoot(rootEl).render(React.createElement(Comp));
      }
    } catch (err) {
      rootEl.innerHTML = '<div class="err-box">' + String(err && err.stack ? err.stack : err) + '</div>';
    }
  </script>
</body>
</html>`;
    return { html, compileError: null };
  } catch (err) {
    return {
      html: '',
      compileError: err instanceof Error ? err.message : String(err),
    };
  }
}

function buildMermaidHtml(diagram: string): string {
  const escaped = JSON.stringify(diagram);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: #ffffff; color: #111827; font-family: system-ui, sans-serif; display: flex; justify-content: center; }
    .err { padding: 12px; border-radius: 10px; background: #fef2f2; color: #991b1b; font-family: ui-monospace, monospace; font-size: 12px; white-space: pre-wrap; }
  </style>
</head>
<body>
  <div id="graph">Rendering Mermaid diagram...</div>
  <script type="module">
    import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
    mermaid.initialize({ startOnLoad: false, theme: 'default' });
    try {
      const { svg } = await mermaid.render('mermaidSvg', ${escaped});
      document.getElementById('graph').innerHTML = svg;
    } catch (err) {
      document.getElementById('graph').innerHTML = '<div class="err">' + String(err && err.message ? err.message : err) + '</div>';
    }
  </script>
</body>
</html>`;
}

const DEFAULT_ARTIFACT_WIDTH_PCT = 48;
const MIN_ARTIFACT_WIDTH_PCT = 24;
const MAX_ARTIFACT_WIDTH_PCT = 78;
const ARTIFACT_WIDTH_STORAGE_KEY = 'ensemble_artifact_width_pct';

function clampArtifactWidth(value: number): number {
  return Math.min(MAX_ARTIFACT_WIDTH_PCT, Math.max(MIN_ARTIFACT_WIDTH_PCT, value));
}

function readStoredArtifactWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_ARTIFACT_WIDTH_PCT;
  try {
    const raw = window.localStorage.getItem(ARTIFACT_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_ARTIFACT_WIDTH_PCT;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampArtifactWidth(parsed) : DEFAULT_ARTIFACT_WIDTH_PCT;
  } catch {
    return DEFAULT_ARTIFACT_WIDTH_PCT;
  }
}

function saveArtifactWidth(value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ARTIFACT_WIDTH_STORAGE_KEY, String(Math.round(value * 10) / 10));
  } catch {
    // ignore storage failures
  }
}

export function ArtifactViewer({
  artifact,
  artifacts,
  onSelectArtifact,
  onRefreshArtifact,
  onOpenInWorkspace,
  onClose,
  embedded = false,
  disablePointerEvents = false,
}: ArtifactViewerProps) {
  const canPreview = artifact.type !== 'code';
  const { openImage } = useImageLightbox();
  const [viewMode, setViewMode] = useState<'preview' | 'code'>(canPreview ? 'preview' : 'code');
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [artifactWidthPct, setArtifactWidthPct] = useState<number>(readStoredArtifactWidth);
  const [draggingWidth, setDraggingWidth] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  const [parentWidth, setParentWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.max(360, window.innerWidth - 260) : 960
  );
  const [isAnimating, setIsAnimating] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const parentEl = asideRef.current?.parentElement;
    if (!parentEl) return;
    const measure = () => {
      const w = parentEl.clientWidth;
      if (w > 0) setParentWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(parentEl);
    return () => ro.disconnect();
  }, []);

  const targetWidthPx = Math.max(300, Math.round(parentWidth * (artifactWidthPct / 100)));

  const effectiveMode = canPreview ? viewMode : 'code';
  const Icon = artifactIcon(artifact.type);

  const reactSandbox = useMemo(() => {
    if (artifact.type !== 'react') return null;
    return buildReactSandboxHtml(artifact.content);
  }, [artifact.type, artifact.content]);

  const mermaidHtml = useMemo(() => {
    if (artifact.type !== 'mermaid') return '';
    return buildMermaidHtml(artifact.content);
  }, [artifact.type, artifact.content]);

  const csvRows = useMemo(() => {
    if (artifact.type !== 'csv') return [];
    return parseCsvRows(artifact.content);
  }, [artifact.type, artifact.content]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(artifact.content);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = () => {
    const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.filePath.split('/').pop() || `${artifact.title}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshArtifact(artifact.id);
    } finally {
      setRefreshing(false);
    }
  };

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !isDesktop) return;
      const parentEl = asideRef.current?.parentElement;
      if (!parentEl) return;
      e.preventDefault();

      setDraggingWidth(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      let latestPct = artifactWidthPct;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rect = parentEl.getBoundingClientRect();
        const widthPct = ((rect.right - moveEvent.clientX) / Math.max(1, rect.width)) * 100;
        latestPct = clampArtifactWidth(widthPct);
        setArtifactWidthPct(latestPct);
      };

      const onPointerUp = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingWidth(false);
        saveArtifactWidth(latestPct);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    },
    [artifactWidthPct, isDesktop]
  );

  const innerContent = (
    <>
      {/* Artifact Panel Header */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]">
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[14px] font-semibold leading-tight text-[var(--cgpt-text)]">
                  {artifact.title}
                </h2>
                <span className="inline-flex shrink-0 items-center rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-none text-[var(--cgpt-text-secondary)]">
                  v{artifact.version}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenInWorkspace(artifact.filePath)}
                title="Edit this file in Files & Terminal"
                className="flex max-w-full items-center gap-1 truncate rounded-md font-mono text-[11px] leading-snug text-[var(--cgpt-text-muted)] transition hover:text-[var(--cgpt-text)]"
              >
                <FolderOpen className="h-3 w-3 shrink-0" />
                <span className="truncate">{artifact.filePath}</span>
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefresh}
              title="Reload latest content from workspace file"
              aria-label="Reload artifact"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleCopy}
              title="Copy artifact content"
              aria-label="Copy artifact content"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              title="Download artifact file"
              aria-label="Download artifact file"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close Artifact"
              aria-label="Close Artifact"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          {canPreview ? (
            <div
              role="tablist"
              aria-label="Artifact view mode"
              className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5"
            >
              {(['preview', 'code'] as const).map((mode) => {
                const active = effectiveMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setViewMode(mode)}
                    className={`relative inline-flex h-full items-center justify-center rounded-md px-2.5 text-xs font-medium leading-none transition-colors ${
                      active
                        ? 'text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="artifactViewModePill"
                        transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                        className="absolute inset-0 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] shadow-sm"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center justify-center gap-1.5 leading-none">
                      {mode === 'preview' ? (
                        <>
                          <Eye className="h-3.5 w-3.5 shrink-0" />
                          <span>Preview</span>
                        </>
                      ) : (
                        <>
                          <Code2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Code</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="inline-flex h-8 items-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 font-mono text-[11px] font-medium leading-none text-[var(--cgpt-text-secondary)]">
              {artifact.language || 'code'}
            </span>
          )}

          <div className="flex items-center gap-1.5">
            {artifacts.length > 1 && (
              <div className="w-48 max-w-full">
                <ThemedSelect
                  variant="field"
                  size="sm"
                  ariaLabel="Switch Artifact"
                  value={artifact.id}
                  onChange={(id) => {
                    const found = artifacts.find((a) => a.id === id);
                    if (found) onSelectArtifact(found);
                  }}
                  options={artifacts.map((a) => ({
                    value: a.id,
                    label: `${a.title} (v${a.version})`,
                    description: a.filePath,
                  }))}
                />
              </div>
            )}
            <button
              type="button"
              onClick={() => onOpenInWorkspace(artifact.filePath)}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 text-xs font-medium leading-none text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
              <span>Open in Workspace</span>
            </button>
          </div>
        </div>
      </div>

      {/* Artifact Content Area */}
      <div
        className={`min-h-0 flex-1 overflow-auto bg-[var(--cgpt-bg)] ${
          draggingWidth || isAnimating || disablePointerEvents ? 'pointer-events-none select-none' : ''
        }`}
      >
        {effectiveMode === 'preview' && artifact.type === 'html' && (
          <iframe
            title={artifact.title}
            sandbox="allow-scripts allow-modals"
            srcDoc={artifact.content}
            className="h-full w-full border-0 bg-white"
          />
        )}

        {effectiveMode === 'preview' && artifact.type === 'react' && reactSandbox && (
          reactSandbox.compileError ? (
            <div className="p-4">
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 font-mono text-xs text-rose-400">
                JSX compile error: {reactSandbox.compileError}
              </div>
            </div>
          ) : (
            <iframe
              title={artifact.title}
              sandbox="allow-scripts"
              srcDoc={reactSandbox.html}
              className="h-full w-full border-0 bg-white"
            />
          )
        )}

        {effectiveMode === 'preview' && artifact.type === 'svg' && (() => {
          const svgSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(artifact.content)}`;
          return (
            <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(#8882_1px,transparent_1px)] [background-size:16px_16px] p-6">
              <button
                type="button"
                onClick={() => openImage({ src: svgSrc, alt: artifact.title })}
                title="Click to zoom SVG"
                className="flex max-h-full max-w-full cursor-zoom-in items-center justify-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
              >
                <img
                  src={svgSrc}
                  alt={artifact.title}
                  className="max-h-full max-w-full rounded-lg shadow-sm"
                />
              </button>
            </div>
          );
        })()}

        {effectiveMode === 'preview' && artifact.type === 'mermaid' && (
          <iframe
            title={artifact.title}
            sandbox="allow-scripts"
            srcDoc={mermaidHtml}
            className="h-full w-full border-0 bg-white"
          />
        )}

        {effectiveMode === 'preview' && artifact.type === 'markdown' && (
          <div className="mx-auto max-w-3xl p-5 sm:p-7">
            <MarkdownRenderer
              content={artifact.content}
              conversationId={artifact.conversationId}
              basePath={artifact.filePath}
              onOpenWorkspaceFile={(filePath) => onOpenInWorkspace(filePath)}
            />
          </div>
        )}

        {effectiveMode === 'preview' && artifact.type === 'csv' && (
          <div className="p-4">
            {csvRows.length === 0 ? (
              <div className="text-xs text-[var(--cgpt-text-muted)]">CSV file is empty.</div>
            ) : (
              <div className="overflow-auto rounded-xl border border-[var(--cgpt-border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="bg-[var(--cgpt-surface)]">
                      {csvRows[0].map((header, idx) => (
                        <th
                          key={idx}
                          className="border-b border-[var(--cgpt-border)] px-3 py-2 font-semibold text-[var(--cgpt-text)]"
                        >
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {csvRows.slice(1).map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-[var(--cgpt-surface)]/40">
                        {csvRows[0].map((_, cIdx) => (
                          <td
                            key={cIdx}
                            className="border-b border-[var(--cgpt-border)]/60 px-3 py-2 text-[var(--cgpt-text-secondary)]"
                          >
                            {row[cIdx] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {effectiveMode === 'code' && (
          <div className="p-4">
            <MarkdownRenderer
              content={`\`\`\`${artifact.language || 'text'}\n${artifact.content}\n\`\`\``}
            />
          </div>
        )}
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {innerContent}
      </div>
    );
  }

  return (
    <motion.aside
      ref={asideRef}
      initial={isDesktop ? { width: 0, opacity: 0 } : { opacity: 0, x: '100%' }}
      animate={isDesktop ? { width: targetWidthPx, opacity: 1 } : { opacity: 1, x: 0 }}
      exit={isDesktop ? { width: 0, opacity: 0 } : { opacity: 0, x: '100%' }}
      transition={
        draggingWidth
          ? { duration: 0 }
          : { type: 'spring', stiffness: 400, damping: 38 }
      }
      onAnimationStart={() => setIsAnimating(true)}
      onAnimationComplete={() => setIsAnimating(false)}
      style={{ willChange: isDesktop ? 'width, opacity' : 'transform, opacity' }}
      className="fixed inset-0 z-40 flex flex-row overflow-hidden border-l border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] md:static md:z-auto md:h-full md:min-w-0 md:shrink-0"
    >
      {/* Left-edge desktop resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Artifact viewer"
        title="Drag to resize Artifact viewer (double-click to reset)"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setArtifactWidthPct(DEFAULT_ARTIFACT_WIDTH_PCT);
          saveArtifactWidth(DEFAULT_ARTIFACT_WIDTH_PCT);
        }}
        className="group hidden w-2.5 shrink-0 cursor-col-resize touch-none select-none items-center justify-center bg-[var(--cgpt-bg)]/50 transition-colors hover:bg-[var(--cgpt-surface)]/70 md:flex"
      >
        <div
          className={`rounded-full transition-all duration-150 ${
            draggingWidth
              ? 'h-14 w-1.5 bg-[var(--cgpt-text)]'
              : 'h-10 w-1 bg-[var(--cgpt-border)] group-hover:h-12 group-hover:bg-[var(--cgpt-text-secondary)]'
          }`}
        />
      </div>

      <div
        style={isDesktop ? { width: Math.max(290, targetWidthPx - 10) } : undefined}
        className="flex min-w-0 flex-1 shrink-0 flex-col overflow-hidden md:flex-none"
      >
        {innerContent}
      </div>
    </motion.aside>
  );
}
