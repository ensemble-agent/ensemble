import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import type { ScrapeProvider, ScrapeResponse, WebSearchConfig } from './types.js';
import {
  API_USER_AGENT,
  BROWSER_USER_AGENT,
  ScrapeError,
  asRecord,
  asString,
  cleanInlineText,
  debugLog,
  describeError,
  truncate,
  withTimeout,
} from './util.js';

export const DEFAULT_MAX_CHARS = 20_000;
export const MIN_MAX_CHARS = 200;
export const MAX_MAX_CHARS = 200_000;

export const MAX_DIRECT_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MIN_DIRECT_TEXT_CHARS = 200;
const JINA_READER_URL = 'https://r.jina.ai/';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface ScrapeOptions {
  maxChars?: number;
  /** "auto" (default) tries direct then Jina (if enabled); force either path when needed. */
  provider?: 'auto' | ScrapeProvider;
  signal?: AbortSignal;
}

/** Internal signal: the direct path was blocked/unusable, so Jina may be tried if enabled. */
class DirectFallbackError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'DirectFallbackError';
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// URL validation + SSRF guard
// ---------------------------------------------------------------------------

export function clampMaxChars(value: number | undefined, cap = MAX_MAX_CHARS): number {
  const effectiveCap = Math.max(MIN_MAX_CHARS, Math.min(MAX_MAX_CHARS, Math.floor(cap)));
  if (value === undefined || !Number.isFinite(value)) {
    return Math.min(DEFAULT_MAX_CHARS, effectiveCap);
  }
  return Math.max(MIN_MAX_CHARS, Math.min(effectiveCap, Math.floor(value)));
}

export function validateTargetUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new ScrapeError('URL must not be empty.');
  if (trimmed.length > 2048) throw new ScrapeError('URL must not exceed 2048 characters.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ScrapeError(
      `Invalid URL ${JSON.stringify(trimmed)}: include the http:// or https:// scheme.`
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ScrapeError(
      `Unsupported URL scheme "${parsed.protocol}". Only http and https are allowed.`
    );
  }
  if (parsed.username || parsed.password) {
    throw new ScrapeError('URLs with embedded credentials are not supported.');
  }
  parsed.hash = '';
  return parsed;
}

const PRIVATE_RANGES = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv6');
}

/** True for loopback, private, link-local, CGNAT, documentation, multicast, and reserved IPs. */
export function isPrivateAddress(address: string): boolean {
  let ip = address.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);

  const family = isIP(ip);
  if (family === 4) return PRIVATE_RANGES.check(ip, 'ipv4');
  if (family !== 6) return false;

  // IPv4-mapped IPv6 in dotted form, e.g. ::ffff:127.0.0.1
  const dotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return PRIVATE_RANGES.check(dotted[1], 'ipv4');

  // IPv4-mapped IPv6 in hex form, e.g. ::ffff:7f00:1
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    const v4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
    return PRIVATE_RANGES.check(v4, 'ipv4');
  }
  return PRIVATE_RANGES.check(ip, 'ipv6');
}

/**
 * Reject localhost/private targets before any network request, including each
 * redirect hop. Domain names are resolved first and checked too. Admins may
 * enable `webSearchAllowPrivateUrls` in the Admin Panel only if trusted.
 */
export async function assertHostAllowed(hostname: string, config: WebSearchConfig): Promise<void> {
  if (config.allowPrivateUrls) return;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const block = (why: string): never => {
    throw new ScrapeError(
      `Blocked URL target: ${why}. Private/local scraping is disabled by administrator policy.`
    );
  };
  if (!host) block('empty hostname');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    block(`"${host}" is a local hostname`);
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) block(`"${host}" is a private or reserved IP address`);
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    // Let the fetch report the DNS failure, which may trigger Jina fallback if enabled.
    return;
  }
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    block(`"${host}" resolves to a private or reserved IP address`);
  }
}

// ---------------------------------------------------------------------------
// Bot-wall and JS-shell detection
// ---------------------------------------------------------------------------

const BLOCK_TITLE_PATTERNS: RegExp[] = [
  /^\s*just a moment\b/i,
  /^\s*attention required!?\s*\|\s*cloudflare\b/i,
  /^\s*access denied\b/i,
  /^\s*security check\b/i,
  /^\s*checking your browser\b/i,
  /^\s*verify you are human\b/i,
  /^\s*are you a robot\b/i,
  /^\s*bot verification\b/i,
  /^\s*captcha\b/i,
  /^\s*ddos-guard\b/i,
];

const BLOCK_BODY_MARKERS: string[] = [
  'cf_chl_opt',
  'cf-chl-',
  'window._cf_chl',
  '/cdn-cgi/challenge-platform/',
  'enable javascript and cookies to continue',
  'checking your browser before accessing',
  'bots use duckduckgo too',
  'anomaly-modal',
  'challenge-form',
  'select all squares containing',
  'captcha-delivery.com',
  'geo.captcha-delivery.com',
  'px-captcha',
  'ddos-guard',
  'please verify you are a human',
  'verify you are human',
  'please complete the security check',
];

export interface BlockSignal {
  status?: number;
  headers?: Headers;
  body?: string;
  title?: string;
}

/** Detect Cloudflare/CAPTCHA/bot-wall responses by header, title, or markup. */
export function detectBlockReason(signal: BlockSignal): string | undefined {
  if (signal.status !== undefined) {
    if (signal.status === 403) return 'HTTP 403 Forbidden';
    if (signal.status === 429) return 'HTTP 429 Too Many Requests';
    if (signal.status === 451) return 'HTTP 451 Unavailable For Legal Reasons';
    if (signal.status === 503) return 'HTTP 503 Service Unavailable';
    if (signal.status >= 520 && signal.status <= 526) {
      return `Cloudflare origin error (HTTP ${signal.status})`;
    }
  }
  const mitigated = signal.headers?.get('cf-mitigated');
  if (mitigated && /challenge/i.test(mitigated)) {
    return `Cloudflare challenge (cf-mitigated: ${mitigated})`;
  }
  const title = signal.title?.trim();
  if (title) {
    const pattern = BLOCK_TITLE_PATTERNS.find((candidate) => candidate.test(title));
    if (pattern) return `bot/CAPTCHA page titled ${JSON.stringify(truncate(title, 70))}`;
  }
  if (signal.body) {
    const lower = signal.body.slice(0, 250_000).toLowerCase();
    const marker = BLOCK_BODY_MARKERS.find((candidate) => lower.includes(candidate));
    if (marker) return `bot/CAPTCHA page (marker: ${marker})`;
  }
  return undefined;
}

const JS_SHELL_MARKERS: RegExp[] = [
  /<div[^>]+id=["'](?:root|app|__next|__nuxt|main-app)["']/i,
  /__NEXT_DATA__/i,
  /window\.__NUXT__/i,
  /\bng-version=/i,
  /data-reactroot/i,
  /<noscript[^>]*>[\s\S]{0,400}?(?:enable|requires?|need)[^<]{0,60}javascript/i,
];

/** A nearly empty page with SPA mount points or an "enable JavaScript" notice. */
export function looksLikeJsShell(html: string, extractedTextLength: number): boolean {
  if (extractedTextLength >= MIN_DIRECT_TEXT_CHARS) return false;
  return JS_SHELL_MARKERS.some((pattern) => pattern.test(html));
}

// ---------------------------------------------------------------------------
// HTML -> Markdown
// ---------------------------------------------------------------------------

function createTurndown(): TurndownService {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'canvas', 'template', 'form']);
  return turndown;
}

function normalizeMarkdown(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function withBaseElement(document: Document, url: string): void {
  try {
    const base = document.createElement('base');
    base.setAttribute('href', url);
    (document.head ?? document.documentElement)?.prepend(base);
  } catch {
    // Relative link resolution is best-effort.
  }
}

/** Extract readable article content with Readability, falling back to cleaned body HTML. */
export function extractHtmlToMarkdown(
  html: string,
  url: string
): { title: string; markdown: string } {
  const rawDoc = parseHTML(html).document;
  const documentTitle = cleanInlineText(rawDoc.querySelector('title')?.textContent ?? '');

  let articleTitle = '';
  let articleHtml = '';
  try {
    const readDoc = parseHTML(html).document;
    withBaseElement(readDoc as unknown as Document, url);
    const article = new Readability(readDoc as unknown as Document, {
      charThreshold: 120,
    }).parse();
    articleTitle = cleanInlineText(article?.title ?? '');
    articleHtml = article?.content?.trim() ?? '';
  } catch {
    articleHtml = '';
  }

  const turndown = createTurndown();
  let markdown = articleHtml ? normalizeMarkdown(turndown.turndown(articleHtml)) : '';

  if (markdown.length < 40) {
    try {
      const fallbackDoc = parseHTML(html).document;
      withBaseElement(fallbackDoc as unknown as Document, url);
      for (const element of Array.from(
        fallbackDoc.querySelectorAll(
          'script,style,noscript,svg,canvas,iframe,template,form,nav,footer,header,aside'
        )
      )) {
        element.remove();
      }
      markdown = normalizeMarkdown(turndown.turndown(fallbackDoc.body?.innerHTML ?? ''));
    } catch {
      markdown = normalizeMarkdown(cleanInlineText(html));
    }
  }

  return {
    title: articleTitle || documentTitle,
    markdown,
  };
}

// ---------------------------------------------------------------------------
// Direct fetch path
// ---------------------------------------------------------------------------

const DIRECT_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_USER_AGENT,
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,text/markdown;q=0.8,application/json;q=0.7,*/*;q=0.5',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
};

type DirectKind = 'html' | 'text' | 'json' | 'document' | 'binary' | 'unknown';

function classifyContentType(contentType: string): DirectKind {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return 'unknown';
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json';
  if (
    mime === 'application/pdf' ||
    mime === 'application/msword' ||
    mime === 'application/rtf' ||
    mime === 'application/epub+zip' ||
    mime.startsWith('application/vnd.ms-') ||
    mime.startsWith('application/vnd.openxmlformats-officedocument.') ||
    mime.startsWith('application/vnd.oasis.opendocument.')
  ) {
    return 'document';
  }
  if (
    mime.startsWith('text/') ||
    mime === 'application/xml' ||
    mime === 'application/rss+xml' ||
    mime === 'application/atom+xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript'
  ) {
    return 'text';
  }
  if (
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/') ||
    mime.startsWith('font/') ||
    mime === 'application/octet-stream' ||
    mime === 'application/zip' ||
    mime === 'application/gzip' ||
    mime === 'application/x-gzip' ||
    mime === 'application/x-tar'
  ) {
    return 'binary';
  }
  return 'unknown';
}

function decodeBody(buffer: Uint8Array, contentType: string): string {
  const charsetMatch = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.toLowerCase();
  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(buffer);
    } catch {
      // Unknown label: fall through to UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(buffer);
}

/** Stream body up to maxBytes so servers omitting/lying about Content-Length cannot OOM us. */
async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new DirectFallbackError(
        `direct response is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`
      );
    }
    return new Uint8Array(ab);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new DirectFallbackError(
          `direct response is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface DirectPage {
  title: string;
  content: string;
  contentType: 'markdown' | 'text' | 'json';
  finalUrl: string;
}

function sniffUnknownKind(contentType: string, text: string): DirectKind {
  const trimmed = text.trimStart().toLowerCase();
  if (
    contentType.split(';')[0]?.trim().toLowerCase() === 'application/json' ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {
      // Not JSON after all.
    }
  }
  if (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.includes('<body')
  ) {
    return 'html';
  }
  return text.includes('\u0000') ? 'binary' : 'text';
}

async function scrapeDirect(
  target: URL,
  maxChars: number,
  config: WebSearchConfig,
  signal: AbortSignal
): Promise<ScrapeResponse> {
  let current = target;
  let response: Response | undefined;

  for (let redirects = 0; ; redirects += 1) {
    await assertHostAllowed(current.hostname, config);
    try {
      response = await config.fetchImpl(current.toString(), {
        method: 'GET',
        headers: DIRECT_HEADERS,
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new DirectFallbackError(`direct request failed: ${describeError(error)}`);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        throw new ScrapeError(
          `Direct fetch got HTTP ${response.status} redirect without a Location header.`
        );
      }
      if (redirects >= MAX_REDIRECTS) {
        throw new ScrapeError(`Too many redirects (more than ${MAX_REDIRECTS}).`);
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new ScrapeError('Direct fetch redirected to an invalid URL.');
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new ScrapeError(
          `Direct fetch redirected to an unsupported scheme "${next.protocol}".`
        );
      }
      next.hash = '';
      current = next;
      continue;
    }
    break;
  }

  const finalUrl = current.toString();
  const status = response.status;
  const statusText = response.statusText ? ` ${response.statusText}` : '';

  const headerBlock = detectBlockReason({ status, headers: response.headers });
  if (headerBlock) {
    await response.body?.cancel().catch(() => undefined);
    throw new DirectFallbackError(`direct fetch blocked (${headerBlock})`);
  }

  if (status === 408 || (status >= 500 && status < 600)) {
    await response.body?.cancel().catch(() => undefined);
    throw new DirectFallbackError(`direct fetch got HTTP ${status}${statusText}`);
  }

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    const detail = cleanInlineText(errorBody);
    throw new ScrapeError(
      `Direct fetch returned HTTP ${status}${statusText}${detail ? `: ${truncate(detail, 180)}` : ''}.`
    );
  }

  if (status >= 300 && status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new ScrapeError(`Direct fetch returned an unexpected HTTP ${status}${statusText}.`);
  }

  const contentTypeHeader = response.headers.get('content-type') ?? '';
  const kind = classifyContentType(contentTypeHeader);

  if (kind === 'document') {
    await response.body?.cancel().catch(() => undefined);
    throw new DirectFallbackError(
      `content-type "${contentTypeHeader.split(';')[0]}" is a document that needs the reader`
    );
  }
  if (kind === 'binary') {
    await response.body?.cancel().catch(() => undefined);
    throw new ScrapeError(
      `Unsupported binary content-type "${contentTypeHeader.split(';')[0] || 'unknown'}": this tool extracts readable text, not media or archives.`
    );
  }

  const declaredLength = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_DIRECT_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new DirectFallbackError(
      `direct response is larger than ${Math.round(MAX_DIRECT_BYTES / (1024 * 1024))} MB`
    );
  }

  let buffer: Uint8Array;
  try {
    buffer = await readBodyWithLimit(response, MAX_DIRECT_BYTES);
  } catch (error) {
    if (error instanceof DirectFallbackError) throw error;
    if (signal.aborted) throw error;
    throw new DirectFallbackError(`reading direct response failed: ${describeError(error)}`);
  }

  const text = decodeBody(buffer, contentTypeHeader);
  const resolvedKind = kind === 'unknown' ? sniffUnknownKind(contentTypeHeader, text) : kind;
  if (resolvedKind === 'binary') {
    throw new ScrapeError(
      'Unsupported binary content-type: this tool extracts readable text, not media or archives.'
    );
  }

  let title = '';
  let content = '';
  let contentType: DirectPage['contentType'];

  if (resolvedKind === 'html') {
    const block = detectBlockReason({ body: text });
    if (block) throw new DirectFallbackError(`direct fetch blocked (${block})`);

    const extracted = extractHtmlToMarkdown(text, finalUrl);
    title = extracted.title;
    content = extracted.markdown;

    const titleBlock = title ? detectBlockReason({ title }) : undefined;
    if (titleBlock) throw new DirectFallbackError(`direct fetch blocked (${titleBlock})`);
    if (!content) {
      throw new DirectFallbackError(
        'direct fetch returned HTML with no readable content (likely JS-rendered or bot-protected)'
      );
    }
    if (looksLikeJsShell(text, content.length)) {
      throw new DirectFallbackError(
        'direct fetch returned an empty JavaScript app shell (page is likely client-rendered)'
      );
    }
    contentType = 'markdown';
  } else if (resolvedKind === 'json') {
    try {
      const parsed: unknown = JSON.parse(text);
      content = JSON.stringify(parsed, null, 2);
      contentType = 'json';
    } catch {
      throw new ScrapeError('Direct fetch returned invalid JSON.');
    }
  } else {
    content = text
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!content) {
      throw new DirectFallbackError('direct fetch returned an empty response body');
    }
    contentType = 'text';
  }

  const totalChars = content.length;
  const truncated = totalChars > maxChars;
  return {
    url: target.toString(),
    finalUrl,
    title,
    provider: 'direct',
    contentType,
    content: truncated ? content.slice(0, maxChars) : content,
    truncated,
    totalChars,
  };
}

// ---------------------------------------------------------------------------
// Jina Reader fallback path
// ---------------------------------------------------------------------------

interface JinaPayload {
  code?: number;
  status?: number;
  readableMessage?: string;
  message?: string;
  data?: {
    title?: string;
    content?: string;
    url?: string;
    finalUrl?: string;
    warning?: string;
    httpStatus?: number;
    httpStatusText?: string;
  };
}

function jinaHint(status: number | undefined): string {
  if (status === 429) {
    return ' Configure a Jina Reader API key in the Admin Panel for higher rate limits (500 RPM vs 20 RPM keyless).';
  }
  if (status === 401 || status === 403) {
    return ' Check the configured Jina Reader API key in the Admin Panel.';
  }
  return '';
}

async function scrapeViaJina(
  target: URL,
  maxChars: number,
  config: WebSearchConfig,
  signal: AbortSignal,
  fallbackReason: string | undefined
): Promise<ScrapeResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Respond-With': 'markdown',
    'User-Agent': API_USER_AGENT,
  };
  if (config.jinaApiKey) headers.Authorization = `Bearer ${config.jinaApiKey}`;

  let response: Response;
  try {
    response = await config.fetchImpl(JINA_READER_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: target.toString(), respondWith: 'markdown' }),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ScrapeError(`Jina Reader request failed: ${describeError(error)}`);
  }

  const rawBody = await response.text();
  if (!response.ok) {
    let detail = cleanInlineText(rawBody);
    let detailStatus = response.status;
    try {
      const parsed = asRecord(JSON.parse(rawBody));
      detail =
        asString(parsed.readableMessage) ??
        asString(parsed.message) ??
        asString(parsed.detail) ??
        asString(asRecord(parsed.error).message) ??
        detail;
      const bodyCode = typeof parsed.status === 'number' ? parsed.status : undefined;
      if (bodyCode && bodyCode >= 40000) detailStatus = Math.floor(bodyCode / 100);
    } catch {
      // Keep plain-text detail.
    }
    throw new ScrapeError(
      `Jina Reader failed with HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}: ${truncate(detail, 240)}.${jinaHint(detailStatus)}`
    );
  }

  let payload: JinaPayload;
  const trimmedBody = rawBody.trim();
  if (trimmedBody.startsWith('{')) {
    try {
      payload = JSON.parse(trimmedBody) as JinaPayload;
    } catch {
      throw new ScrapeError('Jina Reader returned malformed JSON.');
    }
  } else if (trimmedBody && !trimmedBody.startsWith('<')) {
    payload = { data: { content: trimmedBody } };
  } else {
    throw new ScrapeError(
      `Jina Reader returned an unexpected ${response.headers.get('content-type') || 'empty'} response.`
    );
  }

  const data = payload.data ?? {};
  const title = (data.title ?? '').trim();
  const content = normalizeMarkdown(data.content ?? '');

  if (!content) {
    const warning = data.warning ?? payload.readableMessage ?? payload.message ?? '';
    throw new ScrapeError(
      `Jina Reader returned no readable content${warning ? ` (${truncate(cleanInlineText(warning), 180)})` : ''}. The page may require a CAPTCHA, login, or a different URL.`
    );
  }

  const block = detectBlockReason({ title, body: content });
  if (block) {
    throw new ScrapeError(
      `Jina Reader could not bypass the site's bot protection (${block}). Try again later or use a different source.`
    );
  }

  const finalUrl = asString(data.finalUrl) ?? asString(data.url) ?? target.toString();
  const totalChars = content.length;
  const truncated = totalChars > maxChars;

  return {
    url: target.toString(),
    finalUrl,
    title,
    provider: 'jina',
    contentType: 'markdown',
    content: truncated ? content.slice(0, maxChars) : content,
    truncated,
    totalChars,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function scrapeWeb(
  rawUrl: string,
  config: WebSearchConfig,
  options: ScrapeOptions = {}
): Promise<ScrapeResponse> {
  const target = validateTargetUrl(rawUrl);
  const maxChars = clampMaxChars(options.maxChars, config.scrapeMaxChars);
  const provider = options.provider ?? 'auto';
  const parentSignal = options.signal;

  if (provider !== 'auto' && provider !== 'direct' && provider !== 'jina') {
    throw new ScrapeError(
      `Unknown scrape provider ${JSON.stringify(provider)}. Use auto, direct, or jina.`
    );
  }

  if (provider === 'jina' && !config.jinaFallbackEnabled) {
    throw new ScrapeError('Jina Reader fallback is disabled by an administrator.');
  }

  // Applies to every mode so a Jina request cannot be used to probe private/local hosts.
  await assertHostAllowed(target.hostname, config);

  if (provider === 'jina') {
    if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
    try {
      return await scrapeViaJina(
        target,
        maxChars,
        config,
        withTimeout(config.readerTimeoutMs, parentSignal),
        undefined
      );
    } catch (error) {
      if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
      throw error;
    }
  }

  if (provider === 'direct') {
    if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
    try {
      return await scrapeDirect(
        target,
        maxChars,
        config,
        withTimeout(config.directTimeoutMs, parentSignal)
      );
    } catch (error) {
      if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
      if (error instanceof ScrapeError) throw error;
      if (error instanceof DirectFallbackError) {
        throw new ScrapeError(
          `Direct fetch was blocked or unusable (${error.reason}).${config.jinaFallbackEnabled ? ' Use provider "auto" to allow the Jina Reader fallback.' : ''}`
        );
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new ScrapeError(
          `Direct fetch timed out after ${config.directTimeoutMs}ms.${config.jinaFallbackEnabled ? ' Use provider "auto" to allow the Jina Reader fallback.' : ''}`
        );
      }
      throw new ScrapeError(`Direct fetch failed: ${describeError(error)}`);
    }
  }

  // auto: direct first, then Jina Reader if enabled for blocked/unusable responses.
  let fallbackReason: string;
  try {
    return await scrapeDirect(
      target,
      maxChars,
      config,
      withTimeout(config.directTimeoutMs, parentSignal)
    );
  } catch (error) {
    if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
    if (error instanceof ScrapeError) throw error;
    if (error instanceof DirectFallbackError) {
      fallbackReason = error.reason;
    } else if (error instanceof Error && error.name === 'TimeoutError') {
      fallbackReason = `direct fetch timed out after ${config.directTimeoutMs}ms`;
    } else {
      fallbackReason = `direct fetch failed: ${describeError(error)}`;
    }
    if (!config.jinaFallbackEnabled) {
      throw new ScrapeError(
        `Direct fetch failed (${fallbackReason}). Jina Reader fallback is disabled by an administrator.`
      );
    }
    debugLog(config, `scrape direct failed (${fallbackReason}); falling back to Jina Reader`);
  }

  try {
    return await scrapeViaJina(
      target,
      maxChars,
      config,
      withTimeout(config.readerTimeoutMs, parentSignal),
      `direct failed: ${fallbackReason}`
    );
  } catch (error) {
    if (parentSignal?.aborted) throw new ScrapeError('Scrape was cancelled.');
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new ScrapeError(`Jina Reader timed out after ${config.readerTimeoutMs}ms.`);
    }
    throw error;
  }
}
