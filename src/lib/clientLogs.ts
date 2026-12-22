type ClientLogEntry = { level: 'warn' | 'error'; message: string; context?: string; ts: number };

const queue: ClientLogEntry[] = [];
let timer: number | undefined;

async function flush(): Promise<void> {
  timer = undefined;
  const entries = queue.splice(0, 20);
  if (entries.length === 0) return;
  try {
    await fetch('/api/client-logs', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'web', platform: navigator.platform, entries }),
    });
  } catch {
    // Offline: drop the batch rather than loop.
  }
  if (queue.length > 0) schedule();
}

function schedule(): void {
  timer ??= window.setTimeout(() => void flush(), 5_000);
}

export function reportClientLog(level: 'warn' | 'error', message: string, context?: string): void {
  if (queue.length >= 50) return;
  queue.push({
    level,
    message: message.slice(0, 2000),
    context: context?.slice(0, 4000),
    ts: Date.now(),
  });
  schedule();
}

export function installClientErrorReporting(): void {
  window.addEventListener('error', (event) => {
    reportClientLog('error', event.message || 'Script error', event.error?.stack);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    reportClientLog(
      'error',
      reason instanceof Error ? reason.message : String(reason),
      reason instanceof Error ? reason.stack : undefined
    );
  });
}
