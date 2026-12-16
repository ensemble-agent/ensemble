export interface ToastPayload {
  id: number;
  message: string;
  tone?: 'success' | 'info';
}

type ToastListener = (toast: ToastPayload) => void;

const listeners = new Set<ToastListener>();
let nextToastId = 1;

/** Broadcast a lightweight confirmation toast to the top-level notification banner. */
export function notifySaved(message: string, tone: 'success' | 'info' = 'success'): void {
  const payload: ToastPayload = { id: nextToastId++, message, tone };
  for (const fn of listeners) {
    fn(payload);
  }
}

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
