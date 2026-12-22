import type { ModelEntry, ProviderAccount, ProviderConfig } from '../shared/types.js';
import { getSiteSettings, listProviderAccounts, upsertProviderAccount } from './db.js';
import { log } from './logger.js';

export function isRateLimitError(message: string): boolean {
  return /429|rate[_\s-]?limit|quota|too many requests|resource[_\s-]?exhausted|limit reached|usage limit|overloaded|resets in \d+\s*[hms]/i.test(
    message
  );
}

/**
 * Detects when an ACP agent streams a quota/rate-limit error as regular assistant text
 * and ends the turn normally instead of throwing a JSON-RPC error.
 */
export function isRateLimitResponseText(text: string, toolCallCount = 0): boolean {
  if (toolCallCount > 0) return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 600) return false;
  if (
    /^(?:⚠\uFE0F?\s*|⚠️\s*|error:\s*|\[error\]\s*)?(?:individual\s+quota\s+(?:reached|exceeded)|quota\s+(?:reached|exceeded)|rate[_\s-]?limit(?:ed)?(?:\s+reached|\s+exceeded)?|too\s+many\s+requests|resource[_\s-]?exhausted|usage\s+limit(?:\s+reached|\s+exceeded)?|you(?:'ve|\s+have)\s+reached\s+your\b.*\blimit\b|please\s+upgrade\s+your\s+subscription)/i.test(
      trimmed
    )
  ) {
    return true;
  }
  if ((/^⚠/.test(trimmed) || /resets?\s+in\s+\d+\s*[hms]/i.test(trimmed)) && isRateLimitError(trimmed)) {
    return true;
  }
  return false;
}

export function parseResetTimeMs(message: string, fallbackMinutes = 60): number {
  const retrySecMatch = message.match(/retry[-_\s]?after[:\s]+(\d+)/i);
  if (retrySecMatch) {
    return Date.now() + Number(retrySecMatch[1]) * 1000;
  }
  const resetsInMatch = message.match(
    /resets?\s+in\s+(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?)?)?\s*)?(?:(\d+)\s*s(?:ec(?:onds?)?)?)?/i
  );
  if (resetsInMatch && (resetsInMatch[1] || resetsInMatch[2] || resetsInMatch[3])) {
    const h = Number(resetsInMatch[1] || 0);
    const m = Number(resetsInMatch[2] || 0);
    const s = Number(resetsInMatch[3] || 0);
    const totalMs = (h * 3600 + m * 60 + s) * 1000;
    if (totalMs > 0) return Date.now() + totalMs;
  }
  const minMatch = message.match(/(\d+)\s*(?:min|minute|minutes)\b/i);
  if (minMatch) {
    return Date.now() + Number(minMatch[1]) * 60_000;
  }
  return Date.now() + fallbackMinutes * 60_000;
}

/** Restore accounts whose rate-limit window has elapsed back to active (so Account 1 regains priority). */
export function refreshExpiredRateLimits(providerId?: string): number {
  const now = Date.now();
  const accounts = listProviderAccounts(providerId, true);
  let restored = 0;

  for (const acc of accounts) {
    if (acc.status === 'rate_limited' && acc.rateLimitedUntil && acc.rateLimitedUntil <= now) {
      upsertProviderAccount({
        id: acc.id,
        providerId: acc.providerId,
        label: acc.label,
        status: 'active',
        rateLimitedUntil: null,
        lastError: null,
      });
      restored++;
    }
  }
  return restored;
}

export function selectActiveAccount(providerId: string): ProviderAccount | null {
  refreshExpiredRateLimits(providerId);
  const accounts = listProviderAccounts(providerId, true);
  const active = accounts.find((a) => a.status === 'active');
  if (active) return active;
  return null;
}

export function selectActiveAccountForModel(
  providerId: string,
  modelEntry?: ModelEntry | null
): ProviderAccount | null {
  refreshExpiredRateLimits(providerId);
  const accounts = listProviderAccounts(providerId, true);
  const active = accounts.filter((a) => a.status === 'active');
  if (active.length === 0) return null;

  if (modelEntry?.accountId) {
    const exact = active.find((a) => a.id === modelEntry.accountId);
    if (exact) return exact;
    const preferred = accounts.find((a) => a.id === modelEntry.accountId);
    if (preferred?.apiFormat) {
      const sameFormat = active.find(
        (a) => a.apiFormat === preferred.apiFormat && (a.baseUrl || a.apiKey || a.hasApiKey)
      );
      if (sameFormat) return sameFormat;
    }
  }

  // For non-builtin Ensemble models, prefer configured API endpoints (with baseUrl or apiKey) over the offline sandbox placeholder
  if (
    providerId === 'ensemble-sandbox' &&
    modelEntry &&
    modelEntry.rawModelId !== 'ensemble-sandbox-pro' &&
    modelEntry.rawModelId !== 'ensemble-sandbox-fast'
  ) {
    const apiAcc = active.find((a) => Boolean(a.baseUrl || a.apiKey || a.hasApiKey));
    if (apiAcc) return apiAcc;
  }

  return active[0] ?? null;
}

export function markAccountUsed(account: ProviderAccount): void {
  upsertProviderAccount({
    id: account.id,
    providerId: account.providerId,
    label: account.label,
    lastUsedAt: Date.now(),
  });
}

/**
 * Marks the failed account rate-limited, waits the admin-configured switch delay
 * (to avoid rapid switching / account suspension), and returns the next active backup account.
 */
export async function handleRateLimitAndRotate(
  provider: ProviderConfig,
  failedAccount: ProviderAccount,
  errorText: string,
  onDelayNotice?: (msg: string, progressPct: number, remainingSec: number) => void,
  modelEntry?: ModelEntry | null
): Promise<ProviderAccount | null> {
  const resetAt = parseResetTimeMs(errorText, 60);
  log('warn', 'accounts', 'Account rate limited', {
    providerId: failedAccount.providerId,
    accountId: failedAccount.id,
    resetAt: new Date(resetAt).toISOString(),
  });
  upsertProviderAccount({
    id: failedAccount.id,
    providerId: failedAccount.providerId,
    label: failedAccount.label,
    status: 'rate_limited',
    rateLimitedUntil: resetAt,
    lastError: errorText.slice(0, 300),
  });

  const nextAccount = modelEntry
    ? selectActiveAccountForModel(provider.id, modelEntry)
    : selectActiveAccount(provider.id);
  if (!nextAccount || nextAccount.id === failedAccount.id) return null;

  const settings = getSiteSettings();
  const delaySec = Math.max(
    0,
    provider.rateLimitSwitchDelaySeconds ?? settings.rateLimitSwitchDelaySeconds ?? 20
  );

  if (delaySec > 0) {
    const startMs = Date.now();
    const totalMs = delaySec * 1000;
    const emitTick = () => {
      const elapsedMs = Math.min(totalMs, Date.now() - startMs);
      const remainingSec = Math.max(0, Math.ceil((totalMs - elapsedMs) / 1000));
      const progressPct = Math.max(0, Math.min(100, Math.round((elapsedMs / totalMs) * 100)));
      const msg =
        remainingSec > 0
          ? `Switching to ${nextAccount.label} in ${remainingSec}s`
          : `Switching to ${nextAccount.label}...`;
      onDelayNotice?.(msg, progressPct, remainingSec);
      return elapsedMs >= totalMs;
    };

    if (!emitTick()) {
      await new Promise<void>((resolve) => {
        const tickInterval = Math.min(1000, Math.max(100, Math.floor(totalMs / 20)));
        const timer = setInterval(() => {
          if (emitTick()) {
            clearInterval(timer);
            resolve();
          }
        }, tickInterval);
      });
    }
  }

  return nextAccount;
}
