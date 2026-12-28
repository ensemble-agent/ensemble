import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Copy, ExternalLink, Globe, Loader2, Lock, Network, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { DetectedContainerPort, PortForward } from '../../shared/types';
import { copyToClipboard } from '../lib/clipboard';
import { createPortForward, deletePortForward, scanConversationPorts, updatePortForward } from '../lib/api';

interface PortForwardPopoverProps {
  conversationId: string;
  enabled: boolean;
  forwards: PortForward[];
  onForwardsChange: (forwards: PortForward[]) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}

export function PortForwardPopover({
  conversationId,
  enabled,
  forwards,
  onForwardsChange,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: PortForwardPopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(open) : next;
      if (onOpenChange) onOpenChange(resolved);
      else setInternalOpen(resolved);
    },
    [open, onOpenChange]
  );
  const [portInput, setPortInput] = useState('4173');
  const [labelInput, setLabelInput] = useState('');
  const [publicAccess, setPublicAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [detectedPorts, setDetectedPorts] = useState<DetectedContainerPort[]>([]);
  const [scanningPorts, setScanningPorts] = useState(false);
  const [exposingPort, setExposingPort] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const runScan = useCallback(async () => {
    if (!conversationId) return;
    setScanningPorts(true);
    try {
      const list = await scanConversationPorts(conversationId);
      setDetectedPorts(list);
    } catch {
      // ignore if container is not running yet
    } finally {
      setScanningPorts(false);
    }
  }, [conversationId]);

  useEffect(() => {
    if (!open) return;
    void runScan();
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

  const handleExposeDetected = async (item: DetectedContainerPort) => {
    setExposingPort(item.port);
    setError(null);
    try {
      const created = await createPortForward(conversationId, {
        port: item.port,
        label: item.title || `${item.processName} (${item.port})`,
        publicAccess,
      });
      onForwardsChange([created, ...forwards]);
      setDetectedPorts((prev) =>
        prev.map((d) => (d.port === item.port ? { ...d, forwardId: created.id } : d))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to forward port');
    } finally {
      setExposingPort(null);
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
    <div ref={rootRef} className={hideTrigger ? 'contents sm:relative sm:z-30' : 'relative z-30'}>
      {!hideTrigger && (
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
      >
        <Network className="h-4 w-4" />
        <span className="hidden sm:inline">Ports</span>
        <AnimatePresence initial={false}>
          {activeCount > 0 && (
            <motion.span
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 450, damping: 30 }}
              className="rounded-full bg-[var(--cgpt-text)] px-1.5 py-0.2 text-[10.5px] font-semibold text-[var(--cgpt-bg)]"
            >
              {activeCount}
            </motion.span>
          )}
        </AnimatePresence>
      </button>
      )}

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="fixed inset-x-3 top-14 z-50 flex max-h-[min(640px,82dvh)] origin-top flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-4 shadow-2xl shadow-black/25 sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-1.5 sm:w-[420px] sm:origin-top-right"
          >
            <div className="mb-3 flex shrink-0 items-start justify-between gap-2">
              <div>
                <div className="text-[13.5px] font-semibold text-[var(--cgpt-text)]">
                  Container Port Forwarding
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--cgpt-text-muted)]">
                  Running servers in this container appear automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => runScan()}
                disabled={scanningPorts}
                aria-label="Scan container ports"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] disabled:opacity-50"
              >
                {scanningPorts ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
            <AnimatePresence initial={false}>
              {detectedPorts.length > 0 && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 380, damping: 34 }}
                  className="overflow-hidden"
                >
                  <div className="space-y-1.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/45 p-2.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cgpt-text-muted)]">
                  Detected Running Servers
                </div>
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {detectedPorts.map((item) => {
                    const existing = forwards.find(
                      (f) => f.id === item.forwardId || f.containerPort === item.port
                    );
                    return (
                      <div
                        key={item.port}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)]/70 bg-[var(--cgpt-surface)]/40 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium text-[var(--cgpt-text)]">
                            <span className="rounded bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10.5px]">
                              :{item.port}
                            </span>
                            <span className="truncate">
                              {item.title || item.processName}
                            </span>
                            {item.isHttp && (
                              <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-400">
                                HTTP
                              </span>
                            )}
                          </div>
                          {item.loopbackOnly && (
                            <div className="mt-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                              Listening on loopback (proxied via container tunnel)
                            </div>
                          )}
                        </div>
                        {existing ? (
                          <a
                            href={buildProxyUrl(existing)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Open
                          </a>
                        ) : (
                          <button
                            type="button"
                            disabled={exposingPort === item.port}
                            onClick={() => handleExposeDetected(item)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--cgpt-text)] px-2.5 py-1 text-[10.5px] font-semibold text-[var(--cgpt-bg)] disabled:opacity-50"
                          >
                            {exposingPort === item.port ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                            Expose
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
                </motion.div>
              )}
            </AnimatePresence>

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
              <AnimatePresence initial={false}>
                {error && (
                  <motion.p
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                    className="overflow-hidden text-[11px] text-rose-400"
                  >
                    {error}
                  </motion.p>
                )}
              </AnimatePresence>
            </div>

            <div className="min-h-[120px] max-h-72 space-y-2 overflow-y-auto">
              {forwards.length === 0 ? (
                <div className="py-6 text-center text-[11.5px] text-[var(--cgpt-text-muted)]">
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
                            {f.expiresAt
                              ? ` • exp ${new Date(f.expiresAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}`
                              : ''}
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
                              const ok = await copyToClipboard(url);
                              if (!ok) return;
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
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
