import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-web-search-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;
process.env.ENSEMBLE_SESSION_SECRET = 'test-web-search-secret-key-123456';

const {
  executeWebScrapeTool,
  executeWebSearchTool,
  finalizeResults,
  isDuckDuckGoChallenge,
  isPrivateAddress,
  parseDuckDuckGoHtml,
  parseExaText,
  resetWebSearchRuntimeStateForTests,
  scrapeWeb,
  searchWeb,
  toParallelQuery,
  unwrapDdgUrl,
} = await import('../dist/server/web-search/index.js');

const {
  createConversation,
  createUser,
  getSiteSettings,
  getWebSearchSecretsInternal,
  updateSiteSettings,
  upsertAgent,
  upsertModelEntry,
  upsertProvider,
} = await import('../dist/server/db.js');

const { createMcpSessionToken } = await import('../dist/server/auth.js');
const { handleEnsembleMcpHttp } = await import('../dist/server/ensemble-mcp.js');

test.after(() => {
  rmSync(tempDataDir, { recursive: true, force: true });
});

function makeConfig(overrides = {}) {
  return {
    fetchImpl: async () => new Response('not mocked', { status: 500 }),
    enabledProviders: ['firecrawl', 'tavily', 'parallel', 'exa', 'duckduckgo'],
    searchTimeoutMs: 5000,
    directTimeoutMs: 5000,
    readerTimeoutMs: 5000,
    scrapeMaxChars: 20_000,
    jinaFallbackEnabled: true,
    allowPrivateUrls: false,
    rateLimitPerMinute: 30,
    maxConcurrent: 6,
    cacheTtlSeconds: 300,
    ...overrides,
  };
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function cookieFromResponse(res) {
  const raw =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()[0]
      : res.headers.get('set-cookie');
  assert.ok(raw, 'expected Set-Cookie header');
  return raw.split(';')[0];
}

async function waitForServer(baseUrl, child, getLogs) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early (${child.exitCode}): ${getLogs()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/models`);
      if (res.status === 401 || res.status === 200) return;
    } catch {
      // retry until listening
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start in time: ${getLogs()}`);
}

test('searchWeb walks fallback chain, reports attempts, and respects enabled provider order', async () => {
  const calls = [];
  const config = makeConfig({
    enabledProviders: ['tavily', 'firecrawl', 'duckduckgo'],
    tavilyApiKey: 'tvly-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers });
      if (String(url).includes('tavily.com')) {
        return new Response(JSON.stringify({ error: 'rate limited' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).includes('firecrawl.dev')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              web: [
                {
                  title: 'Example Result',
                  url: 'https://example.com/a',
                  description: 'Hello <b>world</b>',
                },
                {
                  title: 'Duplicate',
                  url: 'https://example.com/a',
                  description: 'Should dedupe',
                },
                {
                  title: 'Second Result',
                  url: 'https://example.com/b',
                  highlights: ['First line', 'Second line'],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('unexpected', { status: 500 });
    },
  });

  const res = await searchWeb('hello world', config, { limit: 5 });
  assert.equal(res.provider, 'firecrawl');
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].snippet, 'Hello world');
  assert.equal(res.attempts.length, 2);
  assert.equal(res.attempts[0].provider, 'tavily');
  assert.equal(res.attempts[0].ok, false);
  assert.equal(res.attempts[1].provider, 'firecrawl');
  assert.equal(res.attempts[1].ok, true);
  assert.equal(calls[0].headers.Authorization, 'Bearer tvly-secret');

  // Forcing a disabled provider throws clearly.
  await assert.rejects(
    () => searchWeb('hello', config, { provider: 'exa' }),
    /disabled by an administrator/
  );
  // Error text must not leak API key.
  assert.doesNotMatch(res.attempts[0].error || '', /tvly-secret/);
});

test('search parsers handle Exa, DuckDuckGo HTML/Lite, Parallel queries, and URL unwrapping', () => {
  assert.equal(toParallelQuery('  "hello world"  test  '), 'hello world test');
  assert.equal(
    unwrapDdgUrl('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdoc'),
    'https://example.com/doc'
  );
  assert.equal(unwrapDdgUrl('https://duckduckgo.com/y.js?ad_domain=foo'), undefined);

  const exa = parseExaText(
    'Title: Doc One\nURL: https://example.com/1\nPublished: 2026-01-01\nHighlights:\nSnippet one\n---\nTitle: Doc Two\nURL: https://example.com/2\nText:\nSnippet two'
  );
  assert.equal(exa.length, 2);
  assert.equal(exa[0].title, 'Doc One');
  assert.equal(exa[1].snippet, 'Snippet two');

  const ddgHtml = `
    <div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
    <div class="result"><a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.org%2Fpage">Org Page</a><div class="result__snippet">Org snippet</div></div>
  `;
  const ddgResults = parseDuckDuckGoHtml(ddgHtml);
  assert.equal(ddgResults.length, 1);
  assert.equal(ddgResults[0].url, 'https://example.org/page');
  assert.equal(isDuckDuckGoChallenge('<html>anomaly-modal</html>'), true);

  const finalized = finalizeResults(
    [
      { title: 'Good', url: 'https://example.com', snippet: 'Ok' },
      { title: 'Bad Scheme', url: 'javascript:alert(1)', snippet: 'No' },
    ],
    5
  );
  assert.equal(finalized.length, 1);
});

test('scrapeWeb enforces SSRF guard across IPv4, IPv6, IPv4-mapped IPv6, local hosts, and redirects', async () => {
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('10.0.0.5'), true);
  assert.equal(isPrivateAddress('169.254.169.254'), true);
  assert.equal(isPrivateAddress('172.16.0.1'), true);
  assert.equal(isPrivateAddress('192.168.1.10'), true);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateAddress('::ffff:7f00:1'), true);
  assert.equal(isPrivateAddress('93.184.216.34'), false);

  const config = makeConfig();
  for (const blocked of [
    'http://localhost:3001/api/health',
    'http://service.internal/secret',
    'http://127.0.0.1:8080',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:3000/',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(() => scrapeWeb(blocked, config));
  }

  // Redirect to private IP is blocked without calling Jina.
  let jinaCalled = false;
  const redirectConfig = makeConfig({
    fetchImpl: async (url) => {
      if (String(url).includes('r.jina.ai')) {
        jinaCalled = true;
        return new Response('{}', { status: 200 });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1/secret' },
      });
    },
  });
  await assert.rejects(
    () => scrapeWeb('https://93.184.216.34/start', redirectConfig),
    /Blocked URL target/
  );
  assert.equal(jinaCalled, false);
});

test('scrapeWeb extracts HTML directly, falls back to Jina on blocks, and respects jinaFallbackEnabled=false', async () => {
  const html = `<!doctype html><html><head><title>Sample Article</title></head><body><article><h1>Hello World</h1><p>${'Readable content sentence. '.repeat(20)}</p></article></body></html>`;
  const directConfig = makeConfig({
    scrapeMaxChars: 250,
    fetchImpl: async () =>
      new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });
  const direct = await scrapeWeb('https://93.184.216.34/article', directConfig, { maxChars: 50_000 });
  assert.equal(direct.provider, 'direct');
  assert.equal(direct.contentType, 'markdown');
  assert.equal(direct.title, 'Sample Article');
  assert.equal(direct.truncated, true);
  assert.equal(direct.content.length, 250);

  // Blocked response falls back to Jina when enabled.
  const jinaFallbackConfig = makeConfig({
    jinaApiKey: 'jina-test-key',
    fetchImpl: async (url, init) => {
      if (String(url).includes('r.jina.ai')) {
        assert.equal(init?.headers.Authorization, 'Bearer jina-test-key');
        return new Response(
          JSON.stringify({
            data: { title: 'Recovered Title', content: 'Recovered markdown body' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Just a moment...', {
        status: 403,
        headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
      });
    },
  });
  const recovered = await scrapeWeb('https://93.184.216.34/protected', jinaFallbackConfig);
  assert.equal(recovered.provider, 'jina');
  assert.equal(recovered.title, 'Recovered Title');
  assert.match(recovered.fallbackReason || '', /403/);

  // When Jina fallback is disabled, 403 fails without calling r.jina.ai.
  let jinaHit = false;
  const noJinaConfig = makeConfig({
    jinaFallbackEnabled: false,
    fetchImpl: async (url) => {
      if (String(url).includes('r.jina.ai')) {
        jinaHit = true;
      }
      return new Response('Forbidden', { status: 403 });
    },
  });
  await assert.rejects(
    () => scrapeWeb('https://93.184.216.34/protected', noJinaConfig),
    /Jina Reader fallback is disabled/
  );
  assert.equal(jinaHit, false);

  // 404 never triggers Jina fallback.
  let jinaHit404 = false;
  const notFoundConfig = makeConfig({
    fetchImpl: async (url) => {
      if (String(url).includes('r.jina.ai')) jinaHit404 = true;
      return new Response('Missing', { status: 404 });
    },
  });
  await assert.rejects(
    () => scrapeWeb('https://93.184.216.34/missing', notFoundConfig),
    /HTTP 404/
  );
  assert.equal(jinaHit404, false);
});

test('scrapeWeb enforces streaming size cap even without Content-Length', async () => {
  let jinaCalled = false;
  const oversizedConfig = makeConfig({
    fetchImpl: async (url) => {
      if (String(url).includes('r.jina.ai')) {
        jinaCalled = true;
        return new Response(
          JSON.stringify({ data: { title: 'Big', content: 'Handled by reader' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      const chunk = new Uint8Array(1024 * 1024);
      let count = 0;
      const stream = new ReadableStream({
        pull(controller) {
          count += 1;
          controller.enqueue(chunk);
          if (count >= 7) controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    },
  });
  const res = await scrapeWeb('https://93.184.216.34/huge.txt', oversizedConfig);
  assert.equal(jinaCalled, true);
  assert.equal(res.provider, 'jina');
  assert.match(res.fallbackReason || '', /larger than 5 MB/);
});

test('executeWebSearchTool caches results and enforces per-user rate limit', async () => {
  resetWebSearchRuntimeStateForTests();
  let hits = 0;
  const config = makeConfig({
    rateLimitPerMinute: 2,
    cacheTtlSeconds: 60,
    fetchImpl: async () => {
      hits += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: { web: [{ title: 'Cached', url: 'https://example.com', description: 'Hi' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  });

  const first = await executeWebSearchTool({
    userId: 'user_rate_1',
    args: { query: 'cache test' },
    configOverride: config,
  });
  assert.equal(first.cached, undefined);
  assert.equal(hits, 1);

  const second = await executeWebSearchTool({
    userId: 'user_rate_1',
    args: { query: 'cache test' },
    configOverride: config,
  });
  assert.equal(second.cached, true);
  assert.equal(hits, 1);

  await assert.rejects(
    () =>
      executeWebSearchTool({
        userId: 'user_rate_1',
        args: { query: 'third call' },
        configOverride: config,
      }),
    /rate limit exceeded/
  );

  // Separate user is isolated.
  const other = await executeWebScrapeTool({
    userId: 'user_rate_2',
    args: { url: 'https://93.184.216.34/ok' },
    configOverride: makeConfig({
      rateLimitPerMinute: 2,
      fetchImpl: async () =>
        new Response('Plain readable body text', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
    }),
  });
  assert.equal(other.provider, 'direct');
});

test('DB encrypts web search API keys at rest and Ensemble MCP enforces web settings and agent toggle', async () => {
  updateSiteSettings({
    webSearchEnabled: true,
    webSearchFirecrawlApiKey: 'fc-secret-123',
    webSearchJinaApiKey: 'jina-secret-456',
    webSearchProviders: ['duckduckgo', 'firecrawl'],
    webSearchAllowPrivateUrls: false,
  });

  const settings = getSiteSettings();
  assert.equal(settings.webSearchHasFirecrawlApiKey, true);
  assert.equal(settings.webSearchHasJinaApiKey, true);
  assert.equal(settings.webSearchFirecrawlApiKey, undefined);
  assert.equal(settings.webSearchJinaApiKey, undefined);
  assert.deepEqual(settings.webSearchProviders, ['duckduckgo', 'firecrawl']);

  const secrets = getWebSearchSecretsInternal();
  assert.equal(secrets.firecrawlApiKey, 'fc-secret-123');
  assert.equal(secrets.jinaApiKey, 'jina-secret-456');

  updateSiteSettings({ webSearchFirecrawlApiKey: '__CLEAR__' });
  assert.equal(getSiteSettings().webSearchHasFirecrawlApiKey, false);
  assert.equal(getWebSearchSecretsInternal().firecrawlApiKey, '');

  // Verify Ensemble MCP tools/list respects agent.enabledTools.web and site setting.
  upsertProvider({
    id: 'prov_web_test',
    name: 'Web Test Provider',
    kind: 'openai-compatible',
    description: 'Test',
    baseUrl: 'http://127.0.0.1:9999/v1',
    enabled: true,
    autoScanModels: false,
    rateLimitSwitchDelaySeconds: 0,
  });
  upsertModelEntry({
    id: 'model_base',
    rawModelId: 'test-model',
    providerId: 'prov_web_test',
    displayName: 'Test Base Model',
    iconKey: 'openai',
    source: 'manual',
    enabled: true,
    accessScope: 'all',
  });
  const user = createUser({
    username: 'web_tester',
    email: 'web_tester@example.com',
    passwordHash: 'hash',
    role: 'user',
  });
  const agentNoWeb = upsertAgent({
    ownerUserId: user.id,
    isGlobal: false,
    name: 'No Web Agent',
    baseModelId: 'model_base',
    systemPrompt: 'test',
    enabledTools: {
      workspaceRead: true,
      workspaceWrite: true,
      terminal: true,
      ports: true,
      artifacts: true,
      web: false,
      mcpServerIds: null,
    },
  });
  const convNoWeb = createConversation({
    id: 'conv_no_web',
    userId: user.id,
    title: 'No Web Chat',
    modelEntryId: agentNoWeb.id,
    permissionPolicy: 'ask',
  });
  const convWithWeb = createConversation({
    id: 'conv_with_web',
    userId: user.id,
    title: 'Web Chat',
    modelEntryId: 'model_base',
    permissionPolicy: 'ask',
  });

  const callMcp = async (convId, body) => {
    const token = createMcpSessionToken(convId, user.id);
    let jsonPayload = null;
    const req = {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body,
    };
    const res = {
      status() {
        return this;
      },
      json(data) {
        jsonPayload = data;
      },
      end() {},
    };
    await handleEnsembleMcpHttp(req, res, () => {});
    return jsonPayload;
  };

  const withWebTools = await callMcp(convWithWeb.id, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
  });
  const toolNamesWithWeb = withWebTools.result.tools.map((t) => t.name);
  assert.ok(toolNamesWithWeb.includes('web_search'));
  assert.ok(toolNamesWithWeb.includes('web_scrape'));

  const noWebTools = await callMcp(convNoWeb.id, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  const toolNamesNoWeb = noWebTools.result.tools.map((t) => t.name);
  assert.ok(!toolNamesNoWeb.includes('web_search'));
  assert.ok(!toolNamesNoWeb.includes('web_scrape'));

  const blockedCall = await callMcp(convNoWeb.id, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'web_search', arguments: { query: 'hi' } },
  });
  assert.equal(blockedCall.result.isError, true);
  assert.match(blockedCall.result.content[0].text, /disabled for this agent/);

  updateSiteSettings({ webSearchEnabled: false });
  const disabledTools = await callMcp(convWithWeb.id, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/list',
  });
  assert.ok(!disabledTools.result.tools.map((t) => t.name).includes('web_search'));
});

test('admin web search settings and test endpoint enforce auth and validation', async () => {
  const serverDataDir = mkdtempSync(join(tmpdir(), 'ensemble-web-http-test-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = '';
  const child = spawn(process.execPath, [resolve('dist/server/index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      ENSEMBLE_DATA_DIR: serverDataDir,
      ENSEMBLE_DISABLE_DOCKER: '1',
      ENSEMBLE_SESSION_SECRET: 'test-web-http-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForServer(baseUrl, child, () => logs);
    const register = async (username) => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          email: `${username}@example.com`,
          password: 'password123',
        }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      return { cookie: cookieFromResponse(res), user: body.user };
    };

    const admin = await register('ws_admin');
    const regular = await register('ws_user');

    assert.equal(
      (
        await fetch(`${baseUrl}/api/admin/web-search/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'search', query: 'hi' }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/admin/web-search/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: regular.cookie },
          body: JSON.stringify({ mode: 'search', query: 'hi' }),
        })
      ).status,
      403
    );

    const badBool = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ webSearchAllowPrivateUrls: 'yes' }),
    });
    assert.equal(badBool.status, 400);

    const saveKeyRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({
        webSearchTavilyApiKey: 'tvly-http-secret',
        webSearchProviders: ['tavily', 'duckduckgo'],
      }),
    });
    assert.equal(saveKeyRes.status, 200);
    const savedBody = await saveKeyRes.json();
    assert.equal(savedBody.settings.webSearchHasTavilyApiKey, true);
    assert.equal(savedBody.settings.webSearchTavilyApiKey, undefined);
    assert.deepEqual(savedBody.settings.webSearchProviders, ['tavily', 'duckduckgo']);

    // SSRF block still works through admin scrape test endpoint when disabled.
    const ssrfRes = await fetch(`${baseUrl}/api/admin/web-search/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ mode: 'scrape', url: 'http://127.0.0.1:3001/api/health' }),
    });
    assert.equal(ssrfRes.status, 502);
    const ssrfBody = await ssrfRes.json();
    assert.match(ssrfBody.error, /Blocked URL target/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    rmSync(serverDataDir, { recursive: true, force: true });
  }
});
