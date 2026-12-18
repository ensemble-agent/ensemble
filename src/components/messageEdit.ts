export const MIN_EDIT_TEXTAREA_HEIGHT = 88;
export const MAX_EDIT_TEXTAREA_HEIGHT = 360;

export interface EditTextareaMetrics {
  height: number;
  maxHeight: number;
  overflowY: 'auto' | 'hidden';
}

export function computeEditTextareaMetrics(
  scrollHeight: number,
  viewportHeight?: number
): EditTextareaMetrics {
  const viewportCap =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? Math.max(160, Math.floor(viewportHeight * 0.5))
      : MAX_EDIT_TEXTAREA_HEIGHT;
  const maxHeight = Math.min(MAX_EDIT_TEXTAREA_HEIGHT, viewportCap);
  const safeScroll = Number.isFinite(scrollHeight) ? Math.max(0, scrollHeight) : 0;
  const height = Math.max(MIN_EDIT_TEXTAREA_HEIGHT, Math.min(safeScroll, maxHeight));
  return {
    height,
    maxHeight,
    overflowY: safeScroll > maxHeight ? 'auto' : 'hidden',
  };
}
