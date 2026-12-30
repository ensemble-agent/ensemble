import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Download,
  ExternalLink,
  FolderOpen,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface ImageLightboxItem {
  src: string;
  alt?: string;
  filename?: string;
  downloadUrl?: string;
  onOpenFile?: () => void;
}

interface ImageLightboxContextValue {
  openImage: (item: ImageLightboxItem) => void;
  closeImage: () => void;
}

const ImageLightboxContext = createContext<ImageLightboxContextValue>({
  openImage: () => {},
  closeImage: () => {},
});

export function useImageLightbox(): ImageLightboxContextValue {
  return useContext(ImageLightboxContext);
}

function toDownloadUrl(src: string, explicit?: string): string {
  if (explicit) return explicit;
  if (!src.includes('/files/download?')) return src;
  try {
    const u = new URL(src, window.location.origin);
    u.searchParams.delete('inline');
    return `${u.pathname}${u.search}`;
  } catch {
    return src.replace(/[&?]inline=1(&|$)/, (_m, sep: string) => (sep === '&' ? '&' : ''));
  }
}

function deriveFilename(item: ImageLightboxItem): string {
  if (item.filename?.trim()) return item.filename.trim();
  const src = item.src;
  if (src.startsWith('data:image/svg+xml')) {
    return item.alt?.trim() ? `${item.alt.trim().replace(/[^a-zA-Z0-9._-]+/g, '-')}.svg` : 'image.svg';
  }
  if (src.startsWith('data:')) {
    const m = /^data:image\/([a-zA-Z0-9+.-]+);/.exec(src);
    const ext = m?.[1]?.replace('jpeg', 'jpg') || 'png';
    return item.alt?.trim() ? `${item.alt.trim().replace(/[^a-zA-Z0-9._-]+/g, '-')}.${ext}` : `image.${ext}`;
  }
  try {
    const u = new URL(src, window.location.origin);
    const pathParam = u.searchParams.get('path');
    if (pathParam) {
      const seg = pathParam.split('/').filter(Boolean).pop();
      if (seg) return seg;
    }
    const lastSeg = u.pathname.split('/').filter(Boolean).pop();
    if (lastSeg && lastSeg !== 'download') return decodeURIComponent(lastSeg);
  } catch {
    // fallback below
  }
  return item.alt?.trim() || 'image';
}

function isSvgSource(src: string): boolean {
  if (src.startsWith('data:image/svg+xml')) return true;
  const clean = src.split(/[?#]/)[0] || '';
  return /\.svg$/i.test(clean);
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
const TOOLBAR_ICON_BTN =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40';

function clampZoom(val: number): number {
  const stepped = Math.round(val / ZOOM_STEP) * ZOOM_STEP;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(stepped.toFixed(2))));
}

function computeFitSize(
  natW: number,
  natH: number,
  availW: number,
  availH: number,
  svg: boolean
): { width: number; height: number } {
  const safeAvailW = Math.max(120, availW);
  const safeAvailH = Math.max(120, availH);
  if (!Number.isFinite(natW) || !Number.isFinite(natH) || natW <= 0 || natH <= 0) {
    return {
      width: Math.min(safeAvailW, 800),
      height: Math.min(safeAvailH, 600),
    };
  }
  const maxScale = svg ? Math.max(1, Math.min(safeAvailW / natW, safeAvailH / natH, 8)) : 1;
  const scale = Math.min(safeAvailW / natW, safeAvailH / natH, maxScale);
  return {
    width: Math.max(1, Math.round(natW * scale)),
    height: Math.max(1, Math.round(natH * scale)),
  };
}

export function ImageLightboxProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ImageLightboxItem | null>(null);
  const [zoom, setZoom] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 640,
  });
  const [isDragging, setIsDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef(0);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const resetView = useCallback(() => {
    setZoom(1);
    const el = viewportRef.current;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
  }, []);

  const openImage = useCallback((item: ImageLightboxItem) => {
    if (!item.src) return;
    setZoom(1);
    setNaturalSize(null);
    setIsDragging(false);
    dragStateRef.current = null;
    wheelAccumRef.current = 0;
    setActive(item);
  }, []);

  const closeImage = useCallback(() => {
    setActive(null);
    setZoom(1);
    setNaturalSize(null);
    setIsDragging(false);
    dragStateRef.current = null;
  }, []);

  const stepZoom = useCallback((delta: number) => {
    setZoom((z) => clampZoom(z + delta));
  }, []);

  // Track available viewport dimensions for accurate 100% fit baseline.
  useEffect(() => {
    if (!active) return;
    const el = viewportRef.current;
    if (!el) return;

    const measure = () => {
      const style = window.getComputedStyle(el);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      setViewportSize({
        width: Math.max(120, el.clientWidth - padX),
        height: Math.max(120, el.clientHeight - padY),
      });
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

  // Wheel / Ctrl+wheel zoom handler (non-passive so scrolling zooms cleanly).
  useEffect(() => {
    if (!active) return;
    const el = viewportRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      // Always support wheel zoom directly (and Ctrl/Meta pinch-zoom on trackpads).
      const threshold = e.ctrlKey || e.metaKey ? 18 : 40;
      wheelAccumRef.current += e.deltaY;
      if (Math.abs(wheelAccumRef.current) >= threshold) {
        const direction = wheelAccumRef.current < 0 ? 1 : -1;
        wheelAccumRef.current = 0;
        setZoom((z) => clampZoom(z + direction * ZOOM_STEP));
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [active]);

  // Reset scroll origin cleanly whenever returning to fit/zoomed-out scale.
  useEffect(() => {
    if (zoom <= 1 && viewportRef.current) {
      viewportRef.current.scrollLeft = 0;
      viewportRef.current.scrollTop = 0;
    }
  }, [zoom]);

  useEffect(() => {
    if (!active) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeImage();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepZoom(ZOOM_STEP);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        stepZoom(-ZOOM_STEP);
      } else if (e.key === '0') {
        e.preventDefault();
        resetView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, closeImage, resetView, stepZoom]);

  const handleImageLoad = useCallback((e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  }, []);

  const fitSize = useMemo(() => {
    if (!active || !naturalSize) return null;
    return computeFitSize(
      naturalSize.width,
      naturalSize.height,
      viewportSize.width,
      viewportSize.height,
      isSvgSource(active.src)
    );
  }, [active, naturalSize, viewportSize.width, viewportSize.height]);

  const renderedWidth = fitSize ? Math.max(1, Math.round(fitSize.width * zoom)) : null;
  const renderedHeight = fitSize ? Math.max(1, Math.round(fitSize.height * zoom)) : null;

  const canPan = Boolean(
    zoom > 1 ||
      (renderedWidth !== null && renderedWidth > viewportSize.width) ||
      (renderedHeight !== null && renderedHeight > viewportSize.height)
  );

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLImageElement>) => {
      if (!canPan || e.button !== 0) return;
      const el = viewportRef.current;
      if (!el) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
      };
      setIsDragging(true);
    },
    [canPan]
  );

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLImageElement>) => {
    const ds = dragStateRef.current;
    const el = viewportRef.current;
    if (!ds || ds.pointerId !== e.pointerId || !el) return;
    el.scrollLeft = ds.scrollLeft - (e.clientX - ds.startX);
    el.scrollTop = ds.scrollTop - (e.clientY - ds.startY);
  }, []);

  const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLImageElement>) => {
    if (dragStateRef.current?.pointerId === e.pointerId) {
      dragStateRef.current = null;
      setIsDragging(false);
    }
  }, []);

  const value = useMemo(() => ({ openImage, closeImage }), [openImage, closeImage]);

  const downloadHref = active ? toDownloadUrl(active.src, active.downloadUrl) : '';
  const displayName = active ? deriveFilename(active) : '';
  const canOpenInTab = Boolean(active && !active.src.startsWith('data:'));

  return (
    <ImageLightboxContext.Provider value={value}>
      {children}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {active && (
              <motion.div
                key="image-lightbox-overlay"
                role="dialog"
                aria-modal="true"
                aria-label={active.alt || displayName || 'Image preview'}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-[120] flex flex-col bg-black/85 backdrop-blur-md"
                onClick={(e) => {
                  if (e.target === e.currentTarget) closeImage();
                }}
              >
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-black/45 px-3 py-2.5 sm:px-4">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-white/95 sm:text-sm">
                      {active.alt || displayName}
                    </div>
                    {active.alt && active.alt !== displayName && (
                      <div className="truncate text-[11px] text-white/60">{displayName}</div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {/* Zoom controls */}
                    <button
                      type="button"
                      onClick={() => stepZoom(-ZOOM_STEP)}
                      disabled={zoom <= MIN_ZOOM}
                      title="Zoom out (-)"
                      aria-label="Zoom out"
                      className={TOOLBAR_ICON_BTN}
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={resetView}
                      title="Reset zoom to 100% (0)"
                      aria-label={`Reset zoom to 100% (currently ${Math.round(zoom * 100)}%)`}
                      className="inline-flex h-8 min-w-[3.5rem] shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2 text-xs font-medium leading-none tabular-nums text-white transition hover:bg-white/20"
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => stepZoom(ZOOM_STEP)}
                      disabled={zoom >= MAX_ZOOM}
                      title="Zoom in (+)"
                      aria-label="Zoom in"
                      className={TOOLBAR_ICON_BTN}
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>

                    <div className="mx-1 h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />

                    {/* Action icon buttons */}
                    {active.onOpenFile && (
                      <button
                        type="button"
                        onClick={() => {
                          const openFn = active.onOpenFile;
                          closeImage();
                          openFn?.();
                        }}
                        title="Open in Workspace Files"
                        aria-label="Open in Workspace Files"
                        className={TOOLBAR_ICON_BTN}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canOpenInTab && (
                      <a
                        href={active.src}
                        target="_blank"
                        rel="noreferrer"
                        title="Open in new tab"
                        aria-label="Open in new tab"
                        className={TOOLBAR_ICON_BTN}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <a
                      href={downloadHref}
                      download={displayName}
                      title="Download image"
                      aria-label="Download image"
                      className={TOOLBAR_ICON_BTN}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={closeImage}
                      title="Close (Esc)"
                      aria-label="Close image preview"
                      className={TOOLBAR_ICON_BTN}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div
                  ref={viewportRef}
                  className="flex min-h-0 flex-1 overflow-auto p-4 sm:p-6"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) closeImage();
                  }}
                >
                  <div
                    className="m-auto flex shrink-0 items-center justify-center"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) closeImage();
                    }}
                  >
                    <motion.img
                      key={active.src}
                      src={active.src}
                      alt={active.alt || displayName}
                      initial={{ opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      onLoad={handleImageLoad}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (zoom !== 1) {
                          resetView();
                        } else {
                          setZoom(2);
                        }
                      }}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      onClick={(e) => e.stopPropagation()}
                      style={
                        renderedWidth !== null && renderedHeight !== null
                          ? {
                              width: `${renderedWidth}px`,
                              height: `${renderedHeight}px`,
                              maxWidth: 'none',
                              maxHeight: 'none',
                            }
                          : undefined
                      }
                      className={`select-none rounded-lg shadow-2xl ${
                        isDragging
                          ? 'cursor-grabbing'
                          : canPan
                            ? 'cursor-grab'
                            : 'cursor-zoom-in'
                      } ${isDragging ? '' : 'transition-[width,height] duration-150 ease-out'} ${
                        renderedWidth === null
                          ? 'max-h-[calc(90dvh-56px)] max-w-[94vw] object-contain'
                          : 'object-contain'
                      }`}
                      draggable={false}
                    />
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </ImageLightboxContext.Provider>
  );
}
