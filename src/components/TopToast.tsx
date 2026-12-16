import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Info } from 'lucide-react';
import { subscribeToasts, type ToastPayload } from '../lib/toast';

export function TopToast() {
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return subscribeToasts((next) => {
      setToast(next);
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setToast((cur) => (cur?.id === next.id ? null : cur));
      }, 2600);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[95] flex justify-center px-4">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: -14, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            role="status"
            aria-live="polite"
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)]/95 px-3.5 py-1.5 text-xs font-medium text-[var(--cgpt-text)] shadow-xl shadow-black/25 backdrop-blur-md"
          >
            {toast.tone === 'info' ? (
              <Info className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            )}
            <span>{toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
