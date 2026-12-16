import type { ModelEntry, ProviderAccount, ProviderConfig } from '../shared/types.js';
import { getSiteSettings, listProviderAccounts, upsertProviderAccount } from './db.js';

export function isRateLimitError(message: string): boolean {
  return /429|rate[_\s-]?limit|quota|too many requests|resource[_\s-]?exhausted|limit reached|overloaded/i.test(
    message
  );
}

export function parseResetTimeMs(message: string, fallbackMinutes = 60): number {
  const retrySecMatch = message.match(/retry[-_\s]?after[:\s]+(\d+)/i);
  if (retrySecMatch) {
    return Date.now() + Number(retrySecMatch[1]) * 1000;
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
  onDelayNotice?: (msg: string) => void
): Promise<ProviderAccount | null> {
  const resetAt = parseResetTimeMs(errorText, 60);
  upsertProviderAccount({
    id: failedAccount.id,
    providerId: failedAccount.providerId,
    label: failedAccount.label,
    status: 'rate_limited',
    rateLimitedUntil: resetAt,
    lastError: errorText.slice(0, 300),
  });

  const nextAccount = selectActiveAccount(provider.id);
  if (!nextAccount) return null;

  const settings = getSiteSettings();
  const delaySec = Math.max(
    0,
    provider.rateLimitSwitchDelaySeconds ?? settings.rateLimitSwitchDelaySeconds ?? 20
  );

  if (delaySec > 0) {
    onDelayNotice?.(
      `Account "${failedAccount.label}" hit a rate limit. Waiting ${delaySec}s before switching to "${nextAccount.label}" to avoid account suspension...`
    );
    await new Promise((resolve) => setTimeout(resolve, delaySec * 1000));
  }

  return nextAccount;
}
