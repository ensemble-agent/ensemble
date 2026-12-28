import { parseHTML } from 'linkedom';
import { callMcpTool } from './mcp-client.js';
import type { SearchProviderName, WebSearchConfig } from './types.js';
import {
  BROWSER_USER_AGENT,
  ProviderError,
  asArray,
  asRecord,
  asString,
  cleanInlineText,
  describeError,
  fetchOrThrow,
  readJson,
  truncate,
  unwrapDdgUrl,
  type RawResult,
} from './util.js';

export interface SearchContext {
  config: WebSearchConfig;
  signal: AbortSignal;
}

type SearchFn = (query: string, limit: number, ctx: SearchContext) => Promise<RawResult[]>;

const FIRECRAWL_SEARCH_URL = 'https://api.firecrawl.dev/v2/search';
const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const PARALLEL_MCP_URL = 'https://mcp.parallel.ai/mcp?tools=web_search';
const EXA_MCP_URL = 'https://mcp.exa.ai/mcp?tools=web_search_exa';
const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';
const DDG_LITE_URL = 'https://lite.duckduckgo.com/lite/';

function firstSnippet(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
    if (Array.isArray(candidate)) {
      const joined = candidate
        .filter((part): part is string => typeof part === 'string')
        .join('\n\n');
      if (joined.trim()) return joined;
    }
  }
  return '';
}

// 1. Firecrawl — keyless or FIRECRAWL_API_KEY
export async function searchFirecrawl(
  query: string,
  limit: number,
  { config, signal }: SearchContext
): Promise<RawResult[]> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.firecrawlApiKey) headers.Authorization = `Bearer ${config.firecrawlApiKey}`;

  const response = await fetchOrThrow(
    config,
    'Firecrawl',
    FIRECRAWL_SEARCH_URL,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query,
        limit,
        sources: ['web'],
        highlights: { maxCharacters: 400 },
      }),
    },
    signal
  );
  const payload = asRecord(await readJson<unknown>(response, 'Firecrawl'));
  if (payload.success === false) {
    throw new ProviderError(
      `Firecrawl error: ${asString(payload.error) ?? 'request was not successful'}`
    );
  }
  const data = payload.data;
  const web = Array.isArray(data) ? data : asArray(asRecord(data).web);
  return web.map((entry) => {
    const item = asRecord(entry);
    return {
      title: item.title,
      url: item.url,
      snippet: firstSnippet(item.description, item.snippet, item.highlights),
      publishedDate: item.publishedDate ?? item.date ?? item.datePublished,
    };
  });
}

// 2. Tavily — keyless via header, or TAVILY_API_KEY
export async function searchTavily(
  query: string,
  limit: number,
  { config, signal }: SearchContext
): Promise<RawResult[]> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.tavilyApiKey) {
    headers.Authorization = `Bearer ${config.tavilyApiKey}`;
  } else {
    headers['X-Tavily-Access-Mode'] = 'keyless';
  }

  const response = await fetchOrThrow(
    config,
    'Tavily',
    TAVILY_SEARCH_URL,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query,
        max_results: Math.min(limit, 20),
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
      }),
    },
    signal
  );
  const payload = asRecord(await readJson<unknown>(response, 'Tavily'));
  if (payload.results === undefined && (payload.error || payload.message)) {
    throw new ProviderError(
      `Tavily error: ${asString(payload.error) ?? asString(payload.message)}`
    );
  }
  return asArray(payload.results).map((entry) => {
    const item = asRecord(entry);
    return {
      title: item.title,
      url: item.url,
      snippet: firstSnippet(item.content, item.snippet),
      publishedDate: item.published_date ?? item.publishedDate,
    };
  });
}

// 3. Parallel MCP — keyless, or PARALLEL_API_KEY
/** Parallel prefers short keyword queries without quotes. */
export function toParallelQuery(query: string): string {
  const cleaned = query.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  return truncate(cleaned || query.trim(), 240);
}

export async function searchParallel(
  query: string,
  _limit: number,
  { config, signal }: SearchContext
): Promise<RawResult[]> {
  const headers: Record<string, string> = {};
  if (config.parallelApiKey) headers.Authorization = `Bearer ${config.parallelApiKey}`;

  const { text } = await callMcpTool({
    fetchImpl: config.fetchImpl,
    provider: 'Parallel',
    url: PARALLEL_MCP_URL,
    toolName: 'web_search',
    args: { objective: query, search_queries: [toParallelQuery(query)] },
    headers,
    signal,
  });

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new ProviderError(
      `Parallel returned unexpected tool output: ${truncate(cleanInlineText(text), 160)}`
    );
  }
  return asArray(asRecord(payload).results).map((entry) => {
    const item = asRecord(entry);
    return {
      title: item.title,
      url: item.url,
      snippet: firstSnippet(item.excerpts, item.content, item.snippet),
      publishedDate: item.publish_date ?? item.published_date ?? item.publishedDate,
    };
  });
}

// 4. Exa MCP — keyless, or EXA_API_KEY
/** Parse Exa's "Title: ... / URL: ... / Highlights: ..." text blocks. */
export function parseExaText(text: string): RawResult[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n\s*---\s*\n(?=\s*Title:)/);
  const results: RawResult[] = [];
  for (const block of blocks) {
    const urlMatch = block.match(/^URL:\s*(\S+)\s*$/m);
    if (!urlMatch?.[1]) continue;
    const titleMatch = block.match(/^Title:\s*(.+)$/m);
    const publishedMatch = block.match(/^Published:\s*(.+)$/m);
    const bodyMatch = block.match(/^(?:Highlights|Text|Summary|Content):\s*\n([\s\S]*)$/m);
    const snippet =
      bodyMatch?.[1] ?? block.replace(/^(Title|URL|Published|Author):.*\n?/gm, '').trim();
    results.push({
      title: titleMatch?.[1],
      url: urlMatch[1],
      snippet,
      publishedDate: publishedMatch?.[1],
    });
  }
  return results;
}

export async function searchExa(
  query: string,
  limit: number,
  { config, signal }: SearchContext
): Promise<RawResult[]> {
  const headers: Record<string, string> = {};
  if (config.exaApiKey) headers['x-api-key'] = config.exaApiKey;

  const { text } = await callMcpTool({
    fetchImpl: config.fetchImpl,
    provider: 'Exa',
    url: EXA_MCP_URL,
    toolName: 'web_search_exa',
    args: {
      query,
      objective:
        'Find the most relevant, authoritative pages for this search. Prefer primary sources and recent information when the query asks for current facts.',
      numResults: limit,
    },
    headers,
    signal,
  });
  return parseExaText(text);
}

// 5. DuckDuckGo HTML/Lite — keyless, unofficial, best-effort
export function isDuckDuckGoChallenge(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('anomaly-modal') ||
    lower.includes('challenge-form') ||
    lower.includes('bots use duckduckgo too') ||
    lower.includes('select all squares containing')
  );
}

/** Parse organic results from DuckDuckGo's HTML or Lite no-JS pages. */
export function parseDuckDuckGoHtml(html: string): RawResult[] {
  const { document } = parseHTML(html);
  const results: RawResult[] = [];

  for (const anchor of Array.from(document.querySelectorAll('a.result__a'))) {
    const container = anchor.closest('.result, .results_links, .web-result');
    if (container?.classList.contains('result--ad')) continue;
    const url = unwrapDdgUrl(anchor.getAttribute('href') ?? '');
    if (!url) continue;
    results.push({
      title: anchor.textContent ?? '',
      url,
      snippet: container?.querySelector('.result__snippet')?.textContent ?? '',
    });
  }
  if (results.length > 0) return results;

  for (const anchor of Array.from(document.querySelectorAll('a.result-link'))) {
    const url = unwrapDdgUrl(anchor.getAttribute('href') ?? '');
    if (!url) continue;
    const row = anchor.closest('tr');
    let snippet = row?.querySelector('.result-snippet')?.textContent ?? '';
    let next = row?.nextElementSibling;
    for (let hops = 0; !snippet && next && hops < 4; hops += 1, next = next.nextElementSibling) {
      if (next.querySelector('a.result-link')) break;
      snippet = next.querySelector('.result-snippet')?.textContent ?? '';
    }
    results.push({ title: anchor.textContent ?? '', url, snippet });
  }
  return results;
}

async function fetchDdgPage(
  config: WebSearchConfig,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<{ html: string; challenge: boolean; status: number }> {
  const response = await fetchOrThrow(config, 'DuckDuckGo', url, init, signal);
  const html = await response.text();
  const challenge = isDuckDuckGoChallenge(html);
  if (!response.ok && !challenge) {
    throw new ProviderError(
      `DuckDuckGo HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
      { status: response.status }
    );
  }
  return { html, challenge, status: response.status };
}

export async function searchDuckDuckGo(
  query: string,
  _limit: number,
  { config, signal }: SearchContext
): Promise<RawResult[]> {
  const problems: string[] = [];

  try {
    const page = await fetchDdgPage(
      config,
      DDG_HTML_URL,
      {
        method: 'POST',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://html.duckduckgo.com',
          Referer: 'https://html.duckduckgo.com/',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-User': '?1',
        },
        body: new URLSearchParams({ q: query, b: '' }).toString(),
      },
      signal
    );
    if (page.challenge) {
      problems.push(`HTML endpoint returned a bot challenge (HTTP ${page.status})`);
    } else {
      const results = parseDuckDuckGoHtml(page.html);
      if (results.length > 0) return results;
      problems.push('HTML endpoint returned no organic results');
    }
  } catch (error) {
    if (signal.aborted) throw error;
    problems.push(`HTML endpoint: ${describeError(error)}`);
  }

  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');

  try {
    const liteUrl = new URL(DDG_LITE_URL);
    liteUrl.searchParams.set('q', query);
    const page = await fetchDdgPage(
      config,
      liteUrl.toString(),
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://lite.duckduckgo.com/',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
        },
      },
      signal
    );
    if (page.challenge) {
      problems.push(`Lite endpoint returned a bot challenge (HTTP ${page.status})`);
    } else {
      const results = parseDuckDuckGoHtml(page.html);
      if (results.length > 0) return results;
      problems.push('Lite endpoint returned no organic results');
    }
  } catch (error) {
    if (signal.aborted) throw error;
    problems.push(`Lite endpoint: ${describeError(error)}`);
  }

  throw new ProviderError(`DuckDuckGo unavailable (${problems.join('; ')})`);
}

export const SEARCH_ADAPTERS: Record<SearchProviderName, SearchFn> = {
  firecrawl: searchFirecrawl,
  tavily: searchTavily,
  parallel: searchParallel,
  exa: searchExa,
  duckduckgo: searchDuckDuckGo,
};
