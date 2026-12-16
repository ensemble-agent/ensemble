import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  ListChecks,
  Loader2,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import type { PlanEntryItem } from '../../shared/types';

interface TaskProgressCardProps {
  entries: PlanEntryItem[];
  isStreaming?: boolean;
  variant?: 'card' | 'banner';
  defaultExpanded?: boolean;
}

export function summarizeTaskProgress(entries: PlanEntryItem[]) {
  const total = entries.length;
  const completed = entries.filter((e) => e.status === 'completed').length;
  const failed = entries.filter((e) => e.status === 'failed').length;
  const cancelled = entries.filter((e) => e.status === 'cancelled').length;
  const inProgress = entries.find((e) => e.status === 'in_progress') ?? null;
  const doneCount = completed + cancelled;
  const percent = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  return { total, completed, failed, cancelled, inProgress, doneCount, percent };
}

function TaskStatusIcon({ status }: { status: PlanEntryItem['status'] }) {
  if (status === 'completed') {
    return <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />;
  }
  if (status === 'in_progress') {
    return <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cgpt-text)]" />;
  }
  if (status === 'failed') {
    return <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />;
  }
  if (status === 'cancelled') {
    return <MinusCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-muted)]" />;
  }
  return <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-muted)]" />;
}

export function TaskProgressCard({
  entries,
  isStreaming = false,
  variant = 'card',
  defaultExpanded = true,
}: TaskProgressCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  if (entries.length === 0) return null;

  const { total, completed, failed, inProgress, percent } = summarizeTaskProgress(entries);
  const allDone = completed === total && total > 0;
  const isBanner = variant === 'banner';

  return (
    <div
      className={
        isBanner
          ? 'rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/80 px-3 py-2 shadow-sm backdrop-blur'
          : 'rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-3.5'
      }
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
          <span className="text-[12.5px] font-semibold text-[var(--cgpt-text)]">Tasks</span>
          <span className="rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--cgpt-text-secondary)]">
            {completed}/{total}
          </span>
          {isBanner && inProgress && !expanded && (
            <span className="truncate text-[11.5px] text-[var(--cgpt-text-secondary)]">
              · {inProgress.activeForm || inProgress.content}
            </span>
          )}
          {!inProgress && isStreaming && !allDone && (
            <Loader2 className="h-3 w-3 animate-spin text-[var(--cgpt-text-muted)]" />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`font-mono text-[11px] font-medium ${
              failed > 0
                ? 'text-rose-400'
                : allDone
                  ? 'text-emerald-500'
                  : 'text-[var(--cgpt-text-muted)]'
            }`}
          >
            {percent}%
          </span>
          <motion.span
            animate={{ rotate: expanded ? 180 : 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="text-[var(--cgpt-text-muted)]"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </motion.span>
        </div>
      </button>

      {/* Progress Bar */}
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--cgpt-border)]/70">
        <motion.div
          initial={false}
          animate={{ width: `${percent}%` }}
          transition={{ type: 'spring', stiffness: 280, damping: 30 }}
          className={`h-full rounded-full ${
            failed > 0 ? 'bg-rose-500' : allDone ? 'bg-emerald-500' : 'bg-[var(--cgpt-text)]'
          }`}
        />
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            className="overflow-hidden"
          >
            <div className={`space-y-1.5 pt-2.5 ${isBanner ? 'max-h-40 overflow-y-auto' : ''}`}>
              {entries.map((step, i) => (
                <div key={step.id || i} className="flex items-start gap-2 text-[13px]">
                  <TaskStatusIcon status={step.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={
                          step.status === 'completed' || step.status === 'cancelled'
                            ? 'text-[var(--cgpt-text-muted)] line-through'
                            : step.status === 'failed'
                              ? 'text-rose-400'
                              : step.status === 'in_progress'
                                ? 'font-medium text-[var(--cgpt-text)]'
                                : 'text-[var(--cgpt-text)]'
                        }
                      >
                        {step.content}
                      </span>
                      {step.priority === 'high' && step.status !== 'completed' && (
                        <span className="rounded bg-[var(--cgpt-surface)] px-1 py-0.5 text-[9.5px] font-medium uppercase tracking-wide text-[var(--cgpt-text-muted)]">
                          High
                        </span>
                      )}
                    </div>
                    {step.status === 'in_progress' && step.activeForm && (
                      <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                        {step.activeForm}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
