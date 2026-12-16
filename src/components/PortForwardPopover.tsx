import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Copy, ExternalLink, Globe, Lock, Network, Plus, Trash2 } from 'lucide-react';
import type { PortForward } from '../../shared/types';
import { createPortForward, deletePortForward, updatePortForward } from '../lib/api';

interface PortForwardPopoverProps {
  conversationId: string;
  enabled: boolean;
  forwards: PortForward[];
  onForwardsChange: (forwards: PortForward[]) => void;
}

export function PortForwardPopover({
  conversationId,
  enabled,
  forwards,
  onForwardsChange,
}: PortForwardPopoverProps) {
  const [open, setOpen] = useState(false);
  const [portInput, setPortInput] = useState('4173');
  const [labelInput, setLabelInput] = useState('');
  const [publicAccess, setPublicAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!enabled) return null;

  const activeCount = forwards.filter((f) => f.status === 'active').length;

  const buildProxyUrl = (f: PortForward) => {
    const base = `${window.location.origin}/p/${f.id}/`;
    return f.publicAccess ? base : `${base}?token=${f.shareToken}`;
  };

  const handleAdd = async () => {
    const port = Number(portInput);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError('Enter a valid port (1–65535)');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createPortForward(conversationId, {
        port,
        label: labelInput.trim() || `Port ${port}`,
        publicAccess,
      });
      onForwardsChange([created, ...forwards]);
      setLabelInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to forward port');
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePublic = async (f: PortForward) => {
    const updated = await updatePortForward(f.id, { publicAccess: !f.publicAccess });
    onForwardsChange(forwards.map((item) => (item.id === f.id ? updated : item)));
  };

  const handleRemove = async (id: string) => {
    await deletePortForward(id);
    onForwardsChange(forwards.filter((item) => item.id !== id));
  };

  return (
    <div ref={rootRef} className="relative z-30">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
      >
        <Network className="h-4 w-4" />
        <span className="hidden sm:inline">Ports</span>
        {activeCount > 0 && (
          <span className="rounded-full bg-[var(--cgpt-text)] px-1.5 py-0.2 text-[10.5px] font-semibold text-[var(--cgpt-bg)]">
            {activeCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="fixed inset-x-3 top-14 z-50 origin-top overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-4 shadow-2xl shadow-black/25 sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-1.5 sm:w-[360px] sm:origin-top-right"
          >
            <div className="mb-3">
              <div className="text-[13.5px] font-semibold text-[var(--cgpt-text)]">
                Container Port Forwarding
              </div>
              <p className="mt-0.5 text-[11.5px] text-[var(--cgpt-text-muted)]">
                Expose a web app or API running inside this chat&apos;s container through the website domain.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-3">
              <div className="flex gap-2">
                <input
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value)}
                  placeholder="Port (e.g. 4173)"
                  className="w-24 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 font-mono text-xs outline-none"
                />
                <input
                  value={labelInput}
                  onChange={(e) => setLabelInput(e.target.value)}
                  placeholder="Label (optional)"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 text-xs outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPublicAccess((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
                >
                  {publicAccess ? <Globe className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                  <span>{publicAccess ? 'Public Link' : 'Private (Owner)'}</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAdd}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--cgpt-text)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Expose Port</span>
                </button>
              </div>
              {error && <p className="text-[11px] text-rose-400">{error}</p>}
            </div>

            <div className="mt-3 max-h-52 space-y-2 overflow-y-auto">
              {forwards.length === 0 ? (
                <div className="py-4 text-center text-[11.5px] text-[var(--cgpt-text-muted)]">
                  No forwarded ports yet.
                </div>
              ) : (
                forwards.map((f) => {
                  const url = buildProxyUrl(f);
                  return (
                    <div
                      key={f.id}
                      className="rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium text-[var(--cgpt-text)]">
                            <span className="truncate">{f.label}</span>
                            <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                              :{f.containerPort}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                            /p/{f.id}/
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleTogglePublic(f)}
                            aria-label="Toggle public access"
                            className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
                          >
                            {f.publicAccess ? (
                              <Globe className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Lock className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(url);
                              setCopiedId(f.id);
                              setTimeout(() => setCopiedId(null), 1500);
                            }}
                            aria-label="Copy proxy URL"
                            className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
                          >
                            {copiedId === f.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Open proxied port"
                            className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handleRemove(f.id)}
                            aria-label="Delete port forward"
                            className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] hover:bg-rose-500/10 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
