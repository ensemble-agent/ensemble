import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';

export interface ThemedSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

interface ThemedSelectProps<T extends string = string> {
  value: T;
  options: Array<ThemedSelectOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  variant?: 'pill' | 'field';
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  icon?: ReactNode;
  ariaLabel?: string;
  menuWidthClass?: string;
}

export function ThemedSelect<T extends string = string>({
  value,
  options,
  onChange,
  disabled = false,
  variant = 'field',
  placement = 'bottom',
  align = 'left',
  icon,
  ariaLabel,
  menuWidthClass = 'min-w-[210px]',
}: ThemedSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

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

  const positionClass =
    placement === 'top' ? 'bottom-full mb-2 origin-bottom' : 'top-full mt-1.5 origin-top';
  const alignClass = align === 'right' ? 'right-0' : 'left-0';

  return (
    <div ref={rootRef} className={`relative ${variant === 'field' ? 'w-full' : 'inline-block'}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={
          variant === 'pill'
            ? 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-3 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-50'
            : 'flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/70 px-3 py-2.5 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface)] disabled:cursor-not-allowed disabled:opacity-60'
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {icon}
          <span className="truncate">{selected?.label}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: placement === 'top' ? 6 : -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: placement === 'top' ? 4 : -4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            className={`absolute z-50 ${positionClass} ${alignClass} ${menuWidthClass} overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/25`}
          >
            <div className="max-h-64 space-y-0.5 overflow-y-auto">
              {options.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2 text-left transition ${
                      active
                        ? 'bg-[var(--cgpt-surface-hover)]/80 text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium leading-snug">{opt.label}</div>
                      {opt.description && (
                        <div className="mt-0.5 text-[11.5px] leading-snug text-[var(--cgpt-text-muted)]">
                          {opt.description}
                        </div>
                      )}
                    </div>
                    {active && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text)]" />}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
