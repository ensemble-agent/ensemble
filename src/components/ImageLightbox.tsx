import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Download,
  ExternalLink,
  FolderOpen,
  RotateCcw,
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

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.5;

export function ImageLightboxProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ImageLightboxItem | null>(null);
  const [zoom, setZoom] = useState(1);

  const openImage = useCallback((item: ImageLightboxItem) => {
    if (!item.src) return;
    setZoom(1);
    setActive(item);
  }, []);

  const closeImage = useCallback(() => {
    setActive(null);
    setZoom(1);
  }, []);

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
        setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, closeImage]);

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
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-black/40 px-3 py-2.5 sm:px-4">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-white/95 sm:text-sm">
                      {active.alt || displayName}
                    </div>
                    {active.alt && active.alt !== displayName && (
                      <div className="truncate text-[11px] text-white/60">{displayName}</div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))))
                      }
                      disabled={zoom <= MIN_ZOOM}
                      title="Zoom out (-)"
                      aria-label="Zoom out"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-40"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoom(1)}
                      title="Reset zoom (0)"
                      className="inline-flex h-8 min-w-[3.25rem] items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2 text-xs font-medium tabular-nums text-white transition hover:bg-white/20"
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))))
                      }
                      disabled={zoom >= MAX_ZOOM}
                      title="Zoom in (+)"
                      aria-label="Zoom in"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-40"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    {zoom !== 1 && (
                      <button
                        type="button"
                        onClick={() => setZoom(1)}
                        title="Reset zoom"
                        aria-label="Reset zoom"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {active.onOpenFile && (
                      <button
                        type="button"
                        onClick={() => {
                          const openFn = active.onOpenFile;
                          closeImage();
                          openFn?.();
                        }}
                        title="Open in Workspace Files"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-medium text-white transition hover:bg-white/20"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Open file</span>
                      </button>
                    )}
                    {canOpenInTab && (
                      <a
                        href={active.src}
                        target="_blank"
                        rel="noreferrer"
                        title="Open in new tab"
                        aria-label="Open in new tab"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <a
                      href={downloadHref}
                      download={displayName}
                      title="Download image"
                      aria-label="Download image"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-medium text-white transition hover:bg-white/20"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Download</span>
                    </a>
                    <button
                      type="button"
                      onClick={closeImage}
                      title="Close (Esc)"
                      aria-label="Close image preview"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition hover:bg-white/20"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div
                  className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-6"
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
                    onClick={(e) => {
                      e.stopPropagation();
                      setZoom((z) => (z > 1 ? 1 : 2));
                    }}
                    style={
                      zoom === 1
                        ? undefined
                        : {
                            width: `${zoom * 100}%`,
                            maxWidth: 'none',
                            maxHeight: 'none',
                          }
                    }
                    className={`select-none rounded-xl shadow-2xl transition-[width] duration-150 ${
                      zoom === 1
                        ? 'max-h-[calc(90dvh-56px)] max-w-[94vw] cursor-zoom-in object-contain'
                        : 'cursor-zoom-out object-contain'
                    }`}
                    draggable={false}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </ImageLightboxContext.Provider>
  );
}
