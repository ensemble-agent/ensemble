export type NotificationEvent = 'response' | 'error' | 'permission';

export type NotificationEventPrefs = Record<NotificationEvent, boolean>;

export const DEFAULT_NOTIFICATION_EVENTS: NotificationEventPrefs = {
  response: true,
  error: true,
  permission: true,
};

const storageKey = (userId: string) => `ensemble.notificationEvents.${userId}`;

export function loadNotificationEvents(userId: string): NotificationEventPrefs {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    return { ...DEFAULT_NOTIFICATION_EVENTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return DEFAULT_NOTIFICATION_EVENTS;
  }
}

export function saveNotificationEvents(userId: string, prefs: NotificationEventPrefs): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

// Android browsers only allow notifications through a service worker registration.
function registerWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);
  return navigator.serviceWorker.register('/sw.js').catch(() => null);
}

export function requestNotificationPermission(): void {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'default') {
    void Promise.resolve(Notification.requestPermission())
      .then(registerWorker)
      .catch(() => {});
  } else if (Notification.permission === 'granted') {
    void registerWorker();
  }
}

export async function showSystemNotification(opts: {
  title: string;
  body: string;
  conversationId: string;
}): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const options = {
    body: opts.body,
    tag: `ensemble-chat-${opts.conversationId}`,
    data: { conversationId: opts.conversationId },
  };
  try {
    const registration = await registerWorker();
    if (registration?.active) {
      await registration.showNotification(opts.title, options);
      return;
    }
    const notification = new Notification(opts.title, options);
    notification.onclick = () => {
      window.focus();
      window.dispatchEvent(
        new CustomEvent('ensemble:open-chat', { detail: opts.conversationId })
      );
      notification.close();
    };
  } catch {
    // Unsupported in this browser.
  }
}

export function onNotificationOpenChat(handler: (conversationId: string) => void): () => void {
  const fromWindow = (event: Event) => handler((event as CustomEvent<string>).detail);
  const fromWorker = (event: MessageEvent) => {
    if (event.data?.type === 'ensemble:open-chat') handler(String(event.data.conversationId));
  };
  window.addEventListener('ensemble:open-chat', fromWindow);
  navigator.serviceWorker?.addEventListener('message', fromWorker);
  return () => {
    window.removeEventListener('ensemble:open-chat', fromWindow);
    navigator.serviceWorker?.removeEventListener('message', fromWorker);
  };
}
