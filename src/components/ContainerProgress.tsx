import { motion } from 'framer-motion';
import type { ContainerProgress as ContainerProgressType } from '../../shared/types';

export function ContainerProgress({
  progress,
  notice,
}: {
  progress?: ContainerProgressType | null;
  notice?: string | null;
}) {
  if ((!progress || progress.step === 'stopped') && !notice) return null;

  const pct = Math.max(0, Math.min(100, progress?.progress ?? 0));
  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (pct / 100) * circumference;

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.985 }}
      transition={{ type: 'spring', stiffness: 400, damping: 32 }}
      className="mx-auto w-full max-w-[48rem] rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/80 px-4 py-3 shadow-sm"
    >
      <div className="flex items-center gap-3.5">
        {/* Circular progress ring */}
        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center">
          <svg className="h-10 w-10 -rotate-90" viewBox="0 0 40 40">
            <circle
              cx="20"
              cy="20"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              className="text-[var(--cgpt-border)]"
            />
            <motion.circle
              cx="20"
              cy="20"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              animate={{ strokeDashoffset: dashOffset }}
              transition={{ type: 'spring', stiffness: 220, damping: 28 }}
              className="text-[var(--cgpt-text)]"
            />
          </svg>
          <span className="absolute text-[8.5px] font-semibold leading-none tracking-tight tabular-nums text-[var(--cgpt-text)]">
            {pct}%
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-[var(--cgpt-text)]">
            <span className="line-clamp-2 sm:truncate">
              {notice || progress?.label || 'Preparing workspace...'}
            </span>
          </div>
          {/* Linear progress bar */}
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--cgpt-bg)]">
            <motion.div
              className="h-full rounded-full bg-[var(--cgpt-text)]"
              initial={{ width: 0 }}
              animate={{ width: `${pct}%` }}
              transition={{ type: 'spring', stiffness: 200, damping: 28 }}
            />
          </div>
        </div>
      </div>
    </motion.div>
  );
}
