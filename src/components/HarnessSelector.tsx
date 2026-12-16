import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, Globe, Settings2, Terminal } from 'lucide-react';
import type { AcpConfigOption, HarnessConfig, SessionRuntimeState } from '../../shared/types';

interface HarnessSelectorProps {
  harnesses: HarnessConfig[];
  selectedHarnessId: string;
  selectedModelId?: string | null;
  runtimeState: SessionRuntimeState | null;
  onSelectHarness: (harness: HarnessConfig, modelId?: string) => void;
  onSelectConfigOption: (configId: string, value: string | boolean) => void;
  onOpenStudio: () => void;
}

export function HarnessSelector({
  harnesses,
  selectedHarnessId,
  selectedModelId,
  runtimeState,
  onSelectHarness,
  onSelectConfigOption,
  onOpenStudio,
}: HarnessSelectorProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const selected = harnesses.find((h) => h.id === selectedHarnessId) ?? harnesses[0];
  const acpHarnesses = harnesses.filter((h) => h.kind === 'acp' && h.enabled);
  const apiHarnesses = harnesses.filter((h) => h.kind !== 'acp' && h.enabled);

  const acpModelOption: AcpConfigOption | undefined = runtimeState?.configOptions?.find(
    (opt) => opt.category === 'model' || opt.id === 'model'
  );

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, []);

  const subLabel =
    selected?.kind === 'acp'
      ? acpModelOption?.options?.find((o) => o.value === acpModelOption.currentValue)?.name ??
        'ACP'
      : selectedModelId || selected?.defaultModel || selected?.models?.[0] || 'API';

  return (
    <div ref={containerRef} className="relative z-30 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left transition hover:bg-[var(--cgpt-surface)] sm:px-3"
      >
        <span className="max-w-[165px] truncate text-[15.5px] font-semibold tracking-tight text-[var(--cgpt-text)] sm:max-w-none sm:text-[17px]">
          {selected?.name ?? 'Ensemble'}
        </span>
        <span className="hidden text-[15px] font-normal text-[var(--cgpt-text-muted)] sm:inline">
          {subLabel}
        </span>
        <ChevronDown
          className={`ml-0.5 h-4 w-4 shrink-0 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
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
            className="fixed inset-x-3 top-14 z-50 origin-top overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/25 sm:absolute sm:inset-x-auto sm:left-0 sm:top-auto sm:mt-1.5 sm:w-[340px] sm:origin-top-left"
          >
            <div className="max-h-[68vh] overflow-y-auto">
              <div className="px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                Official ACP Harnesses
              </div>

              <div className="space-y-0.5">
                {acpHarnesses.map((h) => {
                  const isActive = h.id === selected?.id;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        onSelectHarness(h);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                        isActive
                          ? 'bg-[var(--cgpt-surface-hover)]/70'
                          : 'hover:bg-[var(--cgpt-surface-hover)]/50'
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-[var(--cgpt-text)]">
                              {h.name}
                            </span>
                            {!h.detected && (
                              <span className="rounded px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)] ring-1 ring-[var(--cgpt-border)]">
                                Setup
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--cgpt-text-muted)]">
                            {h.description}
                          </p>
                        </div>
                      </div>
                      {isActive && (
                        <Check className="h-4 w-4 shrink-0 text-[var(--cgpt-text)]" />
                      )}
                    </button>
                  );
                })}
              </div>

              {selected?.kind === 'acp' && acpModelOption?.type === 'select' && acpModelOption.options && (
                <div className="mt-2 border-t border-[var(--cgpt-border)] pt-2">
                  <div className="px-3 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                    Session Model
                  </div>
                  {acpModelOption.options.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onSelectConfigOption(acpModelOption.id, opt.value);
                        setOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]/60"
                    >
                      <span>{opt.name}</span>
                      {acpModelOption.currentValue === opt.value && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </div>
              )}

              {apiHarnesses.length > 0 && (
                <div className="mt-2 border-t border-[var(--cgpt-border)] pt-2">
                  <div className="px-3 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                    Direct API Models (LibreChat)
                  </div>
                  {apiHarnesses.map((h) => {
                    const isActive = h.id === selected?.id;
                    const models = h.models ?? [];
                    return (
                      <div key={h.id} className="rounded-xl px-3 py-2">
                        <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--cgpt-text)]">
                          <Globe className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                          <span className="truncate">{h.name}</span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1.5 pl-5">
                          {models.map((m) => {
                            const modelActive = isActive && (selectedModelId || h.defaultModel) === m;
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => {
                                  onSelectHarness(h, m);
                                  setOpen(false);
                                }}
                                className={`rounded-lg px-2 py-1 text-[11.5px] transition ${
                                  modelActive
                                    ? 'bg-[var(--cgpt-text)] font-medium text-[var(--cgpt-bg)]'
                                    : 'bg-[var(--cgpt-bg)]/60 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                                }`}
                              >
                                {m}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-1 border-t border-[var(--cgpt-border)] pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenStudio();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[13px] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
              >
                <Settings2 className="h-4 w-4" />
                <span>Manage Harnesses & APIs</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
