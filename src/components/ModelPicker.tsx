import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Brain, Check, ChevronDown, Eye, Plus, Search, X } from 'lucide-react';
import {
  groupModelsByProvider,
  resolveModelProviderGroup,
} from '../../shared/model-providers';
import type { ThinkingLevel, UserModelOption } from '../../shared/types';
import { ModelIcon } from './ModelIcon';

const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

interface ModelPickerProps {
  models: UserModelOption[];
  selectedModelId: string;
  thinkingLevel: ThinkingLevel | null;
  splitByProvider?: boolean;
  onSelectModel: (model: UserModelOption) => void;
  onSelectThinkingLevel: (level: ThinkingLevel) => void;
  onManageAgents?: () => void;
  onManageVisibility?: () => void;
}

export function ModelPicker({
  models,
  selectedModelId,
  thinkingLevel,
  splitByProvider = true,
  onSelectModel,
  onSelectThinkingLevel,
  onManageAgents,
  onManageVisibility,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [popupContentHeight, setPopupContentHeight] = useState(0);
  const [isDesktopSm, setIsDesktopSm] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 640px)').matches : true
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const popupContentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 640px)');
    const sync = () => setIsDesktopSm(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!open) {
      setPopupContentHeight(0);
      return;
    }
    const el = popupContentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      // Measure unscaled layout height (getBoundingClientRect() is shrunk by initial scale: 0.97)
      const h = el.offsetHeight;
      if (h > 0) setPopupContentHeight(h);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, splitByProvider, models.length]);

  const selected = models.find((m) => m.id === selectedModelId) ?? models[0];
  const supportedLevels = selected?.thinkingLevels ?? [];
  const effectiveThinking =
    thinkingLevel && supportedLevels.includes(thinkingLevel)
      ? thinkingLevel
      : selected?.defaultThinkingLevel && supportedLevels.includes(selected.defaultThinkingLevel)
        ? selected.defaultThinkingLevel
        : supportedLevels[0] ?? null;

  const groups = useMemo(() => groupModelsByProvider(models), [models]);
  const selectedGroupKey = selected ? resolveModelProviderGroup(selected).key : groups[0]?.key ?? '';
  const [activeGroupKey, setActiveGroupKey] = useState<string>(selectedGroupKey);

  useEffect(() => {
    if (selectedGroupKey) {
      setActiveGroupKey(selectedGroupKey);
    }
  }, [selectedGroupKey]);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setActiveGroupKey(selectedGroupKey || groups[0]?.key || '');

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
  }, [open, selectedGroupKey, groups]);

  const isSplitMode = splitByProvider && groups.length > 1;
  const activeGroup = groups.find((g) => g.key === activeGroupKey) ?? groups[0] ?? null;

  const trimmedSearch = search.trim().toLowerCase();
  const filteredModels = useMemo(() => {
    if (!trimmedSearch) return [];
    return models.filter((m) => {
      const groupLabel = resolveModelProviderGroup(m).label.toLowerCase();
      return (
        m.displayName.toLowerCase().includes(trimmedSearch) ||
        (m.description?.toLowerCase().includes(trimmedSearch) ?? false) ||
        groupLabel.includes(trimmedSearch)
      );
    });
  }, [models, trimmedSearch]);

  const renderModelItem = (model: UserModelOption, showProviderBadge = false) => {
    const active = model.id === selected?.id;
    const modelLevels = model.thinkingLevels ?? [];
    const groupLabel = showProviderBadge ? resolveModelProviderGroup(model).label : null;

    return (
      <div
        key={model.id}
        className={`rounded-xl transition-colors duration-150 ${
          active ? 'bg-[var(--cgpt-surface-hover)]/75' : 'hover:bg-[var(--cgpt-surface-hover)]/45'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onSelectModel(model);
          }}
          className="flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <ModelIcon iconKey={model.iconKey} className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[13.5px] font-medium text-[var(--cgpt-text)]">
                  {model.displayName}
                </span>
                {model.accessScope === 'admin_only' && (
                  <span className="shrink-0 rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
                    Admin
                  </span>
                )}
                {groupLabel && (
                  <span className="shrink-0 rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-muted)]">
                    {groupLabel}
                  </span>
                )}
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
  };

  return (
    <div ref={rootRef} className="relative z-30 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-[var(--cgpt-surface)] sm:gap-2 sm:px-3"
      >
        {selected && <ModelIcon iconKey={selected.iconKey} className="h-4 w-4 shrink-0" />}
        <span className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-[var(--cgpt-text)] sm:text-[17px]">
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
          <>
            <motion.div
              key="model-picker-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setOpen(false)}
              className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[1px] sm:hidden"
            />
            <motion.div
              key="model-picker-sheet"
              initial={
                isDesktopSm
                  ? {
                      opacity: 0,
                      y: -6,
                      scale: 0.97,
                      width: isSplitMode && !trimmedSearch ? 500 : 320,
                    }
                  : { opacity: 0, y: 24 }
              }
              animate={
                isDesktopSm
                  ? {
                      opacity: 1,
                      y: 0,
                      scale: 1,
                      width: isSplitMode && !trimmedSearch ? 500 : 320,
                    }
                  : { opacity: 1, y: 0 }
              }
              exit={isDesktopSm ? { opacity: 0, y: -4, scale: 0.97 } : { opacity: 0, y: 24 }}
              transition={{ type: 'spring', stiffness: 450, damping: 34 }}
              className="fixed inset-x-0 bottom-0 z-50 origin-bottom overflow-hidden rounded-t-3xl border border-b-0 border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] pb-[env(safe-area-inset-bottom)] shadow-2xl shadow-black/35 sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-auto sm:mt-1.5 sm:max-w-[calc(100vw-24px)] sm:origin-top-left sm:rounded-2xl sm:border-b sm:pb-0"
            >
              <div className="flex justify-center pt-2 pb-1 sm:hidden">
                <div className="h-1 w-9 rounded-full bg-[var(--cgpt-border)]" />
              </div>
              <motion.div
                animate={isDesktopSm && popupContentHeight > 0 ? { height: popupContentHeight } : undefined}
                transition={{ type: 'spring', stiffness: 420, damping: 35 }}
                className="overflow-hidden"
              >
                <div ref={popupContentRef} className="flex max-h-[80dvh] flex-col sm:max-h-[calc(100dvh-5.5rem)]">
            {models.length > 4 && (
              <div className="shrink-0 border-b border-[var(--cgpt-border)] px-2.5 py-2">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />
                  <input
                    ref={searchInputRef}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search models or providers..."
                    className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/70 py-1.5 pl-8 pr-7 text-xs text-[var(--cgpt-text)] outline-none placeholder:text-[var(--cgpt-text-muted)] focus:border-[var(--cgpt-text-muted)]"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear search"
                      className="absolute right-2 rounded p-0.5 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {models.length === 0 ? (
              <div className="px-4 py-5 text-xs text-[var(--cgpt-text-muted)]">
                No models enabled yet. Ask an admin to enable models in the Admin Panel.
              </div>
            ) : trimmedSearch ? (
              <div className="flex min-h-0 flex-1 flex-col p-1.5">
                <div className="shrink-0 px-3 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                  Matching models ({filteredModels.length})
                </div>
                <div className="min-h-0 flex-1 max-h-[55vh] space-y-0.5 overflow-y-auto">
                  {filteredModels.length === 0 ? (
                    <div className="px-3 py-5 text-center text-xs text-[var(--cgpt-text-muted)]">
                      No models match &ldquo;{search.trim()}&rdquo;.
                    </div>
                  ) : (
                    filteredModels.map((m) => renderModelItem(m, true))
                  )}
                </div>
              </div>
            ) : isSplitMode && activeGroup ? (
              <>
                {/* Mobile: sleek single-row scrollable provider pills */}
                <div className="shrink-0 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/30 px-2.5 py-2 sm:hidden">
                  <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                    {groups.map((group) => {
                      const isActiveGroup = group.key === activeGroup.key;
                      const containsSelected = group.key === selectedGroupKey;
                      return (
                        <button
                          key={group.key}
                          type="button"
                          onClick={() => setActiveGroupKey(group.key)}
                          className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                            isActiveGroup
                              ? 'text-[var(--cgpt-bg)]'
                              : 'border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                          }`}
                        >
                          {isActiveGroup && (
                            <motion.span
                              layoutId="modelPickerMobileProviderPill"
                              transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                              className="absolute inset-0 rounded-full bg-[var(--cgpt-text)]"
                            />
                          )}
                          <ModelIcon iconKey={group.iconKey} className="relative z-10 h-3.5 w-3.5 shrink-0" />
                          <span className="relative z-10 whitespace-nowrap">{group.label}</span>
                          <span
                            className={`relative z-10 text-[10.5px] ${
                              isActiveGroup ? 'text-[var(--cgpt-bg)]/75' : 'text-[var(--cgpt-text-muted)]'
                            }`}
                          >
                            {group.models.length}
                          </span>
                          {containsSelected && !isActiveGroup && (
                            <span className="relative z-10 h-1.5 w-1.5 rounded-full bg-[var(--cgpt-text)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex min-h-0 flex-1">
                  {/* Desktop: left provider rail */}
                  <div className="hidden w-[172px] shrink-0 flex-col border-r border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/30 p-1.5 sm:flex min-h-0">
                    <div className="shrink-0 px-2.5 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                      Providers
                    </div>
                    <div className="min-h-0 flex-1 max-h-[55vh] space-y-0.5 overflow-y-auto">
                      {groups.map((group) => {
                        const isActiveGroup = group.key === activeGroup.key;
                        const containsSelected = group.key === selectedGroupKey;
                        return (
                          <button
                            key={group.key}
                            type="button"
                            onClick={() => setActiveGroupKey(group.key)}
                            className={`relative flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${
                              isActiveGroup
                                ? 'text-[var(--cgpt-text)]'
                                : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]/45 hover:text-[var(--cgpt-text)]'
                            }`}
                          >
                            {isActiveGroup && (
                              <motion.span
                                layoutId="modelPickerProviderPill"
                                transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                className="absolute inset-0 rounded-xl bg-[var(--cgpt-surface-hover)]"
                              />
                            )}
                            <span className="relative z-10 flex min-w-0 items-center gap-2">
                              <ModelIcon iconKey={group.iconKey} className="h-4 w-4 shrink-0" />
                              <span className="truncate">{group.label}</span>
                            </span>
                            <span className="relative z-10 flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              {containsSelected && !isActiveGroup && (
                                <span
                                  className="h-1.5 w-1.5 rounded-full bg-[var(--cgpt-text)]"
                                  title="Current model"
                                />
                              )}
                              <span>{group.models.length}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right pane: models for selected provider */}
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col p-1.5">
                    <motion.div
                      key={activeGroup.key}
                      initial={{ opacity: 0.35, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.14 }}
                      className="flex min-h-0 flex-1 flex-col"
                    >
                      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                        <span className="flex items-center gap-1.5">
                          <ModelIcon iconKey={activeGroup.iconKey} className="h-3.5 w-3.5" />
                          <span>{activeGroup.label}</span>
                        </span>
                        <span>
                          {activeGroup.models.length}{' '}
                          {activeGroup.models.length === 1 ? 'model' : 'models'}
                        </span>
                      </div>
                      <div className="min-h-0 flex-1 max-h-[46vh] space-y-0.5 overflow-y-auto sm:max-h-[55vh]">
                        {activeGroup.models.map((m) => renderModelItem(m, false))}
                      </div>
                    </motion.div>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col p-1.5">
                <div className="shrink-0 px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                  {groups.length === 1 ? groups[0].label : 'Models'}
                </div>
                <div className="min-h-0 flex-1 max-h-[55vh] space-y-0.5 overflow-y-auto">
                  {models.map((m) => renderModelItem(m, !splitByProvider))}
                </div>
              </div>
            )}
              {(onManageAgents || onManageVisibility) && (
                <div className="shrink-0 flex items-center justify-between gap-2 border-t border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/40 px-2.5 py-1.5 text-[11px] text-[var(--cgpt-text-muted)]">
                  {onManageAgents ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onManageAgents();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Your Agents</span>
                    </button>
                  ) : (
                    <span />
                  )}
                  {onManageVisibility && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onManageVisibility();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                    >
                      <Eye className="h-3 w-3" />
                      <span>Hide Models</span>
                    </button>
                  )}
                </div>
              )}
              </div>
            </motion.div>
          </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
