import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';

interface StartupAnimationProps {
  onComplete: () => void;
}

const WORD = 'Ensemble';

// Exact canonical chevron paths from public/icon.svg (viewBox 0 0 64 64)
const CHEVRON_PATHS = [
  'M32 9 53 20.9v6.3L32 15.3 11 27.2v-6.3L32 9Z', // top
  'M32 21.8 53 33.7v6.3L32 28.1 11 40v-6.3l21-11.9Z', // middle
  'M32 34.7 53 46.6v6.3L32 41 11 52.9v-6.3l21-11.9Z', // bottom
] as const;

const CHEVRON_PIVOT_Y = [18.1, 30.9, 43.8] as const;

const CHEVRON_INTRO = [
  // Top blade plunges from above
  { x: 0, y: -34, rotate: -9, scale: 1.32, delay: 0.22 },
  // Middle blade slices in from the right
  { x: 46, y: -4, rotate: 14, scale: 0.72, delay: 0.11 },
  // Bottom blade whips in from below-left
  { x: -42, y: 26, rotate: -18, scale: 0.64, delay: 0.0 },
] as const;

// Total play time strictly under 2.0s (exit fade starts at 1.50s and finishes by ~1.76s)
const HOLD_END_MS = 1500;

/**
 * Fast (<2s), pure vector monochrome startup intro shown only on unauthenticated load.
 * Choreographed after the kinetic stacked-chevron Ensemble reveal and respects
 * `prefers-reduced-motion` automatically.
 */
export function StartupAnimation({ onComplete }: StartupAnimationProps) {
  const uid = useId().replace(/:/g, '');
  const completedRef = useRef(false);
  const wordWrapRef = useRef<HTMLDivElement>(null);
  const iconWrapRef = useRef<HTMLDivElement>(null);
  const [centerOffsetX, setCenterOffsetX] = useState(0);
  const [measured, setMeasured] = useState(false);

  const finish = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  };

  // Measure wordmark width once so the emblem starts at exact viewport center and
  // glides smoothly left into its final lockup position with GPU-only transforms.
  useLayoutEffect(() => {
    const iconEl = iconWrapRef.current;
    const wordEl = wordWrapRef.current;
    if (!iconEl || !wordEl) {
      setMeasured(true);
      return;
    }
    const rowEl = iconEl.parentElement;
    const rowStyle = rowEl ? window.getComputedStyle(rowEl) : null;
    const gapPx = rowStyle ? parseFloat(rowStyle.columnGap || rowStyle.gap || '0') || 0 : 0;
    const shift = (wordEl.getBoundingClientRect().width + gapPx) / 2;
    setCenterOffsetX(shift);
    setMeasured(true);
  }, []);

  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      finish();
      return;
    }

    const timer = window.setTimeout(finish, HOLD_END_MS);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        finish();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <motion.div
      role="presentation"
      onClick={finish}
      initial={{ opacity: 1 }}
      exit={{
        opacity: 0,
        scale: 1.018,
        transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
      }}
      className="fixed inset-0 z-50 flex cursor-pointer select-none items-center justify-center overflow-hidden bg-[var(--cgpt-bg)] px-6"
    >
      {/* Pure monochrome kinetic lockup — zero background grid, glow, or clutter */}
      <div
        className="relative flex items-center gap-3.5 sm:gap-5"
        style={{ opacity: measured ? 1 : 0 }}
      >
        {/* Squircle emblem starting dead-center and whipping left into lockup */}
        <motion.div
          ref={iconWrapRef}
          initial={false}
          animate={
            measured
              ? {
                  x: [centerOffsetX, centerOffsetX, 0],
                  scale: [1.18, 1.18, 1],
                  skewX: [0, 0, -6, 0],
                }
              : undefined
          }
          transition={{
            duration: 1.06,
            times: [0, 0.66, 1],
            ease: [0.22, 1, 0.36, 1],
            skewX: { duration: 1.08, times: [0, 0.66, 0.84, 1], ease: 'easeOut' },
          }}
          className="relative z-10 h-16 w-16 shrink-0 sm:h-20 sm:w-20"
        >
          {/* Crisp hairline impact shockwave ring on top chevron slam */}
          <motion.span
            aria-hidden="true"
            initial={{ scale: 0.65, opacity: 0 }}
            animate={{ scale: [0.65, 1.85], opacity: [0, 0.42, 0] }}
            transition={{
              delay: 0.28,
              duration: 0.46,
              times: [0, 0.18, 1],
              ease: [0.16, 1, 0.3, 1],
            }}
            className="pointer-events-none absolute inset-0 rounded-full border border-[var(--cgpt-text)]"
          />

          {/* Matte anodized graphite squircle card */}
          <motion.div
            initial={{ scale: 0.82, opacity: 0 }}
            animate={{ scale: [0.82, 1.03, 1], opacity: 1 }}
            transition={{
              delay: 0.46,
              duration: 0.32,
              times: [0, 0.62, 1],
              ease: [0.22, 1, 0.36, 1],
            }}
            className="absolute inset-0 overflow-hidden rounded-[25%] shadow-[0_18px_40px_-14px_rgba(0,0,0,0.48)]"
            style={{
              background: 'linear-gradient(148deg, #242428 0%, #151518 54%, #0d0d0f 100%)',
            }}
          >
            {/* Subtle top bevel highlight */}
            <div
              className="pointer-events-none absolute inset-0 rounded-[25%]"
              style={{
                background:
                  'radial-gradient(ellipse 130% 90% at 24% 8%, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0.03) 40%, rgba(255,255,255,0) 70%)',
              }}
            />

            {/* Diagonal monochrome specular sheen sweep */}
            <motion.div
              aria-hidden="true"
              initial={{ x: '-130%', opacity: 0 }}
              animate={{ x: ['-130%', '130%'], opacity: [0, 0.9, 0] }}
              transition={{
                delay: 0.56,
                duration: 0.42,
                ease: [0.4, 0, 0.2, 1],
              }}
              className="pointer-events-none absolute -inset-[40%]"
              style={{
                background:
                  'linear-gradient(112deg, rgba(255,255,255,0) 38%, rgba(255,255,255,0.16) 46%, rgba(255,255,255,0.46) 50%, rgba(255,255,255,0.12) 54%, rgba(255,255,255,0) 62%)',
              }}
            />
          </motion.div>

          {/* Crisp hairline rim after stroke chase closes */}
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.82 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.5, duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-0 rounded-[25%] border border-white/20"
          />

          {/* Opposing animated squircle stroke chase */}
          <svg
            aria-hidden="true"
            viewBox="0 0 68 68"
            className="pointer-events-none absolute -inset-[2px] h-[calc(100%+4px)] w-[calc(100%+4px)] overflow-visible"
          >
            <motion.rect
              x="2.5"
              y="2.5"
              width="63"
              height="63"
              rx="16"
              fill="none"
              stroke="var(--cgpt-text)"
              strokeWidth="1.2"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{
                pathLength: [0, 0.55],
                opacity: [0, 0.72, 0],
              }}
              transition={{
                delay: 0.34,
                duration: 0.36,
                times: [0, 0.72, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />
            <motion.rect
              x="2.5"
              y="2.5"
              width="63"
              height="63"
              rx="16"
              fill="none"
              stroke="var(--cgpt-text)"
              strokeWidth="1.2"
              initial={{ pathLength: 0, pathOffset: 1, opacity: 0 }}
              animate={{
                pathLength: [0, 0.55],
                pathOffset: [1, 0.45],
                opacity: [0, 0.45, 0],
              }}
              transition={{
                delay: 0.34,
                duration: 0.36,
                times: [0, 0.72, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          </svg>

          {/* Exact canonical Ensemble three-chevron mark in sculptural monochrome */}
          <svg
            aria-hidden="true"
            viewBox="0 0 64 64"
            className="relative z-10 h-full w-full overflow-visible"
          >
            <defs>
              <linearGradient
                id={`${uid}-m0`}
                x1="11"
                y1="9"
                x2="53"
                y2="28"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="55%" stopColor="#f4f4f5" />
                <stop offset="100%" stopColor="#d4d4d8" />
              </linearGradient>
              <linearGradient
                id={`${uid}-m1`}
                x1="11"
                y1="22"
                x2="53"
                y2="40"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#e4e4e7" />
                <stop offset="55%" stopColor="#cbcbd0" />
                <stop offset="100%" stopColor="#a8a8b0" />
              </linearGradient>
              <linearGradient
                id={`${uid}-m2`}
                x1="11"
                y1="35"
                x2="53"
                y2="53"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#c4c4ca" />
                <stop offset="55%" stopColor="#a1a1aa" />
                <stop offset="100%" stopColor="#7c7c85" />
              </linearGradient>
            </defs>

            {[2, 1, 0].map((idx) => {
              const cfg = CHEVRON_INTRO[idx];
              const fanY = idx === 0 ? -3.4 : idx === 2 ? 3.4 : 0;
              return (
                <motion.g
                  key={idx}
                  style={{
                    transformBox: 'view-box',
                    transformOrigin: `32px ${CHEVRON_PIVOT_Y[idx]}px`,
                  }}
                  initial={{
                    x: cfg.x,
                    y: cfg.y,
                    rotate: cfg.rotate,
                    scale: cfg.scale,
                    opacity: 0,
                  }}
                  animate={{
                    x: 0,
                    y: [cfg.y, 0, fanY, 0],
                    rotate: [cfg.rotate, 0, idx === 1 ? 4 : -4, 0],
                    scale: [cfg.scale, 1, 1, 1],
                    opacity: 1,
                  }}
                  transition={{
                    delay: cfg.delay,
                    duration: 0.56,
                    times: [0, 0.36, 0.68, 1],
                    ease: [0.22, 1, 0.36, 1],
                    x: { type: 'spring', stiffness: 460, damping: 28, delay: cfg.delay },
                    opacity: { duration: 0.14, delay: cfg.delay },
                  }}
                >
                  <path d={CHEVRON_PATHS[idx]} fill={`url(#${uid}-m${idx})`} />
                  {/* Crisp specular flash when each chevron locks into the stack */}
                  <motion.path
                    d={CHEVRON_PATHS[idx]}
                    fill="#ffffff"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: [0, 0.85, 0] }}
                    transition={{
                      delay: cfg.delay + 0.14,
                      duration: 0.22,
                      ease: 'easeOut',
                    }}
                  />
                </motion.g>
              );
            })}
          </svg>
        </motion.div>

        {/* Wordmark "Ensemble" revealed in staggered kinetic spring letters */}
        <div
          ref={wordWrapRef}
          className="relative overflow-hidden py-2 pr-3 pl-0.5"
        >
          <div className="flex items-baseline font-sans text-[2.65rem] leading-none font-semibold tracking-[-0.044em] whitespace-nowrap text-[var(--cgpt-text)] sm:text-[3.5rem]">
            {WORD.split('').map((ch, i) => (
              <motion.span
                key={`${ch}-${i}`}
                initial={{
                  y: 28,
                  x: 16 + i * 2.5,
                  skewX: i % 2 === 0 ? -12 : -8,
                  opacity: 0,
                }}
                animate={{
                  y: 0,
                  x: 0,
                  skewX: 0,
                  opacity: 1,
                }}
                transition={{
                  delay: 0.72 + i * 0.026,
                  type: 'spring',
                  stiffness: 430,
                  damping: 30,
                }}
                className="inline-block origin-bottom"
              >
                {ch}
              </motion.span>
            ))}
          </div>

          {/* Crisp neutral hairline underline drawing beneath wordmark */}
          <motion.span
            aria-hidden="true"
            initial={{ scaleX: 0, opacity: 0 }}
            animate={{ scaleX: 1, opacity: 0.52 }}
            transition={{
              delay: 0.84,
              duration: 0.42,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="mt-2 block h-[1.5px] w-full origin-left"
            style={{
              background:
                'linear-gradient(90deg, var(--cgpt-text) 0%, var(--cgpt-text-muted) 65%, transparent 100%)',
            }}
          />
        </div>
      </div>
    </motion.div>
  );
}
