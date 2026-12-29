export interface ServerProfile {
  id: string;
  name: string;
  url: string;
  addedAt: number;
}

const STORAGE_KEY = 'ensemble_saved_servers';

export function normalizeServerUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin + (u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '');
  } catch {
    return null;
  }
}

export function getCurrentServerOrigin(): string {
  if (typeof window === 'undefined') return '';
  return window.location.origin;
}

export function loadServerProfiles(): ServerProfile[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ServerProfile =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.url === 'string'
    );
  } catch {
    return [];
  }
}

export function saveServerProfiles(profiles: ServerProfile[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // ignore storage failures
  }
}

export async function pingServerProfile(url: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = performance.now();
  try {
    const res = await fetch(`${url}/api/auth/status`, {
      method: 'GET',
      mode: 'cors',
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    return { ok: true, latencyMs };
  } catch {
    const latencyMs = Math.round(performance.now() - started);
    // Cross-origin servers without CORS headers still exist — report unreachable/CORS gracefully
    return { ok: false, latencyMs, error: 'Unreachable or CORS blocked' };
  }
}
