import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  secondaryLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  secondaryDestructive?: boolean;
  onConfirm: () => void;
  onSecondary?: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  secondaryLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  secondaryDestructive = false,
  onConfirm,
  onSecondary,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onClick={onCancel}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-5 text-[var(--cgpt-text)] shadow-2xl"
          >
            <h3 className="text-[16px] font-semibold tracking-tight">{title}</h3>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--cgpt-text-secondary)]">
              {description}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-full border border-[var(--cgpt-border)] px-4 py-2 text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface)]"
              >
                {cancelLabel}
              </button>
              {secondaryLabel && onSecondary && (
                <button
                  type="button"
                  onClick={onSecondary}
                  className={`rounded-full border px-4 py-2 text-[13px] font-medium transition ${
                    secondaryDestructive
                      ? 'border-rose-500/40 text-rose-400 hover:bg-rose-500/10'
                      : 'border-[var(--cgpt-border)] text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface)]'
                  }`}
                >
                  {secondaryLabel}
                </button>
              )}
              <button
                type="button"
                onClick={onConfirm}
                className={`rounded-full px-4 py-2 text-[13px] font-medium transition ${
                  destructive
                    ? 'bg-rose-600 text-white hover:bg-rose-500'
                    : 'bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] hover:opacity-85'
                }`}
              >
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
