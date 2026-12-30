import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LayoutGroup, animate, motion, useMotionValue } from 'framer-motion';
import { Brain, Check, ChevronDown, Clock, Eye, Plus, Search, Star, X } from 'lucide-react';
import {
  groupModelsByProvider,
  resolveModelProviderGroup,
  sortThinkingLevels,
} from '../../shared/model-providers';
import type { ThinkingLevel, UserModelOption } from '../../shared/types';
import { ModelIcon } from './ModelIcon';
import { useHorizontalWheelScroll } from '../lib/horizontalScroll';

const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

const PILL_SPRING = { type: 'spring' as const, stiffness: 480, damping: 34 };
const RESIZE_SPRING = { type: 'spring' as const, stiffness: 360, damping: 32, mass: 0.85 };

const LAB_LIST_VARIANTS = {
  enter: ({ dir, desktop }: { dir: number; desktop: boolean }) => ({
    opacity: 0,
    x: desktop ? 0 : dir * 18,
    y: desktop ? dir * 10 : 0,
  }),
  center: {
    opacity: 1,
    x: 0,
    y: 0,
  },
  exit: ({ dir, desktop }: { dir: number; desktop: boolean }) => ({
    opacity: 0,
    x: desktop ? 0 : dir * -18,
    y: desktop ? dir * -10 : 0,
  }),
};

interface ModelPickerProps {
  models: UserModelOption[];
  selectedModelId: string;
  thinkingLevel: ThinkingLevel | null;
  splitByProvider?: boolean;
  userId?: string;
  openRequestId?: number;
  onSelectModel: (model: UserModelOption) => void;
  onSelectThinkingLevel: (level: ThinkingLevel) => void;
  onManageAgents?: () => void;
  onManageVisibility?: () => void;
}

const MAX_RECENT_MODELS = 6;

function readStringListStorage(key: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeStringListStorage(key: string, values: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // ignore storage failures
  }
}

export function ModelPicker({
  models,
  selectedModelId,
  thinkingLevel,
  splitByProvider = true,
  userId = 'default',
  openRequestId = 0,
  onSelectModel,
  onSelectThinkingLevel,
  onManageAgents,
  onManageVisibility,
}: ModelPickerProps) {
  const favoritesKey = `ensemble_model_favorites_${userId}`;
  const recentsKey = `ensemble_model_recents_${userId}`;
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    readStringListStorage(favoritesKey)
  );
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    readStringListStorage(recentsKey)
  );

  useEffect(() => {
    setFavoriteIds(readStringListStorage(favoritesKey));
    const stored = readStringListStorage(recentsKey);
    if (selectedModelId && !stored.includes(selectedModelId)) {
      const seeded = [selectedModelId, ...stored].slice(0, MAX_RECENT_MODELS);
      writeStringListStorage(recentsKey, seeded);
      setRecentIds(seeded);
    } else {
      setRecentIds(stored);
    }
  }, [favoritesKey, recentsKey, selectedModelId]);

  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const toggleFavorite = (modelId: string) => {
    setFavoriteIds((prev) => {
      const next = prev.includes(modelId)
        ? prev.filter((id) => id !== modelId)
        : [modelId, ...prev];
      writeStringListStorage(favoritesKey, next);
      return next;
    });
  };

  const recordRecentAndSelect = (model: UserModelOption) => {
    setRecentIds((prev) => {
      const next = [model.id, ...prev.filter((id) => id !== model.id)].slice(
        0,
        MAX_RECENT_MODELS
      );
      writeStringListStorage(recentsKey, next);
      return next;
    });
    onSelectModel(model);
  };
  const pickerUid = useId();
  const [open, setOpen] = useState(false);
  const lastOpenRequestRef = useRef(openRequestId);
  useEffect(() => {
    if (openRequestId > 0 && openRequestId !== lastOpenRequestRef.current) {
      lastOpenRequestRef.current = openRequestId;
      setOpen(true);
    }
  }, [openRequestId]);
  const [search, setSearch] = useState('');
  const [bodyHeight, setBodyHeight] = useState(0);
  const [labDirection, setLabDirection] = useState(1);
  const [isDesktopSm, setIsDesktopSm] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 640px)').matches : true
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const mobileSheetRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bodyMeasureRef = useRef<HTMLDivElement>(null);
  const mobilePillRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const mobilePillStripRef = useRef<HTMLDivElement>(null);
  useHorizontalWheelScroll(mobilePillStripRef, open);
  const mobileSheetY = useMotionValue(0);
  const sheetDragRef = useRef<{
    active: boolean;
    fromHandle: boolean;
    startY: number;
    startTime: number;
    lastY: number;
    scrollEl: HTMLElement | null;
  } | null>(null);

  useEffect(() => {
    if (open) mobileSheetY.set(0);
  }, [open, mobileSheetY]);

  const beginSheetTouch = (e: React.TouchEvent, fromHandle: boolean) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (!fromHandle && target?.closest('[data-no-swipe]')) {
      sheetDragRef.current = null;
      return;
    }
    const scrollEl = !fromHandle
      ? (target?.closest('[class*="overflow-y-auto"]') as HTMLElement | null)
      : null;
    sheetDragRef.current = {
      active: fromHandle,
      fromHandle,
      startY: e.touches[0].clientY,
      startTime: performance.now(),
      lastY: e.touches[0].clientY,
      scrollEl,
    };
  };

  const moveSheetTouch = (e: React.TouchEvent) => {
    const drag = sheetDragRef.current;
    if (!drag || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    const dy = y - drag.startY;
    drag.lastY = y;

    if (!drag.active) {
      if (dy > 8 && (!drag.scrollEl || drag.scrollEl.scrollTop <= 0)) {
        drag.active = true;
        drag.startY = y;
        drag.startTime = performance.now();
      } else {
        return;
      }
    }

    const offset = y - drag.startY;
    if (drag.fromHandle) {
      mobileSheetY.set(Math.max(-140, Math.min(260, offset)));
    } else {
      mobileSheetY.set(Math.max(0, Math.min(260, offset)));
    }
  };

  const endSheetTouch = () => {
    const drag = sheetDragRef.current;
    sheetDragRef.current = null;
    if (!drag || !drag.active) return;

    const offset = mobileSheetY.get();
    const dt = Math.max(16, performance.now() - drag.startTime);
    const velocity = (drag.lastY - drag.startY) / dt; // px/ms

    const shouldClose =
      offset > 72 ||
      velocity > 0.45 ||
      (drag.fromHandle && (offset < -60 || velocity < -0.45));

    if (shouldClose) {
      setOpen(false);
    } else {
      animate(mobileSheetY, 0, { type: 'spring', stiffness: 460, damping: 36 });
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 640px)');
    const sync = () => setIsDesktopSm(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const selected = models.find((m) => m.id === selectedModelId) ?? models[0];
  const supportedLevels = useMemo(
    () => sortThinkingLevels(selected?.thinkingLevels ?? []),
    [selected?.thinkingLevels]
  );
  const effectiveThinking =
    thinkingLevel && supportedLevels.includes(thinkingLevel)
      ? thinkingLevel
      : selected?.defaultThinkingLevel && supportedLevels.includes(selected.defaultThinkingLevel)
        ? selected.defaultThinkingLevel
        : supportedLevels[0] ?? null;

  const baseGroups = useMemo(() => groupModelsByProvider(models), [models]);
  const groups = useMemo(() => {
    const byId = new Map(models.map((m) => [m.id, m]));
    const extras: typeof baseGroups = [];
    const favModels = favoriteIds.map((id) => byId.get(id)).filter((m): m is UserModelOption => Boolean(m));
    if (favModels.length > 0) {
      extras.push({
        key: '__favorites__',
        label: 'Favorites',
        iconKey: 'spark',
        order: -2,
        models: favModels,
      });
    }
    const recModels = recentIds.map((id) => byId.get(id)).filter((m): m is UserModelOption => Boolean(m));
    if (recModels.length > 0) {
      extras.push({
        key: '__recent__',
        label: 'Recent',
        iconKey: 'spark',
        order: -1,
        models: recModels,
      });
    }
    return [...extras, ...baseGroups];
  }, [baseGroups, models, favoriteIds, recentIds]);
  const selectedGroupKey = selected ? resolveModelProviderGroup(selected).key : baseGroups[0]?.key ?? groups[0]?.key ?? '';
  const [activeGroupKey, setActiveGroupKey] = useState<string>(selectedGroupKey);

  useEffect(() => {
    if (selectedGroupKey) {
      setActiveGroupKey(selectedGroupKey);
    }
  }, [selectedGroupKey]);

  const isSplitMode = splitByProvider && groups.length > 1;
  const activeGroup = groups.find((g) => g.key === activeGroupKey) ?? groups[0] ?? null;

  const selectGroup = (nextKey: string) => {
    if (nextKey === activeGroup?.key) return;
    const prevIdx = groups.findIndex((g) => g.key === activeGroup?.key);
    const nextIdx = groups.findIndex((g) => g.key === nextKey);
    if (prevIdx !== -1 && nextIdx !== -1) {
      setLabDirection(nextIdx >= prevIdx ? 1 : -1);
    }
    setActiveGroupKey(nextKey);
  };

  useEffect(() => {
    if (!open || isDesktopSm || !activeGroup?.key) return;
    mobilePillRefs.current[activeGroup.key]?.scrollIntoView({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [open, isDesktopSm, activeGroup?.key]);

  const trimmedSearch = search.trim().toLowerCase();

  // Synchronous measurement right after DOM mutations so the container starts resizing at t=0.
  useLayoutEffect(() => {
    if (!open) {
      setBodyHeight(0);
      return;
    }
    const el = bodyMeasureRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    if (h > 0) setBodyHeight(h);
  }, [
    open,
    isDesktopSm,
    activeGroup?.key,
    trimmedSearch,
    selected?.id,
    effectiveThinking,
    splitByProvider,
    models.length,
  ]);

  // Also observe async layout changes (e.g. viewport resize or inner thinking-level drawer transitions).
  useEffect(() => {
    if (!open) return;
    const el = bodyMeasureRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const h = el.offsetHeight;
      if (h > 0) setBodyHeight(h);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, isDesktopSm, splitByProvider, models.length]);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setLabDirection(1);
    setActiveGroupKey(selectedGroupKey || groups[0]?.key || '');

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || mobileSheetRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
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
    const isFav = favoriteSet.has(model.id);
    const modelLevels = model.thinkingLevels ?? [];
    const groupLabel = showProviderBadge ? resolveModelProviderGroup(model).label : null;

    return (
      <div
        key={model.id}
        className={`group/model rounded-xl transition-colors duration-150 ${
          active ? 'bg-[var(--cgpt-surface-hover)]/75' : 'hover:bg-[var(--cgpt-surface-hover)]/45'
        }`}
      >
        <div className="flex w-full items-center gap-1 pr-2">
          <button
            type="button"
            onClick={() => recordRecentAndSelect(model)}
            className="flex min-w-0 flex-1 items-center justify-between gap-2.5 px-3 py-2 text-left"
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
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleFavorite(model.id);
            }}
            title={isFav ? 'Remove from favorites' : 'Pin to favorites'}
            aria-label={isFav ? 'Remove from favorites' : 'Pin to favorites'}
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition ${
              isFav
                ? 'text-amber-400 opacity-100 hover:bg-amber-500/10'
                : 'text-[var(--cgpt-text-muted)] opacity-0 group-hover/model:opacity-80 hover:!opacity-100 hover:text-amber-400'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
          </button>
        </div>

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
                            layoutId={`modelThinkingPill-${pickerUid}-${model.id}`}
                            transition={PILL_SPRING}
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

  const pickerContent = (
    <div className="flex min-h-0 flex-1 flex-col sm:max-h-[calc(100dvh-5.5rem)]">
      {models.length > 4 && (
        <div className="shrink-0 border-b border-[var(--cgpt-border)] px-2.5 py-2">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />
            <input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search models or providers..."
              className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/70 py-1.5 pl-8 pr-7 text-base text-[var(--cgpt-text)] outline-none placeholder:text-[var(--cgpt-text-muted)] focus:border-[var(--cgpt-text-muted)] sm:text-xs"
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

      {/* Animated dynamic body whose measured height smoothly resizes the surrounding window/sheet */}
      <motion.div
        initial={false}
        animate={bodyHeight > 0 ? { height: bodyHeight } : undefined}
        transition={RESIZE_SPRING}
        className="min-h-0 overflow-hidden"
      >
        <div
          ref={bodyMeasureRef}
          className="flex flex-col max-h-[calc(82dvh-9rem)] sm:max-h-[calc(100dvh-11rem)]"
        >
          {models.length === 0 ? (
            <div className="px-4 py-5 text-xs text-[var(--cgpt-text-muted)]">
              No models enabled yet. Ask an admin to enable models in the Admin Panel.
            </div>
          ) : trimmedSearch ? (
            <div className="flex min-h-0 flex-col p-1.5">
              <div className="shrink-0 px-3 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                Matching models ({filteredModels.length})
              </div>
              <div className="min-h-0 flex-1 max-h-[calc(82dvh-12rem)] space-y-0.5 overflow-y-auto pr-2 [scrollbar-gutter:stable] [scrollbar-width:thin] sm:max-h-[52vh]">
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
              {/* Mobile: sleek single-row scrollable provider pills (isolated from sheet/sidebar touch handlers for iOS Safari) */}
              <div
                data-no-swipe
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
                onTouchCancel={(e) => e.stopPropagation()}
                className="shrink-0 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/30 px-2.5 py-2 sm:hidden"
              >
                <LayoutGroup id={`${pickerUid}-mobile-labs`}>
                  <div
                    ref={mobilePillStripRef}
                    className="flex touch-pan-x gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [-webkit-overflow-scrolling:touch] [scrollbar-width:thin]"
                  >
                    {groups.map((group) => {
                      const isActiveGroup = group.key === activeGroup.key;
                      const containsSelected = group.key === selectedGroupKey;
                      return (
                        <button
                          key={group.key}
                          ref={(el) => {
                            mobilePillRefs.current[group.key] = el;
                          }}
                          type="button"
                          onClick={() => selectGroup(group.key)}
                          className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-all duration-150 active:scale-[0.96] ${
                            isActiveGroup
                              ? 'text-[var(--cgpt-bg)]'
                              : 'border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                          }`}
                        >
                          {isActiveGroup && (
                            <motion.span
                              layoutId={`modelPickerMobileProviderPill-${pickerUid}`}
                              transition={PILL_SPRING}
                              className="absolute inset-0 rounded-full bg-[var(--cgpt-text)] shadow-sm"
                            />
                          )}
                          {group.key === '__favorites__' ? (
                            <Star className="relative z-10 h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                          ) : group.key === '__recent__' ? (
                            <Clock className="relative z-10 h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ModelIcon iconKey={group.iconKey} className="relative z-10 h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="relative z-10 whitespace-nowrap">{group.label}</span>
                          <span
                            className={`relative z-10 text-[10.5px] transition-colors duration-150 ${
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
                </LayoutGroup>
              </div>

              <div className="flex min-h-0">
                {/* Desktop: left provider rail */}
                <div className="hidden w-[172px] shrink-0 flex-col border-r border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/30 p-1.5 sm:flex min-h-0">
                  <div className="shrink-0 px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                    Providers
                  </div>
                  <LayoutGroup id={`${pickerUid}-desktop-labs`}>
                    <motion.div
                      layoutScroll
                      className="min-h-0 max-h-[48vh] space-y-0.5 overflow-y-auto pr-2 [scrollbar-gutter:stable] [scrollbar-width:thin]"
                    >
                      {groups.map((group) => {
                        const isActiveGroup = group.key === activeGroup.key;
                        const containsSelected = group.key === selectedGroupKey;
                        return (
                          <button
                            key={group.key}
                            type="button"
                            onClick={() => selectGroup(group.key)}
                            className={`relative flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-all duration-150 active:scale-[0.98] ${
                              isActiveGroup
                                ? 'text-[var(--cgpt-bg)]'
                                : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]/55 hover:text-[var(--cgpt-text)]'
                            }`}
                          >
                            {isActiveGroup && (
                              <motion.span
                                layoutId={`modelPickerProviderPill-${pickerUid}`}
                                transition={PILL_SPRING}
                                className="absolute inset-0 rounded-xl bg-[var(--cgpt-text)] shadow-sm"
                              />
                            )}
                            <span className="relative z-10 flex min-w-0 items-center gap-2">
                              {group.key === '__favorites__' ? (
                                <Star className="h-4 w-4 shrink-0 fill-amber-400 text-amber-400" />
                              ) : group.key === '__recent__' ? (
                                <Clock className="h-4 w-4 shrink-0" />
                              ) : (
                                <ModelIcon iconKey={group.iconKey} className="h-4 w-4 shrink-0" />
                              )}
                              <span className="truncate">{group.label}</span>
                            </span>
                            <span
                              className={`relative z-10 flex shrink-0 items-center gap-1.5 text-[11px] transition-colors duration-150 ${
                                isActiveGroup ? 'text-[var(--cgpt-bg)]/75' : 'text-[var(--cgpt-text-muted)]'
                              }`}
                            >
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
                    </motion.div>
                  </LayoutGroup>
                </div>

                {/* Right pane: models for selected provider with directional slide */}
                <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-1.5">
                  <AnimatePresence
                    mode="popLayout"
                    initial={false}
                    custom={{ dir: labDirection, desktop: isDesktopSm }}
                  >
                    <motion.div
                      key={activeGroup.key}
                      custom={{ dir: labDirection, desktop: isDesktopSm }}
                      variants={LAB_LIST_VARIANTS}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      transition={{
                        opacity: { duration: 0.14 },
                        x: PILL_SPRING,
                        y: PILL_SPRING,
                      }}
                      className="flex min-h-0 flex-col"
                    >
                      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                        <span className="flex items-center gap-1.5">
                          {activeGroup.key === '__favorites__' ? (
                            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                          ) : activeGroup.key === '__recent__' ? (
                            <Clock className="h-3.5 w-3.5" />
                          ) : (
                            <ModelIcon iconKey={activeGroup.iconKey} className="h-3.5 w-3.5" />
                          )}
                          <span>{activeGroup.label}</span>
                        </span>
                        <span>
                          {activeGroup.models.length}{' '}
                          {activeGroup.models.length === 1 ? 'model' : 'models'}
                        </span>
                      </div>
                      <div className="min-h-0 flex-1 max-h-[calc(82dvh-13.5rem)] space-y-0.5 overflow-y-auto pr-2 [scrollbar-gutter:stable] [scrollbar-width:thin] sm:max-h-[50vh]">
                        {activeGroup.models.map((m) =>
                          renderModelItem(
                            m,
                            activeGroup.key === '__favorites__' || activeGroup.key === '__recent__'
                          )
                        )}
                      </div>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-col p-1.5">
              <div className="shrink-0 px-3 py-1.5 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                {groups.length === 1 ? groups[0].label : 'Models'}
              </div>
              <div className="min-h-0 flex-1 max-h-[calc(82dvh-12rem)] space-y-0.5 overflow-y-auto pr-2 [scrollbar-gutter:stable] [scrollbar-width:thin] sm:max-h-[52vh]">
                {models.map((m) => renderModelItem(m, !splitByProvider))}
              </div>
            </div>
          )}
        </div>
      </motion.div>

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
  );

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

      {/* Desktop popover anchored under trigger */}
      <AnimatePresence>
        {open && isDesktopSm && (
          <motion.div
            key="model-picker-popover"
            initial={{
              opacity: 0,
              y: -6,
              scale: 0.97,
              width: isSplitMode && !trimmedSearch ? 500 : 320,
            }}
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
              width: isSplitMode && !trimmedSearch ? 500 : 320,
            }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={RESIZE_SPRING}
            className="absolute left-0 top-auto z-50 mt-1.5 max-w-[calc(100vw-24px)] origin-top-left overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] shadow-2xl shadow-black/35"
          >
            {pickerContent}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile top-anchored sheet portaled to body directly beneath the top header trigger */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && !isDesktopSm && (
              <>
                <motion.div
                  key="model-picker-backdrop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setOpen(false)}
                  className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]"
                />
                <motion.div
                  ref={mobileSheetRef}
                  key="model-picker-sheet"
                  initial={{ opacity: 0, y: -14, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -12, scale: 0.98 }}
                  style={{ y: mobileSheetY }}
                  transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                  onTouchStart={(e) => beginSheetTouch(e, false)}
                  onTouchMove={moveSheetTouch}
                  onTouchEnd={endSheetTouch}
                  onTouchCancel={endSheetTouch}
                  className="fixed inset-x-2 top-[calc(env(safe-area-inset-top)+3.5rem)] z-[55] flex max-h-[calc(100dvh-env(safe-area-inset-top)-4.5rem)] origin-top flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] shadow-2xl shadow-black/35"
                >
                  {pickerContent}
                  <div
                    role="separator"
                    aria-label="Drag to close model selector"
                    onTouchStart={(e) => {
                      e.stopPropagation();
                      beginSheetTouch(e, true);
                    }}
                    onTouchMove={(e) => {
                      e.stopPropagation();
                      moveSheetTouch(e);
                    }}
                    onTouchEnd={(e) => {
                      e.stopPropagation();
                      endSheetTouch();
                    }}
                    onTouchCancel={(e) => {
                      e.stopPropagation();
                      endSheetTouch();
                    }}
                    className="flex shrink-0 touch-none items-center justify-center py-2.5"
                  >
                    <div className="h-1 w-10 rounded-full bg-[var(--cgpt-border)]" />
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
