import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { motion } from 'framer-motion';

export type RightPanelTab = 'artifacts' | 'browser';

interface RightPanelDockProps {
  activeTab: RightPanelTab;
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

export function RightPanelDock({ activeTab, children }: RightPanelDockProps) {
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
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {children({ isAnimating, draggingWidth })}
        </div>
      </div>
    </motion.aside>
  );
}
