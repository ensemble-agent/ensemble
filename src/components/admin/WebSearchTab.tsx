import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Globe,
  KeyRound,
  Loader2,
  Play,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import type { SiteSettings, WebSearchProviderName } from '../../../shared/types';
import { adminTestWebSearch } from '../../lib/api';
import { ThemedSelect } from '../ThemedSelect';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_WARNING,
  AdminCheckbox,
  AdminSwitch,
} from './adminUi';

const ALL_PROVIDERS: WebSearchProviderName[] = [
  'firecrawl',
  'tavily',
  'parallel',
  'exa',
  'duckduckgo',
];

const PROVIDER_META: Record<
  WebSearchProviderName,
  { label: string; description: string; keyField?: keyof SiteSettings; hasKeyField?: keyof SiteSettings }
> = {
  firecrawl: {
    label: 'Firecrawl',
    description: 'Default web search provider (keyless or API key for higher limits)',
    keyField: 'webSearchFirecrawlApiKey',
    hasKeyField: 'webSearchHasFirecrawlApiKey',
  },
  tavily: {
    label: 'Tavily',
    description: 'Fast AI-oriented search (keyless header or API key)',
    keyField: 'webSearchTavilyApiKey',
    hasKeyField: 'webSearchHasTavilyApiKey',
  },
  parallel: {
    label: 'Parallel',
    description: 'Hosted search MCP fallback (keyless or Bearer API key)',
    keyField: 'webSearchParallelApiKey',
    hasKeyField: 'webSearchHasParallelApiKey',
  },
  exa: {
    label: 'Exa',
    description: 'Neural/semantic search MCP fallback (keyless or API key)',
    keyField: 'webSearchExaApiKey',
    hasKeyField: 'webSearchHasExaApiKey',
  },
  duckduckgo: {
    label: 'DuckDuckGo',
    description: 'Best-effort HTML/Lite fallback (no API key required)',
  },
};

const KEY_INPUT_META: Array<{
  id: 'firecrawl' | 'tavily' | 'parallel' | 'exa' | 'jina';
  label: string;
  hint: string;
  patchField: keyof SiteSettings;
  hasField: keyof SiteSettings;
}> = [
  {
    id: 'firecrawl',
    label: 'Firecrawl API Key',
    hint: 'Optional — raises Firecrawl search limits',
    patchField: 'webSearchFirecrawlApiKey',
    hasField: 'webSearchHasFirecrawlApiKey',
  },
  {
    id: 'tavily',
    label: 'Tavily API Key',
    hint: 'Optional — uses authenticated Tavily endpoint instead of keyless mode',
    patchField: 'webSearchTavilyApiKey',
    hasField: 'webSearchHasTavilyApiKey',
  },
  {
    id: 'parallel',
    label: 'Parallel API Key',
    hint: 'Optional — authenticated Parallel search MCP requests',
    patchField: 'webSearchParallelApiKey',
    hasField: 'webSearchHasParallelApiKey',
  },
  {
    id: 'exa',
    label: 'Exa API Key',
    hint: 'Optional — authenticated Exa search MCP requests',
    patchField: 'webSearchExaApiKey',
    hasField: 'webSearchHasExaApiKey',
  },
  {
    id: 'jina',
    label: 'Jina Reader API Key',
    hint: 'Optional — raises Jina Reader fallback limit (500 RPM vs 20 RPM keyless)',
    patchField: 'webSearchJinaApiKey',
    hasField: 'webSearchHasJinaApiKey',
  },
];

interface WebSearchTabProps {
  settings: SiteSettings;
  onSaveSettings: (patch: Partial<SiteSettings>) => Promise<void>;
}

export function WebSearchTab({ settings, onSaveSettings }: WebSearchTabProps) {
  const [saving, setSaving] = useState(false);
  const savePatch = async (patch: Partial<SiteSettings>) => {
    setSaving(true);
    try {
      await onSaveSettings(patch);
    } finally {
      setSaving(false);
    }
  };
  const [providerOrder, setProviderOrder] = useState<WebSearchProviderName[]>(() => {
    const enabled = settings.webSearchProviders ?? [];
    const rest = ALL_PROVIDERS.filter((p) => !enabled.includes(p));
    return [...enabled, ...rest];
  });
  const [enabledSet, setEnabledSet] = useState<Set<WebSearchProviderName>>(
    () => new Set(settings.webSearchProviders ?? ALL_PROVIDERS)
  );
  const [searchTimeoutMs, setSearchTimeoutMs] = useState(String(settings.webSearchTimeoutMs));
  const [directTimeoutMs, setDirectTimeoutMs] = useState(
    String(settings.webSearchScrapeDirectTimeoutMs)
  );
  const [readerTimeoutMs, setReaderTimeoutMs] = useState(
    String(settings.webSearchScrapeReaderTimeoutMs)
  );
  const [maxChars, setMaxChars] = useState(String(settings.webSearchScrapeMaxChars));
  const [rateLimit, setRateLimit] = useState(String(settings.webSearchRateLimitPerMinute));
  const [maxConcurrent, setMaxConcurrent] = useState(String(settings.webSearchMaxConcurrent));
  const [cacheTtl, setCacheTtl] = useState(String(settings.webSearchCacheTtlSeconds));
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});

  const [testMode, setTestMode] = useState<'search' | 'scrape'>('search');
  const [testQuery, setTestQuery] = useState('Ensemble Agent Client Protocol');
  const [testSearchProvider, setTestSearchProvider] = useState('auto');
  const [testUrl, setTestUrl] = useState('https://example.com');
  const [testScrapeProvider, setTestScrapeProvider] = useState('auto');
  const [testing, setTesting] = useState(false);
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    const enabled = settings.webSearchProviders ?? [];
    const rest = ALL_PROVIDERS.filter((p) => !enabled.includes(p));
    setProviderOrder([...enabled, ...rest]);
    setEnabledSet(new Set(enabled));
    setSearchTimeoutMs(String(settings.webSearchTimeoutMs));
    setDirectTimeoutMs(String(settings.webSearchScrapeDirectTimeoutMs));
    setReaderTimeoutMs(String(settings.webSearchScrapeReaderTimeoutMs));
    setMaxChars(String(settings.webSearchScrapeMaxChars));
    setRateLimit(String(settings.webSearchRateLimitPerMinute));
    setMaxConcurrent(String(settings.webSearchMaxConcurrent));
    setCacheTtl(String(settings.webSearchCacheTtlSeconds));
  }, [settings]);

  const orderedEnabledProviders = (order: WebSearchProviderName[], set: Set<WebSearchProviderName>) =>
    order.filter((p) => set.has(p));

  const toggleProvider = async (name: WebSearchProviderName) => {
    const nextSet = new Set(enabledSet);
    if (nextSet.has(name)) nextSet.delete(name);
    else nextSet.add(name);
    setEnabledSet(nextSet);
    await savePatch({
      webSearchProviders: orderedEnabledProviders(providerOrder, nextSet),
    });
  };

  const moveProvider = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= providerOrder.length) return;
    const nextOrder = [...providerOrder];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);
    setProviderOrder(nextOrder);
    if (enabledSet.has(moved)) {
      await savePatch({
        webSearchProviders: orderedEnabledProviders(nextOrder, enabledSet),
      });
    }
  };

  const savePolicies = async () => {
    await savePatch({
      webSearchTimeoutMs: Number(searchTimeoutMs),
      webSearchScrapeDirectTimeoutMs: Number(directTimeoutMs),
      webSearchScrapeReaderTimeoutMs: Number(readerTimeoutMs),
      webSearchScrapeMaxChars: Number(maxChars),
      webSearchRateLimitPerMinute: Number(rateLimit),
      webSearchMaxConcurrent: Number(maxConcurrent),
      webSearchCacheTtlSeconds: Number(cacheTtl),
    });
  };

  const saveKey = async (patchField: keyof SiteSettings, id: string) => {
    const value = (keyInputs[id] ?? '').trim();
    if (!value) return;
    await savePatch({ [patchField]: value } as Partial<SiteSettings>);
    setKeyInputs((prev) => ({ ...prev, [id]: '' }));
  };

  const clearKey = async (patchField: keyof SiteSettings, id: string) => {
    await savePatch({ [patchField]: '__CLEAR__' } as Partial<SiteSettings>);
    setKeyInputs((prev) => ({ ...prev, [id]: '' }));
  };

  const runTest = async () => {
    setTesting(true);
    setTestError(null);
    setTestOutput(null);
    try {
      const res =
        testMode === 'search'
          ? await adminTestWebSearch({
              mode: 'search',
              query: testQuery.trim(),
              provider: testSearchProvider,
              limit: 5,
            })
          : await adminTestWebSearch({
              mode: 'scrape',
              url: testUrl.trim(),
              provider: testScrapeProvider,
              maxChars: 2000,
            });
      setTestOutput(JSON.stringify(res.result, null, 2));
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test failed');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Global toggles */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Built-in Web Search &amp; Scrape
          </h3>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <AdminSwitch
            checked={settings.webSearchEnabled}
            onChange={(checked) => void savePatch({ webSearchEnabled: checked })}
            label="Enable Built-in Web Search & Scrape"
            description="Expose web_search and web_scrape tools to ACP sessions and Direct API models"
          />
          <AdminSwitch
            checked={settings.webSearchJinaFallbackEnabled}
            onChange={(checked) => void savePatch({ webSearchJinaFallbackEnabled: checked })}
            label="Enable Jina Reader Fallback"
            description="Send blocked/JS-shell/PDF URLs to r.jina.ai when direct fetch cannot read them"
          />
        </div>
        <AdminSwitch
          checked={settings.webSearchAllowPrivateUrls}
          onChange={(checked) => void savePatch({ webSearchAllowPrivateUrls: checked })}
          label="Allow Private / Local URL Scraping (SSRF Override)"
          description="Only enable if you trust all users and intentionally scrape intranet addresses"
        />
        {settings.webSearchAllowPrivateUrls && (
          <div className={ADMIN_WARNING}>
            Warning: Private and loopback URLs are currently allowed for web_scrape. This can expose
            internal LAN services or metadata endpoints to users.
          </div>
        )}
      </div>

      {/* Fallback provider chain */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Search Provider Fallback Chain
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
              Auto mode tries enabled providers from top to bottom until one returns results.
            </p>
          </div>
          <span className={ADMIN_BADGE.neutral}>
            {enabledSet.size} / {ALL_PROVIDERS.length} enabled
          </span>
        </div>

        <div className="space-y-2">
          {providerOrder.map((name, idx) => {
            const meta = PROVIDER_META[name];
            const isEnabled = enabledSet.has(name);
            const hasKey = meta.hasKeyField ? Boolean(settings[meta.hasKeyField]) : false;
            return (
              <div
                key={name}
                className="flex flex-col gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <div className="pt-0.5">
                    <AdminCheckbox
                      checked={isEnabled}
                      onChange={() => void toggleProvider(name)}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-[var(--cgpt-text)]">
                        {meta.label}
                      </span>
                      {meta.keyField ? (
                        <span className={hasKey ? ADMIN_BADGE.success : ADMIN_BADGE.neutral}>
                          {hasKey ? 'Key configured' : 'Keyless'}
                        </span>
                      ) : (
                        <span className={ADMIN_BADGE.neutral}>Keyless</span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                      {meta.description}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                  <button
                    type="button"
                    disabled={idx === 0 || saving}
                    onClick={() => void moveProvider(idx, -1)}
                    aria-label={`Move ${meta.label} up`}
                    className={ADMIN_BTN.icon}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === providerOrder.length - 1 || saving}
                    onClick={() => void moveProvider(idx, 1)}
                    aria-label={`Move ${meta.label} down`}
                    className={ADMIN_BTN.icon}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Quotas, timeouts & cache */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Limits, Timeouts &amp; Caching
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={() => void savePolicies()}
            className={ADMIN_BTN.primary}
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Limits
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Search Timeout (ms)
            <input
              type="number"
              min={500}
              max={180000}
              value={searchTimeoutMs}
              onChange={(e) => setSearchTimeoutMs(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Direct Scrape Timeout (ms)
            <input
              type="number"
              min={500}
              max={180000}
              value={directTimeoutMs}
              onChange={(e) => setDirectTimeoutMs(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Jina Reader Timeout (ms)
            <input
              type="number"
              min={500}
              max={180000}
              value={readerTimeoutMs}
              onChange={(e) => setReaderTimeoutMs(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Max Scrape Characters
            <input
              type="number"
              min={200}
              max={200000}
              value={maxChars}
              onChange={(e) => setMaxChars(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Rate Limit / User (req/min, 0 = ∞)
            <input
              type="number"
              min={0}
              max={600}
              value={rateLimit}
              onChange={(e) => setRateLimit(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Max Concurrent Requests
            <input
              type="number"
              min={1}
              max={32}
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Search Cache TTL (sec, 0 = off)
            <input
              type="number"
              min={0}
              max={86400}
              value={cacheTtl}
              onChange={(e) => setCacheTtl(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
        </div>
      </div>

      {/* Optional encrypted provider API keys */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
          <div>
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Optional Provider API Keys
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
              Encrypted at rest with AES-256-GCM and never returned to clients. Leave empty to use
              keyless mode.
            </p>
          </div>
        </div>
        <div className="space-y-2.5">
          {KEY_INPUT_META.map((entry) => {
            const configured = Boolean(settings[entry.hasField]);
            const draft = keyInputs[entry.id] ?? '';
            return (
              <div
                key={entry.id}
                className="flex flex-col gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--cgpt-text)]">
                      {entry.label}
                    </span>
                    <span className={configured ? ADMIN_BADGE.success : ADMIN_BADGE.neutral}>
                      {configured ? 'Configured' : 'Not set'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">{entry.hint}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2 sm:w-80">
                  <input
                    type="password"
                    autoComplete="off"
                    value={draft}
                    onChange={(e) =>
                      setKeyInputs((prev) => ({ ...prev, [entry.id]: e.target.value }))
                    }
                    placeholder={configured ? 'Enter new key to replace...' : 'Paste API key...'}
                    className={`${ADMIN_INPUT} min-w-0 flex-1 font-mono`}
                  />
                  <button
                    type="button"
                    disabled={saving || !draft.trim()}
                    onClick={() => void saveKey(entry.patchField, entry.id)}
                    className={ADMIN_BTN.secondary}
                  >
                    Save
                  </button>
                  {configured && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void clearKey(entry.patchField, entry.id)}
                      aria-label={`Clear ${entry.label}`}
                      className={ADMIN_BTN.iconDanger}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live test panel */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center gap-2">
          <Search className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">Test Saved Configuration</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-36">
            <ThemedSelect<'search' | 'scrape'>
              size="sm"
              value={testMode}
              onChange={(val) => {
                setTestMode(val);
                setTestError(null);
                setTestOutput(null);
              }}
              options={[
                { value: 'search', label: 'Web Search' },
                { value: 'scrape', label: 'Web Scrape' },
              ]}
            />
          </div>
          {testMode === 'search' ? (
            <>
              <input
                value={testQuery}
                onChange={(e) => setTestQuery(e.target.value)}
                placeholder="Search query..."
                className={`${ADMIN_INPUT} min-w-0 flex-1`}
              />
              <div className="w-40">
                <ThemedSelect
                  size="sm"
                  value={testSearchProvider}
                  onChange={setTestSearchProvider}
                  options={[
                    { value: 'auto', label: 'Auto (fallback)' },
                    ...ALL_PROVIDERS.map((p) => ({ value: p, label: PROVIDER_META[p].label })),
                  ]}
                />
              </div>
            </>
          ) : (
            <>
              <input
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="https://example.com"
                className={`${ADMIN_INPUT} min-w-0 flex-1 font-mono`}
              />
              <div className="w-40">
                <ThemedSelect
                  size="sm"
                  value={testScrapeProvider}
                  onChange={setTestScrapeProvider}
                  options={[
                    { value: 'auto', label: 'Auto (direct → Jina)' },
                    { value: 'direct', label: 'Direct only' },
                    { value: 'jina', label: 'Jina only' },
                  ]}
                />
              </div>
            </>
          )}
          <button
            type="button"
            disabled={testing || (testMode === 'search' ? !testQuery.trim() : !testUrl.trim())}
            onClick={() => void runTest()}
            className={ADMIN_BTN.primary}
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Run Test
          </button>
        </div>
        {testError && <div className="text-[11px] text-rose-400">{testError}</div>}
        {testOutput && (
          <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 font-mono text-[11px] text-[var(--cgpt-text)]">
            {testOutput}
          </pre>
        )}
      </div>
    </div>
  );
}
