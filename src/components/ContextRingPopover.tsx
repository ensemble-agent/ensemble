import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Loader2, Minimize2 } from 'lucide-react';
import type { ContextSegmentKey, ConversationContextUsage } from '../../shared/types';

interface ContextRingPopoverProps {
  usage: ConversationContextUsage | null;
  draftText: string;
  autoCompactEnabled: boolean;
  isStreaming: boolean;
  hasConversation: boolean;
  onCompact: () => Promise<void>;
}

const SEGMENT_META: Record<
  ContextSegmentKey,
  { colorClass: string; dotClass: string }
> = {
  system: { colorClass: 'bg-sky-500', dotClass: 'bg-sky-500' },
  tools: { colorClass: 'bg-violet-500', dotClass: 'bg-violet-500' },
  compacted: { colorClass: 'bg-emerald-500', dotClass: 'bg-emerald-500' },
  messages: { colorClass: 'bg-blue-500', dotClass: 'bg-blue-500' },
  tool_outputs: { colorClass: 'bg-amber-500', dotClass: 'bg-amber-500' },
  harness: { colorClass: 'bg-zinc-400', dotClass: 'bg-zinc-400' },
};

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function ContextRingPopover({
  usage,
  draftText,
  autoCompactEnabled,
  isStreaming,
  hasConversation,
  onCompact,
}: ContextRingPopoverProps) {
  const [open, setOpen] = useState(false);
  const [compactingLocal, setCompactingLocal] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const effective = useMemo(() => {
    if (!usage) return null;
    const draftTokens = draftText ? Math.ceil(draftText.length / 4) : 0;
    if (draftTokens === 0) return usage;

    const totalUsed = usage.usedTokens + draftTokens;
    const win = Math.max(1, usage.contextWindowTokens);
    const segments = [...usage.segments];
    const msgIdx = segments.findIndex((s) => s.key === 'messages');
    if (msgIdx >= 0) {
      const nextTokens = segments[msgIdx].tokens + draftTokens;
      segments[msgIdx] = {
        ...segments[msgIdx],
        tokens: nextTokens,
        percent: Math.round((nextTokens / win) * 1000) / 10,
      };
    } else {
      segments.push({
        key: 'messages',
        label: 'Messages & Draft',
        tokens: draftTokens,
        percent: Math.round((draftTokens / win) * 1000) / 10,
      });
    }
    return {
      ...usage,
      usedTokens: totalUsed,
      usedPercent: Math.round((totalUsed / win) * 1000) / 10,
      segments,
    };
  }, [usage, draftText]);

  if (!effective) return null;

  const isBusy = Boolean(effective.isCompacting || compactingLocal);
  const pct = Math.max(0, Math.min(100, effective.usedPercent));
  const threshold = effective.thresholdPercent;

  const radius = 11;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - pct / 100);

  const ringColor =
    pct >= threshold
      ? 'text-rose-500'
      : pct >= Math.max(50, threshold - 20)
        ? 'text-amber-500'
        : 'text-[var(--cgpt-text)]';

  const handleCompactClick = async () => {
    if (isBusy || isStreaming || !hasConversation || !effective.canCompact) return;
    setCompactingLocal(true);
    setCompactError(null);
    try {
      await onCompact();
    } catch (err) {
      setCompactError(err instanceof Error ? err.message : 'Compaction failed');
    } finally {
      setCompactingLocal(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Context usage ${Math.round(pct)}%`}
        aria-expanded={open}
        title={`Context: ${formatTokens(effective.usedTokens)} / ${formatTokens(effective.contextWindowTokens)} (${effective.usedPercent}%)`}
        className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
          open
            ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-surface-hover)]'
            : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 hover:bg-[var(--cgpt-surface-hover)]'
        }`}
      >
        {isBusy ? (
          <Loader2 className="h-4 w-4 animate-spin text-[var(--cgpt-text)]" />
        ) : (
          <svg
            viewBox="0 0 28 28"
            className={`h-6 w-6 -rotate-90 ${ringColor}`}
            aria-hidden="true"
          >
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.18}
              strokeWidth="2.6"
            />
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              className="transition-all duration-300 ease-out"
            />
          </svg>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 450, damping: 34 }}
            className="absolute bottom-full right-0 z-40 mb-2 w-[310px] max-w-[calc(100vw-24px)] origin-bottom-right rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-3.5 shadow-2xl shadow-black/25"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--cgpt-text)]">
                  Context Window
                </div>
                <div className="text-[11px] tabular-nums text-[var(--cgpt-text-muted)]">
                  {formatTokens(effective.usedTokens)} / {formatTokens(effective.contextWindowTokens)} tokens ({effective.usedPercent}%)
                </div>
              </div>
              <span className="rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-secondary)]">
                {effective.source === 'harness' ? 'Harness' : 'Estimated'}
              </span>
            </div>

            {/* Stacked space summary bar */}
            <div className="relative mt-3">
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--cgpt-bg)] ring-1 ring-inset ring-[var(--cgpt-border)]">
                {effective.segments.map((seg) => {
                  const meta = SEGMENT_META[seg.key];
                  const widthPct = Math.max(0.8, Math.min(100, seg.percent));
                  return (
                    <div
                      key={seg.key}
                      style={{ width: `${widthPct}%` }}
                      title={`${seg.label}: ${formatTokens(seg.tokens)} (${seg.percent}%)`}
                      className={`h-full ${meta.colorClass} transition-all duration-300`}
                    />
                  );
                })}
              </div>
              {autoCompactEnabled && (
                <div
                  style={{ left: `${Math.min(99, Math.max(1, threshold))}%` }}
                  title={`Auto-compact threshold (${threshold}%)`}
                  className="pointer-events-none absolute -top-0.5 bottom-0 w-0.5 bg-[var(--cgpt-text)]/65"
                />
              )}
            </div>

            {/* Segment breakdown legend */}
            <div className="mt-2.5 space-y-1.5">
              {effective.segments.length === 0 ? (
                <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                  No context used yet.
                </div>
              ) : (
                effective.segments.map((seg) => {
                  const meta = SEGMENT_META[seg.key];
                  return (
                    <div
                      key={seg.key}
                      className="flex items-center justify-between gap-2 text-[11.5px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dotClass}`} />
                        <span className="truncate text-[var(--cgpt-text-secondary)]">
                          {seg.label}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--cgpt-text)]">
                        {formatTokens(seg.tokens)}{' '}
                        <span className="text-[var(--cgpt-text-muted)]">({seg.percent}%)</span>
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-[var(--cgpt-border)] pt-2 text-[10.5px] text-[var(--cgpt-text-muted)]">
              <span>
                {autoCompactEnabled
                  ? `Auto-compact at ${threshold}%`
                  : 'Auto-compact disabled'}
              </span>
              {effective.compactedCount > 0 && (
                <span>Compacted {effective.compactedCount}×</span>
              )}
            </div>

            {compactError && (
              <div className="mt-2 rounded-lg bg-rose-500/10 px-2 py-1 text-[11px] text-rose-400">
                {compactError}
              </div>
            )}

            <button
              type="button"
              disabled={isBusy || isStreaming || !hasConversation || !effective.canCompact}
              onClick={() => void handleCompactClick()}
              className="mt-2.5 flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--cgpt-text)] px-3 text-xs font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isBusy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Compacting...</span>
                </>
              ) : (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span>Compact Context</span>
                </>
              )}
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
