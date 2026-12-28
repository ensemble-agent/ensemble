import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Globe, Sparkles, X } from 'lucide-react';
import type { BrowserSessionStatus } from '../../shared/types';

export type RightPanelTab = 'artifacts' | 'browser';

interface RightPanelDockProps {
  activeTab: RightPanelTab;
  showTabs: boolean;
  artifactsCount: number;
  browserStatus?: BrowserSessionStatus;
  browserAgentActive?: boolean;
  onChangeTab: (tab: RightPanelTab) => void;
  onClose: () => void;
  children: (ctx: { isAnimating: boolean; draggingWidth: boolean }) => ReactNode;
}

const WIDTH_STORAGE_KEY = 'ensemble.rightPanelWidthPct';
const LEGACY_ARTIFACT_WIDTH_KEY = 'ensemble_artifact_width_pct';
const LEGACY_BROWSER_WIDTH_KEY = 'ensemble.browserViewerWidthPct';
const DEFAULT_WIDTH_PCT = 48;
const MIN_WIDTH_PCT = 26;
const MAX_WIDTH_PCT = 78;

function clampWidth(val: number): number {
  return Math.max(MIN_WIDTH_PCT, Math.min(MAX_WIDTH_PCT, val));
}

function readStoredWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_WIDTH_PCT;
  try {
    const raw =
      window.localStorage.getItem(WIDTH_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_ARTIFACT_WIDTH_KEY) ??
      window.localStorage.getItem(LEGACY_BROWSER_WIDTH_KEY);
    if (!raw) return DEFAULT_WIDTH_PCT;
    const n = Number(raw);
    return Number.isFinite(n) ? clampWidth(n) : DEFAULT_WIDTH_PCT;
  } catch {
    return DEFAULT_WIDTH_PCT;
  }
}

function saveWidth(val: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(val * 10) / 10));
  } catch {
    // ignore storage failures
  }
}

export function RightPanelDock({
  activeTab,
  showTabs,
  artifactsCount,
  browserStatus,
  browserAgentActive,
  onChangeTab,
  onClose,
  children,
}: RightPanelDockProps) {
  const [widthPct, setWidthPct] = useState<number>(readStoredWidth);
  const [draggingWidth, setDraggingWidth] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  const [parentWidth, setParentWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(360, window.innerWidth - 260) : 960
  );
  const asideRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const parentEl = asideRef.current?.parentElement;
    if (!parentEl) return;
    const measure = () => {
      if (parentEl.clientWidth > 0) setParentWidth(parentEl.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(parentEl);
    return () => ro.disconnect();
  }, []);

  const startResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !isDesktop) return;
      const parentEl = asideRef.current?.parentElement;
      if (!parentEl) return;
      e.preventDefault();

      setDraggingWidth(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      let latest = widthPct;
      const onMove = (ev: PointerEvent) => {
        const rect = parentEl.getBoundingClientRect();
        const nextPct = ((rect.right - ev.clientX) / Math.max(1, rect.width)) * 100;
        latest = clampWidth(nextPct);
        setWidthPct(latest);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingWidth(false);
        saveWidth(latest);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [isDesktop, widthPct]
  );

  const targetWidthPx = Math.max(320, Math.round((parentWidth * widthPct) / 100));

  return (
    <motion.aside
      ref={asideRef}
      initial={isDesktop ? { width: 0, opacity: 0 } : { opacity: 0, x: '100%' }}
      animate={isDesktop ? { width: targetWidthPx, opacity: 1 } : { opacity: 1, x: 0 }}
      exit={isDesktop ? { width: 0, opacity: 0 } : { opacity: 0, x: '100%' }}
      transition={
        draggingWidth
          ? { duration: 0 }
          : { type: 'spring', stiffness: 400, damping: 38 }
      }
      onAnimationStart={() => setIsAnimating(true)}
      onAnimationComplete={() => setIsAnimating(false)}
      style={{ willChange: isDesktop ? 'width, opacity' : 'transform, opacity' }}
      className="fixed inset-0 z-40 flex flex-row overflow-hidden border-l border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] md:static md:z-auto md:h-full md:min-w-0 md:shrink-0"
    >
      {/* Left-edge desktop resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${activeTab === 'browser' ? 'Browser' : 'Artifact'} viewer`}
        title="Drag to resize panel (double-click to reset)"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setWidthPct(DEFAULT_WIDTH_PCT);
          saveWidth(DEFAULT_WIDTH_PCT);
        }}
        className="group hidden w-2.5 shrink-0 cursor-col-resize touch-none select-none items-center justify-center bg-[var(--cgpt-bg)]/50 transition-colors hover:bg-[var(--cgpt-surface)]/70 md:flex"
      >
        <div
          className={`rounded-full transition-all duration-150 ${
            draggingWidth
              ? 'h-14 w-1.5 bg-[var(--cgpt-text)]'
              : 'h-10 w-1 bg-[var(--cgpt-border)] group-hover:h-12 group-hover:bg-[var(--cgpt-text-secondary)]'
          }`}
        />
      </div>

      <div
        style={isDesktop ? { width: Math.max(310, targetWidthPx - 10) } : undefined}
        className="flex min-w-0 flex-1 shrink-0 flex-col overflow-hidden md:flex-none"
      >
        {showTabs && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-3.5 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <div className="inline-flex items-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5">
              {(
                [
                  { id: 'artifacts', label: 'Artifacts', Icon: Sparkles },
                  { id: 'browser', label: 'Browser', Icon: Globe },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onChangeTab(id)}
                    aria-pressed={active}
                    className={`relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                      active
                        ? 'text-[var(--cgpt-bg)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="rightPanelTabPill"
                        transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                        className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{label}</span>
                      {id === 'artifacts' && artifactsCount > 0 && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                            active
                              ? 'bg-[var(--cgpt-bg)]/20 text-[var(--cgpt-bg)]'
                              : 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)]'
                          }`}
                        >
                          {artifactsCount}
                        </span>
                      )}
                      {id === 'browser' && browserStatus === 'running' && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            browserAgentActive ? 'animate-pulse bg-sky-400' : 'bg-emerald-500'
                          }`}
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${activeTab === 'browser' ? 'Browser' : 'Artifact'} panel`}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {children({ isAnimating, draggingWidth })}
        </div>
      </div>
    </motion.aside>
  );
}
