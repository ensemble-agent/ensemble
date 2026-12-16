import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';
import type { UserModelOption } from '../../shared/types';
import { ModelIcon } from './ModelIcon';

interface ModelPickerProps {
  models: UserModelOption[];
  selectedModelId: string;
  onSelectModel: (model: UserModelOption) => void;
}

export function ModelPicker({ models, selectedModelId, onSelectModel }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = models.find((m) => m.id === selectedModelId) ?? models[0];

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

  return (
    <div ref={rootRef} className="relative z-30 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex max-w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left transition hover:bg-[var(--cgpt-surface)] sm:px-3"
      >
        {selected && <ModelIcon iconKey={selected.iconKey} className="h-4 w-4 shrink-0" />}
        <span className="max-w-[165px] truncate text-[15.5px] font-semibold tracking-tight text-[var(--cgpt-text)] sm:max-w-none sm:text-[17px]">
          {selected?.displayName ?? 'Select Model'}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            className="fixed inset-x-3 top-14 z-50 origin-top overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/25 sm:absolute sm:inset-x-auto sm:left-0 sm:top-auto sm:mt-1.5 sm:w-[310px] sm:origin-top-left"
          >
            <div className="px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
              Models
            </div>
            <div className="max-h-[60vh] space-y-0.5 overflow-y-auto">
              {models.length === 0 ? (
                <div className="px-3 py-4 text-xs text-[var(--cgpt-text-muted)]">
                  No models enabled yet. Ask an admin to enable models in the Admin Panel.
                </div>
              ) : (
                models.map((model) => {
                  const active = model.id === selected?.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => {
                        onSelectModel(model);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                        active
                          ? 'bg-[var(--cgpt-surface-hover)]/75'
                          : 'hover:bg-[var(--cgpt-surface-hover)]/45'
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <ModelIcon iconKey={model.iconKey} className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-[var(--cgpt-text)]">
                            {model.displayName}
                          </div>
                          {model.description && (
                            <p className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--cgpt-text-muted)]">
                              {model.description}
                            </p>
                          )}
                        </div>
                      </div>
                      {active && <Check className="h-4 w-4 shrink-0 text-[var(--cgpt-text)]" />}
                    </button>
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
