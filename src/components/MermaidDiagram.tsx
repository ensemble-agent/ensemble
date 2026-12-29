import { useEffect, useId, useState } from 'react';
import DOMPurify from 'dompurify';
import { Check, Code2, Copy, Download, Eye, Loader2 } from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';

let mermaidInitTheme: string | null = null;

function isDarkModeActive(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.classList.contains('dark');
}

export function MermaidDiagram({ code }: { code: string }) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diagram' | 'code'>('diagram');
  const [copied, setCopied] = useState(false);
  const [dark, setDark] = useState(isDarkModeActive);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setDark(isDarkModeActive()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const theme = dark ? 'dark' : 'default';

    async function render() {
      try {
        const mod = await import('mermaid');
        const mermaid = mod.default;
        if (mermaidInitTheme !== theme) {
          mermaid.initialize({
            startOnLoad: false,
            theme,
            securityLevel: 'strict',
            fontFamily: 'inherit',
          });
          mermaidInitTheme = theme;
        }
        const renderId = `mmd-${reactId}-${Date.now()}`;
        const result = await mermaid.render(renderId, code);
        if (cancelled) return;
        const cleanSvg = DOMPurify.sanitize(result.svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          ADD_TAGS: ['foreignObject'],
          FORBID_TAGS: ['script', 'iframe'],
        });
        setSvg(cleanSvg);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setSvg(null);
        setError(err instanceof Error ? err.message : 'Failed to render Mermaid diagram.');
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [code, dark, reactId]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownloadSvg = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.svg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="my-4 max-w-full overflow-hidden rounded-xl border border-black/8 bg-[var(--cgpt-code-bg)] dark:border-white/10">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--cgpt-code-header)] px-3.5 py-2 text-xs text-[var(--cgpt-text-secondary)]">
        <span className="font-mono text-[12px] lowercase">mermaid</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode((v) => (v === 'diagram' ? 'code' : 'diagram'))}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10"
            title={viewMode === 'diagram' ? 'View source code' : 'View diagram'}
          >
            {viewMode === 'diagram' ? (
              <>
                <Code2 className="h-3.5 w-3.5" />
                <span>Code</span>
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" />
                <span>Diagram</span>
              </>
            )}
          </button>
          {svg && (
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10"
              title="Download SVG"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">SVG</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>Copied!</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {viewMode === 'code' ? (
        <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-[1.6] text-[var(--cgpt-text)]">
          <code>{code}</code>
        </pre>
      ) : error ? (
        <div className="space-y-2 p-4">
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-500 dark:text-rose-400">
            Mermaid syntax error: {error}
          </div>
          <pre className="overflow-x-auto rounded-lg bg-black/5 p-3 font-mono text-[12.5px] leading-[1.55] dark:bg-black/25">
            <code>{code}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="flex justify-center overflow-x-auto p-4 [&_svg]:max-w-full"
          // Sanitized by DOMPurify with strict SVG profile and Mermaid securityLevel: 'strict'.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="flex items-center justify-center gap-2 p-6 text-xs text-[var(--cgpt-text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Rendering diagram…</span>
        </div>
      )}
    </div>
  );
}
