import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Hand,
  Loader2,
  Play,
  RotateCw,
  Square,
  X,
} from 'lucide-react';
import type { BrowserSessionState } from '../../shared/types';

interface BrowserViewerProps {
  conversationId: string;
  state: BrowserSessionState;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onClose: () => void;
  embedded?: boolean;
}

const WIDTH_STORAGE_KEY = 'ensemble.browserViewerWidthPct';
const DEFAULT_WIDTH_PCT = 48;
const MIN_WIDTH_PCT = 26;
const MAX_WIDTH_PCT = 78;
const VIEWPORT_W = 1280;
const VIEWPORT_H = 960;

function clampWidth(val: number): number {
  return Math.max(MIN_WIDTH_PCT, Math.min(MAX_WIDTH_PCT, val));
}

function readStoredWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_WIDTH_PCT;
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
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
    // ignore
  }
}

function formatCountdown(state: BrowserSessionState, now: number): string | null {
  if (state.status !== 'running' || !state.lastActiveAt || state.idleTimeoutMinutes <= 0) {
    return null;
  }
  const expiresAt = state.lastActiveAt + state.idleTimeoutMinutes * 60_000;
  const remainingSec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const m = Math.floor(remainingSec / 60);
  const s = remainingSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function BrowserViewer({
  conversationId,
  state,
  onStart,
  onStop,
  onClose,
  embedded = false,
}: BrowserViewerProps) {
  const [widthPct, setWidthPct] = useState<number>(readStoredWidth);
  const [draggingWidth, setDraggingWidth] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  const [parentWidth, setParentWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(360, window.innerWidth - 260) : 960
  );
  const asideRef = useRef<HTMLElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [frameDims, setFrameDims] = useState<{ width: number; height: number }>({
    width: VIEWPORT_W,
    height: VIEWPORT_H,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [wsStatus, setWsStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [wsError, setWsError] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState(state.url || 'about:blank');
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [busyAction, setBusyAction] = useState<'start' | 'stop' | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const touchStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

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

  useEffect(() => {
    if (state.status !== 'running') return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.status]);

  useEffect(() => {
    if (state.url && document.activeElement?.getAttribute('data-browser-url-input') !== '1') {
      setUrlInput(state.url);
    }
  }, [state.url]);

  // Connect live CDP screencast WebSocket whenever browser container is running.
  useEffect(() => {
    if (state.status !== 'running') {
      wsRef.current?.close();
      wsRef.current = null;
      setWsStatus('disconnected');
      setFrameSrc(null);
      setIsLoading(false);
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/browser/${encodeURIComponent(conversationId)}`);
    wsRef.current = ws;
    setWsStatus('connecting');
    setWsError(null);

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as {
          type?: string;
          data?: string;
          metadata?: { deviceWidth?: number; deviceHeight?: number };
          loading?: boolean;
          url?: string;
          status?: string;
          message?: string;
          canGoBack?: boolean;
          canGoForward?: boolean;
        };
        if (msg.type === 'frame' && msg.data) {
          setFrameSrc(`data:image/jpeg;base64,${msg.data}`);
          const dw = Number(msg.metadata?.deviceWidth);
          const dh = Number(msg.metadata?.deviceHeight);
          if (dw > 0 && dh > 0) {
            setFrameDims((prev) =>
              prev.width === dw && prev.height === dh ? prev : { width: dw, height: dh }
            );
          }
        } else if (msg.type === 'loading') {
          setIsLoading(Boolean(msg.loading));
        } else if (msg.type === 'meta') {
          if (typeof msg.url === 'string' && document.activeElement?.getAttribute('data-browser-url-input') !== '1') {
            setUrlInput(msg.url);
          }
          setCanGoBack(Boolean(msg.canGoBack));
          setCanGoForward(Boolean(msg.canGoForward));
        } else if (msg.type === 'status') {
          if (msg.status === 'connected') setWsStatus('connected');
          else if (msg.status === 'stopped') setWsStatus('disconnected');
        } else if (msg.type === 'error' && msg.message) {
          setWsError(msg.message);
        }
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        setWsStatus('disconnected');
      }
    };
    ws.onerror = () => setWsError('Lost live browser stream connection');

    return () => {
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [conversationId, state.status]);

  const sendCmd = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const mapCoords = (clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * frameDims.width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * frameDims.height;
    return {
      x: Math.max(0, Math.min(frameDims.width, Math.round(x))),
      y: Math.max(0, Math.min(frameDims.height, Math.round(y))),
    };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!interactive) return;
    e.stopPropagation();
    e.currentTarget.focus();
    const { x, y } = mapCoords(e.clientX, e.clientY);
    if (e.pointerType === 'touch') {
      e.currentTarget.setPointerCapture(e.pointerId);
      touchStateRef.current = {
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        moved: false,
      };
      return;
    }
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendCmd({
      type: 'mouse',
      eventType: 'mousePressed',
      x,
      y,
      button,
      buttons: e.buttons || 1,
      clickCount: 1,
    });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!interactive) return;
    e.stopPropagation();
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const ts = touchStateRef.current;
    if (e.pointerType === 'touch' && ts && ts.pointerId === e.pointerId) {
      const dxFromStart = Math.abs(x - ts.startX);
      const dyFromStart = Math.abs(y - ts.startY);
      if (!ts.moved && (dxFromStart > 8 || dyFromStart > 8)) {
        ts.moved = true;
      }
      if (ts.moved) {
        const deltaX = ts.lastX - x;
        const deltaY = ts.lastY - y;
        if (deltaX !== 0 || deltaY !== 0) {
          sendCmd({
            type: 'mouse',
            eventType: 'mouseWheel',
            x,
            y,
            deltaX,
            deltaY,
          });
        }
      }
      ts.lastX = x;
      ts.lastY = y;
      return;
    }
    sendCmd({
      type: 'mouse',
      eventType: 'mouseMoved',
      x,
      y,
      button: 'left',
      buttons: e.buttons,
      clickCount: 0,
    });
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!interactive) return;
    e.stopPropagation();
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const ts = touchStateRef.current;
    if (e.pointerType === 'touch' && ts && ts.pointerId === e.pointerId) {
      touchStateRef.current = null;
      if (!ts.moved) {
        sendCmd({ type: 'mouse', eventType: 'mouseMoved', x, y, button: 'left', buttons: 0, clickCount: 0 });
        sendCmd({ type: 'mouse', eventType: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        sendCmd({ type: 'mouse', eventType: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      }
      return;
    }
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendCmd({
      type: 'mouse',
      eventType: 'mouseReleased',
      x,
      y,
      button,
      buttons: e.buttons,
      clickCount: 1,
    });
  };

  const handlePointerCancel = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (touchStateRef.current?.pointerId === e.pointerId) {
      touchStateRef.current = null;
    }
  };

  const stopTouchPropagation = (e: ReactTouchEvent<HTMLImageElement>) => {
    if (interactive) e.stopPropagation();
  };

  const handleWheel = (e: ReactWheelEvent<HTMLImageElement>) => {
    if (!interactive) return;
    const { x, y } = mapCoords(e.clientX, e.clientY);
    sendCmd({
      type: 'mouse',
      eventType: 'mouseWheel',
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!interactive || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      sendCmd({ type: 'text', text: e.key });
      return;
    }
    const modifiers =
      (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    sendCmd({
      type: 'key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers,
    });
  };

  const handleNavigateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    sendCmd({ type: 'navigate', url: trimmed });
  };

  const startResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDesktop) return;
      e.preventDefault();
      const parentEl = asideRef.current?.parentElement;
      if (!parentEl) return;
      const startRect = parentEl.getBoundingClientRect();
      setDraggingWidth(true);
      let latest = widthPct;
      const onMove = (ev: PointerEvent) => {
        const nextPct = ((startRect.right - ev.clientX) / Math.max(1, startRect.width)) * 100;
        latest = clampWidth(nextPct);
        setWidthPct(latest);
      };
      const onUp = () => {
        setDraggingWidth(false);
        saveWidth(latest);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [isDesktop, widthPct]
  );

  const handleStartClick = async () => {
    setBusyAction('start');
    try {
      await onStart();
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopClick = async () => {
    setBusyAction('stop');
    try {
      await onStop();
      setInteractive(false);
    } finally {
      setBusyAction(null);
    }
  };

  const targetWidthPx = Math.max(320, Math.round((parentWidth * widthPct) / 100));
  const countdown = formatCountdown(state, nowTick);

  const innerContent = (
    <>
        {/* Header */}
        <div className="relative flex shrink-0 flex-col gap-2.5 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]">
                <Globe className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[14px] font-semibold leading-tight text-[var(--cgpt-text)]">
                    Browser
                  </h2>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none ${
                      state.status === 'error'
                        ? 'border-rose-500/25 bg-rose-500/10 text-rose-400'
                        : state.agentActive
                          ? 'border-sky-500/25 bg-sky-500/10 text-sky-400'
                          : interactive && state.status === 'running'
                            ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-500'
                            : state.status === 'running' || state.status === 'starting'
                              ? 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]'
                              : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-muted)]'
                    }`}
                  >
                    {state.status === 'starting'
                      ? 'Starting…'
                      : state.status === 'error'
                        ? 'Error'
                        : state.agentActive
                          ? `Agent: ${state.currentTool?.replace(/^browser_/, '') || 'active'}`
                          : isLoading
                            ? 'Loading…'
                            : state.status === 'running'
                              ? interactive
                                ? 'You control'
                                : 'Live'
                              : 'Stopped'}
                  </span>
                  {countdown && (
                    <span
                      title="Idle shutdown countdown"
                      className="hidden shrink-0 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-[var(--cgpt-text-muted)] sm:inline-flex"
                    >
                      {countdown}
                    </span>
                  )}
                </div>
                <div className="truncate font-mono text-[11px] leading-snug text-[var(--cgpt-text-muted)]">
                  {state.status === 'running' && (state.url || urlInput)
                    ? state.url || urlInput
                    : 'Isolated Chromium session'}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {state.status === 'running' && (
                <>
                  <button
                    type="button"
                    onClick={() => setInteractive((v) => !v)}
                    className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium leading-none transition ${
                      interactive
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-500'
                        : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                    }`}
                    title={interactive ? 'Hand back control (read-only view)' : 'Take over browser input'}
                    aria-label={interactive ? 'Hand back control' : 'Take over browser input'}
                  >
                    <Hand className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden sm:inline">{interactive ? 'Hand back' : 'Take over'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleStopClick()}
                    aria-label="Stop browser container"
                    title="Stop browser container"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busyAction === 'stop' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5" />
                    )}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Browser panel"
                title="Close Browser panel"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {state.status === 'running' && (
            <form onSubmit={handleNavigateSubmit} className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canGoBack}
                onClick={() => sendCmd({ type: 'back' })}
                aria-label="Back"
                title="Back"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canGoForward}
                onClick={() => sendCmd({ type: 'forward' })}
                aria-label="Forward"
                title="Forward"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => sendCmd({ type: 'reload' })}
                aria-label="Reload"
                title="Reload"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
              >
                <RotateCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
              <input
                data-browser-url-input="1"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                readOnly={!interactive}
                placeholder="https://example.com"
                className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 font-mono text-[11.5px] text-[var(--cgpt-text)] placeholder:text-[var(--cgpt-text-muted)] outline-none transition focus:border-[var(--cgpt-text-secondary)] read-only:text-[var(--cgpt-text-secondary)]"
              />
            </form>
          )}
          {isLoading && state.status === 'running' && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[var(--cgpt-border)]">
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: '250%' }}
                transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
                className="h-full w-2/5 rounded-full bg-sky-400"
              />
            </div>
          )}
        </div>

        {/* Viewport */}
        <div
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className={`relative flex flex-1 items-center justify-center overflow-hidden outline-none ${
            state.status === 'running' ? 'bg-[#0d0d0d]' : 'bg-[var(--cgpt-bg)]'
          }`}
        >
          {state.status === 'stopped' && (
            <div className="flex max-w-xs flex-col items-center gap-3 px-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)]">
                <Globe className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--cgpt-text)]">
                  Browser is stopped
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--cgpt-text-muted)]">
                  Starts when the agent uses a browser tool. Stops automatically after{' '}
                  {state.idleTimeoutMinutes || 15} min idle.
                </p>
              </div>
              {state.error && (
                <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-400">
                  {state.error}
                </div>
              )}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleStartClick()}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3.5 text-xs font-medium leading-none text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busyAction === 'start' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>Launch Browser</span>
              </button>
            </div>
          )}

          {state.status === 'starting' && (
            <div className="flex flex-col items-center gap-3 px-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)]">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--cgpt-text)]">Starting browser…</h3>
                <p className="mt-1 text-xs text-[var(--cgpt-text-muted)]">
                  Launching isolated Chromium container.
                </p>
              </div>
            </div>
          )}

          {state.status === 'error' && (
            <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-rose-500/25 bg-rose-500/10 text-rose-400">
                <Globe className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--cgpt-text)]">
                  Browser failed to start
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--cgpt-text-muted)]">
                  {state.error || 'An unexpected error occurred while starting the browser container.'}
                </p>
              </div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleStartClick()}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3.5 text-xs font-medium leading-none text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busyAction === 'start' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCw className="h-3.5 w-3.5" />
                )}
                <span>Retry Launch</span>
              </button>
            </div>
          )}

          {state.status === 'running' && (
            <>
              {frameSrc ? (
                <img
                  ref={imgRef}
                  src={frameSrc}
                  alt="Browser viewport"
                  draggable={false}
                  tabIndex={0}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerCancel}
                  onTouchStart={stopTouchPropagation}
                  onTouchMove={stopTouchPropagation}
                  onTouchEnd={stopTouchPropagation}
                  onWheel={handleWheel}
                  onContextMenu={(e) => {
                    if (interactive) e.preventDefault();
                  }}
                  className={`max-h-full max-w-full select-none object-contain ${
                    interactive ? 'cursor-pointer touch-none' : 'cursor-default'
                  }`}
                />
              ) : (
                <div className="flex flex-col items-center gap-2.5 text-xs text-[var(--cgpt-text-secondary)]">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>
                    {wsStatus === 'connecting'
                      ? 'Connecting to live browser view…'
                      : 'Waiting for first frame…'}
                  </span>
                </div>
              )}
              {wsError && (
                <div className="absolute bottom-3 left-3 right-3 rounded-lg border border-rose-500/30 bg-[var(--cgpt-popover)]/95 px-3 py-2 text-[11px] text-rose-400 shadow-lg backdrop-blur-sm">
                  {wsError}
                </div>
              )}
            </>
          )}
        </div>
    </>
  );

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {innerContent}
      </div>
    );
  }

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
      style={{ willChange: isDesktop ? 'width, opacity' : 'transform, opacity' }}
      className="fixed inset-0 z-40 flex flex-row overflow-hidden border-l border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] md:static md:z-auto md:h-full md:min-w-0 md:shrink-0"
    >
      {/* Left-edge desktop resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Browser viewer"
        title="Drag to resize Browser viewer (double-click to reset)"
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
        {innerContent}
      </div>
    </motion.aside>
  );
}
