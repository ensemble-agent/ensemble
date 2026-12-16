import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Brain, Check, ChevronDown } from 'lucide-react';
import type { ThinkingLevel, UserModelOption } from '../../shared/types';
import { ModelIcon } from './ModelIcon';

const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  max: 'Max',
};

interface ModelPickerProps {
  models: UserModelOption[];
  selectedModelId: string;
  thinkingLevel: ThinkingLevel | null;
  onSelectModel: (model: UserModelOption) => void;
  onSelectThinkingLevel: (level: ThinkingLevel) => void;
}

export function ModelPicker({
  models,
  selectedModelId,
  thinkingLevel,
  onSelectModel,
  onSelectThinkingLevel,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = models.find((m) => m.id === selectedModelId) ?? models[0];
  const supportedLevels = selected?.thinkingLevels ?? [];
  const effectiveThinking =
    thinkingLevel && supportedLevels.includes(thinkingLevel)
      ? thinkingLevel
      : selected?.defaultThinkingLevel && supportedLevels.includes(selected.defaultThinkingLevel)
        ? selected.defaultThinkingLevel
        : supportedLevels[0] ?? null;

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
        <AnimatePresence initial={false}>
          {effectiveThinking && (
            <motion.span
              key="header-thinking-badge"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ type: 'spring', stiffness: 450, damping: 32 }}
              className="hidden items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--cgpt-text-secondary)] sm:inline-flex"
            >
              <Brain className="h-3 w-3" />
              {THINKING_LABELS[effectiveThinking]}
            </motion.span>
          )}
        </AnimatePresence>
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
            <div className="max-h-[55vh] space-y-0.5 overflow-y-auto">
              {models.length === 0 ? (
                <div className="px-3 py-4 text-xs text-[var(--cgpt-text-muted)]">
                  No models enabled yet. Ask an admin to enable models in the Admin Panel.
                </div>
              ) : (
                models.map((model) => {
                  const active = model.id === selected?.id;
                  const modelLevels = model.thinkingLevels ?? [];
                  return (
                    <div
                      key={model.id}
                      className={`rounded-xl transition-colors duration-150 ${
                        active
                          ? 'bg-[var(--cgpt-surface-hover)]/75'
                          : 'hover:bg-[var(--cgpt-surface-hover)]/45'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectModel(model);
                        }}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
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

                      <AnimatePresence initial={false}>
                        {active && modelLevels.length > 0 && (
                          <motion.div
                            key={`thinking-drawer-${model.id}`}
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                            className="overflow-hidden"
                          >
                            <div className="border-t border-[var(--cgpt-border)]/70 px-3 pb-2.5 pt-2">
                              <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--cgpt-text-muted)]">
                                <Brain className="h-3 w-3" />
                                <span>Thinking level</span>
                              </div>
                              <div className="flex flex-wrap gap-1 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/70 p-0.5">
                                {modelLevels.map((lvl) => {
                                  const selectedLvl = effectiveThinking === lvl;
                                  return (
                                    <button
                                      key={lvl}
                                      type="button"
                                      onClick={() => {
                                        onSelectThinkingLevel(lvl);
                                      }}
                                      className={`relative flex-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors duration-150 ${
                                        selectedLvl
                                          ? 'text-[var(--cgpt-bg)]'
                                          : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                                      }`}
                                    >
                                      {selectedLvl && (
                                        <motion.span
                                          layoutId={`modelThinkingPill-${model.id}`}
                                          transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                          className="absolute inset-0 rounded-lg bg-[var(--cgpt-text)]"
                                        />
                                      )}
                                      <span className="relative z-10">{THINKING_LABELS[lvl]}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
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
