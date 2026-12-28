import type { SearchResultItem, WebSearchConfig } from './types.js';

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:142.0) Gecko/20100101 Firefox/142.0';

export const API_USER_AGENT = 'ensemble-web-search/1.0';

export class ProviderError extends Error {
  status?: number;
  provider?: string;

  constructor(
    message: string,
    options: { status?: number; provider?: string; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ProviderError';
    this.status = options.status;
    this.provider = options.provider;
  }
}

/** Errors that should never trigger a Jina fallback (bad input, SSRF guard, unsupported media). */
export class ScrapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScrapeError';
  }
}

export function debugLog(config: WebSearchConfig, ...parts: unknown[]): void {
  if (!config.debug) return;
  console.debug('[web-search]', ...parts);
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return 'timed out';
    if (error.name === 'AbortError') return 'aborted';
    const cause = (error as { cause?: unknown }).cause;
    if (cause && typeof cause === 'object') {
      const c = cause as { code?: unknown; message?: unknown };
      const detail =
        typeof c.code === 'string' ? c.code : typeof c.message === 'string' ? c.message : '';
      if (error.message === 'fetch failed' && detail) return `fetch failed (${detail})`;
    }
    return error.message || error.name;
  }
  return String(error);
}

/** Combine an optional caller signal with a per-attempt timeout signal. */
export function withTimeout(ms: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export function truncate(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Strip tags/entities and collapse whitespace, for one-line snippets and titles. */
export function cleanInlineText(input: string): string {
  const withoutBlocks = input
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutBlocks).replace(/\s+/g, ' ').trim();
}

export function cleanSnippet(input: unknown, maxChars = 500): string {
  if (typeof input !== 'string') return '';
  return truncate(cleanInlineText(input), maxChars);
}

export function optionalDate(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || /^(n\/?a|unknown|null|none)$/i.test(trimmed)) return undefined;
  return trimmed;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function extractApiError(parsed: unknown, fallbackText: string): string {
  if (isRecord(parsed)) {
    const candidates = [parsed.error, parsed.message, parsed.detail, parsed.readableMessage];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
      if (isRecord(candidate)) {
        const nested =
          asString(candidate.message) ?? asString(candidate.detail) ?? asString(candidate.code);
        if (nested) return nested;
      }
    }
  }
  const text = cleanInlineText(fallbackText);
  return text || 'empty error response';
}

/**
 * Parse a JSON response and turn non-2xx or non-JSON replies into readable
 * ProviderErrors. Never includes request headers (and so never leaks keys).
 */
export async function readJson<T>(response: Response, provider: string): Promise<T> {
  const text = await response.text();
  let parsed: unknown;
  let parseOk = false;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
      parseOk = true;
    } catch {
      parseOk = false;
    }
  }

  if (!response.ok) {
    const reason = response.statusText ? ` ${response.statusText}` : '';
    const detail = extractApiError(parsed, text);
    throw new ProviderError(`${provider} HTTP ${response.status}${reason}: ${truncate(detail, 280)}`, {
      status: response.status,
      provider,
    });
  }
  if (!parseOk) {
    throw new ProviderError(
      `${provider} returned a non-JSON response (HTTP ${response.status}): ${truncate(cleanInlineText(text), 200)}`,
      { status: response.status, provider }
    );
  }
  return parsed as T;
}

export async function fetchOrThrow(
  config: WebSearchConfig,
  provider: string,
  url: string | URL,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  try {
    return await config.fetchImpl(url, { ...init, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ProviderError(`${provider} request failed: ${describeError(error)}`, {
      provider,
      cause: error,
    });
  }
}

const DDG_HOST_RE = /(^|\.)duckduckgo\.com$/i;

/** Unwrap DuckDuckGo /l/?uddg=... redirect links and drop ad links. */
export function unwrapDdgUrl(rawHref: string): string | undefined {
  const href = rawHref.trim();
  if (!href) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(href, 'https://duckduckgo.com/');
  } catch {
    return undefined;
  }
  if (parsed.pathname === '/y.js' || parsed.hostname === 'y.js') return undefined;
  if (DDG_HOST_RE.test(parsed.hostname)) {
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) {
      try {
        const target = new URL(uddg);
        return target.protocol === 'http:' || target.protocol === 'https:'
          ? target.toString()
          : undefined;
      } catch {
        return undefined;
      }
    }
    // Direct links to duckduckgo.com's own pages are navigation, not results.
    if (DDG_HOST_RE.test(parsed.hostname)) return undefined;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    ? parsed.toString()
    : undefined;
}

export interface RawResult {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
  publishedDate?: unknown;
}

/** Normalize, validate, dedupe, and limit provider results. */
export function finalizeResults(raw: RawResult[], limit: number): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rawUrl = asString(item.url);
    if (!rawUrl) continue;
    let normalized: string;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      normalized = parsed.toString();
    } catch {
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const title = cleanSnippet(item.title, 300) || normalized;
    const snippet = cleanSnippet(item.snippet, 500);
    const publishedDate = optionalDate(item.publishedDate);
    results.push({
      title,
      url: normalized,
      snippet,
      ...(publishedDate ? { publishedDate } : {}),
    });
    if (results.length >= limit) break;
  }
  return results;
}
