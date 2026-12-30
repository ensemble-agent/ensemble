import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';

export interface ThemedSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  icon?: ReactNode;
  group?: string;
}

interface ThemedSelectProps<T extends string = string> {
  value: T;
  options: Array<ThemedSelectOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  variant?: 'pill' | 'field';
  size?: 'sm' | 'md';
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  icon?: ReactNode;
  ariaLabel?: string;
  menuWidthClass?: string;
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  maxHeight: number;
  actualPlacement: 'top' | 'bottom';
}

export function ThemedSelect<T extends string = string>({
  value,
  options,
  onChange,
  disabled = false,
  variant = 'field',
  size = 'md',
  placement = 'bottom',
  align = 'left',
  icon,
  ariaLabel,
  menuWidthClass = 'min-w-[210px]',
}: ThemedSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  const updateCoords = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length * 52 + 16, 264);
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;

    let actualPlacement: 'top' | 'bottom' = placement;
    if (placement === 'bottom' && spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      actualPlacement = 'top';
    } else if (placement === 'top' && spaceAbove < estimatedHeight && spaceBelow > spaceAbove) {
      actualPlacement = 'bottom';
    }

    const availableVertical = actualPlacement === 'top' ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, availableVertical));
    const minWidth = variant === 'field' ? Math.max(rect.width, 210) : Math.max(rect.width, 190);
    const maxAllowedRight = window.innerWidth - 8;

    const next: MenuCoords = {
      actualPlacement,
      minWidth,
      maxHeight,
    };

    if (actualPlacement === 'top') {
      next.bottom = Math.max(8, window.innerHeight - rect.top + 6);
    } else {
      next.top = Math.min(window.innerHeight - 130, rect.bottom + 6);
    }

    if (align === 'right') {
      next.right = Math.max(8, window.innerWidth - rect.right);
    } else {
      next.left = Math.max(8, Math.min(rect.left, maxAllowedRight - minWidth));
    }

    setCoords(next);
  }, [align, options.length, placement, variant]);

  useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
  }, [open, updateCoords]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onReposition = () => updateCoords();
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, updateCoords]);

  const portalMenu =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && coords && (
              <motion.div
                ref={menuRef}
                initial={{
                  opacity: 0,
                  y: coords.actualPlacement === 'top' ? 6 : -6,
                  scale: 0.97,
                }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{
                  opacity: 0,
                  y: coords.actualPlacement === 'top' ? 4 : -4,
                  scale: 0.97,
                }}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                style={{
                  position: 'fixed',
                  top: coords.top,
                  bottom: coords.bottom,
                  left: coords.left,
                  right: coords.right,
                  minWidth: coords.minWidth,
                  maxWidth: 'calc(100vw - 16px)',
                  transformOrigin: coords.actualPlacement === 'top' ? 'bottom' : 'top',
                }}
                className={`z-[90] ${menuWidthClass} overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/30`}
              >
                <div style={{ maxHeight: coords.maxHeight }} className="space-y-0.5 overflow-y-auto">
                  {options.map((opt, idx) => {
                    const active = opt.value === value;
                    const prevGroup = idx > 0 ? options[idx - 1]?.group : undefined;
                    const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
                    return (
                      <div key={opt.value}>
                        {showGroupHeader && (
                          <>
                            {idx > 0 && (
                              <div className="mx-2 my-1 border-t border-[var(--cgpt-border)]" />
                            )}
                            <div className="px-3 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--cgpt-text-muted)]">
                              {opt.group}
                            </div>
                          </>
                        )}
                        <button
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
                          <div className="flex min-w-0 items-start gap-2">
                            {opt.icon && <span className="mt-0.5 shrink-0">{opt.icon}</span>}
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium leading-snug">{opt.label}</div>
                              {opt.description && (
                                <div className="mt-0.5 text-[11.5px] leading-snug text-[var(--cgpt-text-muted)]">
                                  {opt.description}
                                </div>
                              )}
                            </div>
                          </div>
                          {active && (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text)]" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )
      : null;

  const triggerClass =
    variant === 'pill'
      ? 'inline-flex h-8 max-w-full min-w-0 items-center justify-between gap-1.5 rounded-full border border-[var(--cgpt-border)] px-3 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-50'
      : size === 'sm'
        ? 'flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-left text-xs font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface)] disabled:cursor-not-allowed disabled:opacity-60'
        : 'flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/70 px-3 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface)] disabled:cursor-not-allowed disabled:opacity-60';

  const triggerIcon = icon ?? selected?.icon;

  return (
    <div
      ref={rootRef}
      className={`relative max-w-full min-w-0 ${variant === 'field' ? 'w-full' : 'inline-block'}`}
    >
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={triggerClass}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {triggerIcon && <span className="shrink-0">{triggerIcon}</span>}
          <span className="min-w-0 truncate">{selected?.label}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
      {portalMenu}
    </div>
  );
}
