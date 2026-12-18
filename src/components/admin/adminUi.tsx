import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, EyeOff, ShieldCheck, Users } from 'lucide-react';
import type { ModelAccessScope } from '../../../shared/types';

export const ADMIN_CARD =
  'rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 p-4';

export const ADMIN_INPUT =
  'h-8 w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-xs text-[var(--cgpt-text)] placeholder:text-[var(--cgpt-text-muted)] outline-none transition focus:border-[var(--cgpt-text-secondary)]';

export const ADMIN_TEXTAREA =
  'w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2.5 text-xs text-[var(--cgpt-text)] placeholder:text-[var(--cgpt-text-muted)] outline-none transition focus:border-[var(--cgpt-text-secondary)]';

export const ADMIN_BTN = {
  primary:
    'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3 text-xs font-medium text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40',
  secondary:
    'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 text-xs font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40',
  danger:
    'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 text-xs font-medium text-rose-400 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40',
  icon:
    'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-40',
  iconDanger:
    'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-muted)] transition hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-40',
} as const;

export const ADMIN_WARNING =
  'rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-400';

export const ADMIN_BADGE = {
  neutral:
    'inline-flex items-center gap-1 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--cgpt-text-secondary)]',
  success:
    'inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-500',
  danger:
    'inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-400',
  info:
    'inline-flex items-center gap-1 rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-400',
  warning:
    'inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-400',
} as const;

export const MODEL_ACCESS_OPTIONS: Array<{
  value: ModelAccessScope;
  label: string;
  description: string;
  icon: ReactNode;
}> = [
  {
    value: 'all',
    label: 'Users & Admins',
    description: 'Available to all signed-in users and admins',
    icon: <Users className="h-3.5 w-3.5 text-emerald-500" />,
  },
  {
    value: 'admin_only',
    label: 'Admins Only',
    description: 'Restricted exclusively to administrator accounts',
    icon: <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'hidden',
    label: 'Hidden',
    description: 'Hidden from model selectors for everyone, including admins',
    icon: <EyeOff className="h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />,
  },
];

export function formatAuthMethodTypeLabel(type: 'agent' | 'terminal' | 'env_var'): string {
  if (type === 'env_var') return 'API Key / Environment';
  if (type === 'terminal') return 'Interactive CLI Login';
  return 'Agent / OAuth Login';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function AdminSwitch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-left transition hover:bg-[var(--cgpt-surface)]/70 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <div className="min-w-0">
        <div className="text-xs font-medium text-[var(--cgpt-text)]">{label}</div>
        {description && (
          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">{description}</div>
        )}
      </div>
      <span
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border px-0.5 transition-colors ${
          checked
            ? 'justify-end border-emerald-500/40 bg-emerald-500'
            : 'justify-start border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]'
        }`}
      >
        <motion.span
          layout
          transition={{ type: 'spring', stiffness: 520, damping: 32 }}
          className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm ${
            checked ? 'bg-white' : 'bg-[var(--cgpt-text-secondary)]'
          }`}
        />
      </span>
    </button>
  );
}

export function AdminCheckbox({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  ariaLabel?: string;
}) {
  const active = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
        active
          ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
          : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] hover:border-[var(--cgpt-text-secondary)]'
      }`}
    >
      {checked ? (
        <Check className="h-3 w-3 stroke-[2.6]" />
      ) : indeterminate ? (
        <span className="h-0.5 w-2 rounded-full bg-current" />
      ) : null}
    </button>
  );
}

/**
 * Spring-driven collapsible wrapper for add/edit drawers and conditional config panels.
 */
export function SpringCollapse({
  open,
  itemKey,
  className = '',
  children,
}: {
  open: boolean;
  itemKey?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AnimatePresence initial={false} mode="wait">
      {open && (
        <motion.div
          key={itemKey ?? 'open'}
          initial={{ height: 0, opacity: 0, y: -6, scale: 0.99 }}
          animate={{ height: 'auto', opacity: 1, y: 0, scale: 1 }}
          exit={{ height: 0, opacity: 0, y: -6, scale: 0.99 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          className={`overflow-hidden ${className}`.trim()}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
