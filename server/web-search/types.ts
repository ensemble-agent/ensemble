export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

/** Ordered auto fallback chain. Every provider works without an API key. */
export const SEARCH_PROVIDER_NAMES = [
  'firecrawl',
  'tavily',
  'parallel',
  'exa',
  'duckduckgo',
] as const;

export type SearchProviderName = (typeof SEARCH_PROVIDER_NAMES)[number];

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
}

export interface SearchAttempt {
  provider: SearchProviderName;
  ok: boolean;
  ms: number;
  resultCount?: number;
  error?: string;
}

export interface SearchResponse {
  query: string;
  provider: SearchProviderName;
  results: SearchResultItem[];
  attempts: SearchAttempt[];
  cached?: boolean;
}

export type ScrapeProvider = 'direct' | 'jina';
export type ScrapeContentType = 'markdown' | 'text' | 'json';

export interface ScrapeResponse {
  url: string;
  finalUrl: string;
  title: string;
  provider: ScrapeProvider;
  contentType: ScrapeContentType;
  content: string;
  truncated: boolean;
  totalChars: number;
  fallbackReason?: string;
}

export interface WebSearchConfig {
  fetchImpl: FetchLike;
  enabledProviders: SearchProviderName[];
  firecrawlApiKey?: string;
  tavilyApiKey?: string;
  parallelApiKey?: string;
  exaApiKey?: string;
  jinaApiKey?: string;
  searchTimeoutMs: number;
  directTimeoutMs: number;
  readerTimeoutMs: number;
  scrapeMaxChars: number;
  jinaFallbackEnabled: boolean;
  allowPrivateUrls: boolean;
  rateLimitPerMinute: number;
  maxConcurrent: number;
  cacheTtlSeconds: number;
  debug?: boolean;
}
