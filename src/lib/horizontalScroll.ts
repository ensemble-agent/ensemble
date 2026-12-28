import { useEffect, type RefObject } from 'react';

/**
 * Enables vertical mouse-wheel scrolling to scroll a horizontal container
 * (such as tab bars and breadcrumb strips) smoothly when it overflows.
 * Uses a non-passive listener so parent vertical scroll areas don't jump.
 */
export function useHorizontalWheelScroll<T extends HTMLElement>(
  ref: RefObject<T | null>,
  enabled = true
): void {
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (e.deltaY === 0) return;

      const prev = el.scrollLeft;
      el.scrollLeft += e.deltaY;
      if (el.scrollLeft !== prev) {
        e.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref, enabled]);
}
