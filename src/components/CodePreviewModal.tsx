import { AnimatePresence, motion } from 'framer-motion';
import { Check, Copy, Download, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../lib/clipboard';

interface CodePreviewModalProps {
  open: boolean;
  code: string;
  language: 'html' | 'svg';
  onClose: () => void;
}

export function CodePreviewModal({ open, code, language, onClose }: CodePreviewModalProps) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const srcDoc = useMemo(() => {
    if (language === 'svg') {
      return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;background:#ffffff;padding:16px;box-sizing:border-box}svg{max-width:100%;max-height:100%}</style></head><body>${code}</body></html>`;
    }
    return code;
  }, [code, language]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const ext = language === 'svg' ? 'svg' : 'html';
    const mime = language === 'svg' ? 'image/svg+xml' : 'text/html';
    const blob = new Blob([code], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `preview.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[82dvh] max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm font-semibold text-[var(--cgpt-text)]">
                  Live {language.toUpperCase()} Preview
                </span>
                <span className="rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-muted)]">
                  Sandboxed
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  title="Reload preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  title="Copy source"
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  title="Download file"
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Download</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="Close"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 bg-white">
              {/* Strictly sandboxed iframe without allow-same-origin so untrusted code cannot access cookies or parent DOM */}
              <iframe
                key={reloadNonce}
                title={`Live ${language.toUpperCase()} preview`}
                sandbox="allow-scripts"
                srcDoc={srcDoc}
                className="h-full w-full border-0 bg-white"
              />
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
