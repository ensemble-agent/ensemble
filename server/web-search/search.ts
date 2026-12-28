import { SEARCH_ADAPTERS } from './search-providers.js';
import {
  SEARCH_PROVIDER_NAMES,
  type SearchAttempt,
  type SearchProviderName,
  type SearchResponse,
  type WebSearchConfig,
} from './types.js';
import { debugLog, describeError, finalizeResults, withTimeout } from './util.js';

export const MAX_SEARCH_LIMIT = 20;
export const DEFAULT_SEARCH_LIMIT = 5;

export class SearchFailedError extends Error {
  readonly attempts: SearchAttempt[];
  readonly query: string;

  constructor(message: string, query: string, attempts: SearchAttempt[]) {
    super(message);
    this.name = 'SearchFailedError';
    this.query = query;
    this.attempts = attempts;
  }
}

export interface SearchOptions {
  /** "auto" (default) walks the configured fallback chain; a provider name forces only that provider. */
  provider?: 'auto' | SearchProviderName;
  limit?: number;
  signal?: AbortSignal;
}

export function isSearchProviderName(value: string): value is SearchProviderName {
  return (SEARCH_PROVIDER_NAMES as readonly string[]).includes(value);
}

export function normalizeSearchProviderList(raw: unknown): SearchProviderName[] {
  if (!Array.isArray(raw)) return [...SEARCH_PROVIDER_NAMES];
  const seen = new Set<SearchProviderName>();
  const valid: SearchProviderName[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && isSearchProviderName(item) && !seen.has(item)) {
      seen.add(item);
      valid.push(item);
    }
  }
  return valid;
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(limit)));
}

export async function searchWeb(
  rawQuery: string,
  config: WebSearchConfig,
  options: SearchOptions = {}
): Promise<SearchResponse> {
  const query = rawQuery.trim();
  if (!query) throw new Error('Search query must not be empty.');
  if (query.length > 500) throw new Error('Search query must not exceed 500 characters.');
  const limit = clampLimit(options.limit);
  const requestedProvider = options.provider ?? 'auto';
  const parentSignal = options.signal;

  if (requestedProvider !== 'auto' && !isSearchProviderName(requestedProvider)) {
    throw new Error(
      `Unknown search provider ${JSON.stringify(requestedProvider)}. Valid providers: auto, ${SEARCH_PROVIDER_NAMES.join(', ')}.`
    );
  }

  const enabledChain = normalizeSearchProviderList(config.enabledProviders);
  if (enabledChain.length === 0) {
    throw new Error('No web search providers are enabled in Admin settings.');
  }

  if (requestedProvider !== 'auto' && !enabledChain.includes(requestedProvider)) {
    throw new Error(
      `Search provider "${requestedProvider}" is disabled by an administrator.`
    );
  }

  const chain: readonly SearchProviderName[] =
    requestedProvider === 'auto' ? enabledChain : [requestedProvider];

  const attempts: SearchAttempt[] = [];
  let emptyProvider: SearchProviderName | undefined;

  for (const name of chain) {
    if (parentSignal?.aborted) throw new Error('Search was cancelled.');

    const signal = withTimeout(config.searchTimeoutMs, parentSignal);
    const started = Date.now();
    try {
      const raw = await SEARCH_ADAPTERS[name](query, limit, { config, signal });
      const results = finalizeResults(raw, limit);
      const ms = Date.now() - started;
      attempts.push({ provider: name, ok: true, ms, resultCount: results.length });
      debugLog(config, `search via ${name}: ${results.length} result(s) in ${ms}ms`);
      if (results.length > 0) {
        return { query, provider: name, results, attempts };
      }
      if (!emptyProvider) emptyProvider = name;
    } catch (error) {
      const ms = Date.now() - started;
      if (parentSignal?.aborted) throw new Error('Search was cancelled.');
      const message =
        error instanceof Error && error.name === 'TimeoutError'
          ? `timed out after ${config.searchTimeoutMs}ms`
          : describeError(error);
      attempts.push({ provider: name, ok: false, ms, error: message });
      debugLog(config, `search via ${name} failed in ${ms}ms: ${message}`);
    }
  }

  if (emptyProvider) {
    return { query, provider: emptyProvider, results: [], attempts };
  }

  const summary = attempts
    .map((attempt) => `${attempt.provider}: ${attempt.error ?? 'unknown error'}`)
    .join('; ');
  throw new SearchFailedError(
    `All search providers failed for ${JSON.stringify(query)}. ${summary}`,
    query,
    attempts
  );
}
