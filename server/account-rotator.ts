import type { ProviderAccount, ProviderConfig } from '../shared/types.js';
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
