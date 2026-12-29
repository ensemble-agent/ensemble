import { motion } from 'framer-motion';
import { Check, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface DictationBarProps {
  active: boolean;
  transcribing: boolean;
  stream: MediaStream | null;
  onDiscard: () => void;
  onFinish: () => void;
}

const BAR_COUNT = 28;

export function DictationBar({
  active,
  transcribing,
  stream,
  onDiscard,
  onFinish,
}: DictationBarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (!active || transcribing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let freqData: Uint8Array<ArrayBuffer> | null = null;

    if (stream && typeof AudioContext !== 'undefined') {
      try {
        audioCtx = new AudioContext();
        const src = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.78;
        src.connect(analyser);
        freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      } catch {
        analyser = null;
      }
    }

    const draw = (timeMs: number) => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const barGap = 3;
      const totalGap = barGap * (BAR_COUNT - 1);
      const barW = Math.max(2, (w - totalGap) / BAR_COUNT);
      const centerY = h / 2;

      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
      }

      for (let i = 0; i < BAR_COUNT; i++) {
        let level: number;
        if (analyser && freqData) {
          const idx = Math.min(
            freqData.length - 1,
            Math.floor((i / BAR_COUNT) * (freqData.length * 0.75))
          );
          level = Math.max(0.12, freqData[idx] / 255);
        } else {
          // Smooth synthetic pulse when browser SpeechRecognition doesn't expose raw MediaStream
          const wave = Math.sin(timeMs * 0.007 + i * 0.45) * 0.5 + 0.5;
          const wave2 = Math.cos(timeMs * 0.004 - i * 0.28) * 0.5 + 0.5;
          level = 0.16 + wave * wave2 * 0.62;
        }
        const barH = Math.max(3, level * (h - 4));
        const x = i * (barW + barGap);
        const y = centerY - barH / 2;
        ctx.fillStyle = level > 0.55 ? 'rgba(244, 63, 94, 0.92)' : 'rgba(244, 63, 94, 0.55)';
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, barW / 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
      }
    };
  }, [active, transcribing, stream]);

  const mins = Math.floor(elapsedSec / 60);
  const secs = String(elapsedSec % 60).padStart(2, '0');

  return (
    <motion.div
      initial={{ opacity: 0, y: 4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 4, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 450, damping: 34 }}
      className="mx-1.5 mt-1.5 flex items-center justify-between gap-2.5 rounded-2xl border border-rose-500/25 bg-rose-500/[0.08] px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {transcribing ? (
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--cgpt-text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-rose-400" />
            <span>Transcribing audio…</span>
          </div>
        ) : (
          <>
            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-rose-500" />
            <span className="shrink-0 font-mono text-[11.5px] font-medium tabular-nums text-[var(--cgpt-text)]">
              {mins}:{secs}
            </span>
            <canvas
              ref={canvasRef}
              width={210}
              height={26}
              aria-label="Live microphone waveform"
              className="h-[26px] min-w-0 flex-1 max-w-[210px]"
            />
          </>
        )}
      </div>

      {!transcribing && (
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onDiscard}
            title="Discard recording"
            aria-label="Discard recording"
            className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-[11px] font-medium text-[var(--cgpt-text-secondary)] transition hover:border-rose-500/40 hover:text-rose-400"
          >
            <Trash2 className="h-3 w-3" />
            <span className="hidden sm:inline">Discard</span>
          </button>
          <button
            type="button"
            onClick={onFinish}
            title="Stop and insert text"
            aria-label="Stop and insert text"
            className="inline-flex h-7 items-center gap-1 rounded-full bg-rose-500 px-2.5 text-[11px] font-semibold text-white transition hover:bg-rose-400"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Done</span>
          </button>
        </div>
      )}
    </motion.div>
  );
}
