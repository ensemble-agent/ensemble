import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-browser-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;
process.env.ENSEMBLE_DISABLE_DOCKER = '1';
process.env.ENSEMBLE_SESSION_SECRET = 'test-browser-secret-key-123456';

const {
  ensureBrowserBootstrapScript,
  isBlockedBrowserHostname,
  isPrivateIpAddress,
} = await import('../dist/server/browser/bootstrap.js');

const {
  PLAYWRIGHT_STATIC_TOOLS,
  buildBrowserContainerName,
  browserManager,
  filterAllowedBrowserTools,
  listBrowserToolsForModel,
} = await import('../dist/server/browser/manager.js');

const {
  createConversation,
  createUser,
  getSiteSettings,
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

test('browser egress helpers block private/local IPs and bootstrap script is generated cleanly', () => {
  assert.equal(isPrivateIpAddress('127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('10.0.0.115'), true);
  assert.equal(isPrivateIpAddress('169.254.169.254'), true);
  assert.equal(isPrivateIpAddress('172.17.0.1'), true);
  assert.equal(isPrivateIpAddress('192.168.1.1'), true);
  assert.equal(isPrivateIpAddress('::1'), true);
  assert.equal(isPrivateIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('::ffff:7f00:1'), true);
  assert.equal(isPrivateIpAddress('93.184.216.34'), false);

  assert.equal(isBlockedBrowserHostname('localhost'), true);
  assert.equal(isBlockedBrowserHostname('foo.internal'), true);
  assert.equal(isBlockedBrowserHostname('service.local'), true);
  assert.equal(isBlockedBrowserHostname('example.com'), false);

  const scriptPath = ensureBrowserBootstrapScript();
  assert.equal(existsSync(scriptPath), true);
  const src = readFileSync(scriptPath, 'utf8');
  assert.match(src, /--cdp-endpoint/);
  assert.match(src, /--shared-browser-context/);
  assert.match(src, /--proxy-bypass-list=<-loopback>/);

  assert.equal(buildBrowserContainerName('conv_ABC/123'), 'ensemble-browser-conv_abc-123');
});

test('browser tools filter browser_run_code_unsafe by default and obey DB settings + agent toggle', async () => {
  const defaults = getSiteSettings();
  assert.equal(defaults.browserEnabled, true);
  assert.equal(defaults.browserIdleTimeoutMinutes, 15);
  assert.equal(defaults.browserAllowUnsafeCode, false);
  assert.equal(defaults.browserAllowPrivateUrls, false);

  const defaultTools = filterAllowedBrowserTools(PLAYWRIGHT_STATIC_TOOLS, false);
  assert.ok(defaultTools.some((t) => t.name === 'browser_navigate'));
  assert.ok(!defaultTools.some((t) => t.name === 'browser_run_code_unsafe'));

  const unsafeTools = filterAllowedBrowserTools(PLAYWRIGHT_STATIC_TOOLS, true);
  assert.ok(unsafeTools.some((t) => t.name === 'browser_run_code_unsafe'));

  assert.ok(!listBrowserToolsForModel().some((t) => t.name === 'browser_run_code_unsafe'));

  upsertProvider({
    id: 'prov_browser_test',
    name: 'Browser Test Provider',
    kind: 'openai-compatible',
    description: 'Test',
    baseUrl: 'http://127.0.0.1:9999/v1',
    enabled: true,
    autoScanModels: false,
    rateLimitSwitchDelaySeconds: 0,
  });
  upsertModelEntry({
    id: 'model_browser_base',
    rawModelId: 'test-model',
    providerId: 'prov_browser_test',
    displayName: 'Test Base Model',
    iconKey: 'openai',
    source: 'manual',
    enabled: true,
    accessScope: 'all',
  });
  const user = createUser({
    username: 'browser_tester',
    email: 'browser_tester@example.com',
    passwordHash: 'hash',
    role: 'user',
  });
  const agentNoBrowser = upsertAgent({
    ownerUserId: user.id,
    isGlobal: false,
    name: 'No Browser Agent',
    baseModelId: 'model_browser_base',
    systemPrompt: 'test',
    enabledTools: {
      workspaceRead: true,
      workspaceWrite: true,
      terminal: true,
      ports: true,
      artifacts: true,
      web: true,
      browser: false,
      mcpServerIds: null,
    },
  });
  const convNoBrowser = createConversation({
    id: 'conv_no_browser',
    userId: user.id,
    title: 'No Browser Chat',
    modelEntryId: agentNoBrowser.id,
    permissionPolicy: 'ask',
  });
  const convWithBrowser = createConversation({
    id: 'conv_with_browser',
    userId: user.id,
    title: 'Browser Chat',
    modelEntryId: 'model_browser_base',
    permissionPolicy: 'ask',
  });

  const callMcp = async (convId, body) => {
    const token = createMcpSessionToken(convId, user.id);
    let jsonPayload = null;
    await handleEnsembleMcpHttp(
      { method: 'POST', headers: { authorization: `Bearer ${token}` }, body },
      {
        status() {
          return this;
        },
        json(data) {
          jsonPayload = data;
        },
        end() {},
      },
      () => {}
    );
    return jsonPayload;
  };

  const withNames = (
    await callMcp(convWithBrowser.id, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  ).result.tools.map((t) => t.name);
  assert.ok(withNames.includes('browser_navigate'));
  assert.ok(!withNames.includes('browser_run_code_unsafe'));

  const withoutNames = (
    await callMcp(convNoBrowser.id, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
  ).result.tools.map((t) => t.name);
  assert.ok(!withoutNames.includes('browser_navigate'));

  const blockedAgentCall = await callMcp(convNoBrowser.id, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'browser_navigate', arguments: { url: 'https://example.com' } },
  });
  assert.equal(blockedAgentCall.result.isError, true);
  assert.match(blockedAgentCall.result.content[0].text, /disabled for this agent/);

  // browser_run_code_unsafe is rejected by browserManager when disabled.
  await assert.rejects(
    () =>
      browserManager.callTool({
        conversationId: convWithBrowser.id,
        userId: user.id,
        toolName: 'browser_run_code_unsafe',
        args: { code: 'return 1;' },
      }),
    /disabled by administrator policy/
  );

  // Enabling unsafe code exposes it in tools/list.
  updateSiteSettings({ browserAllowUnsafeCode: true });
  const unsafeNames = (
    await callMcp(convWithBrowser.id, { jsonrpc: '2.0', id: 4, method: 'tools/list' })
  ).result.tools.map((t) => t.name);
  assert.ok(unsafeNames.includes('browser_run_code_unsafe'));

  // Disabling browser globally hides all browser tools.
  updateSiteSettings({ browserEnabled: false });
  const offNames = (
    await callMcp(convWithBrowser.id, { jsonrpc: '2.0', id: 5, method: 'tools/list' })
  ).result.tools.map((t) => t.name);
  assert.ok(!offNames.includes('browser_navigate'));
});

test('browser REST endpoints enforce auth, ownership isolation, and admin settings validation', async () => {
  const serverDataDir = mkdtempSync(join(tmpdir(), 'ensemble-browser-http-test-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = '';
  const child = spawn(process.execPath, [resolve('dist/server/index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      ENSEMBLE_DATA_DIR: serverDataDir,
      ENSEMBLE_DISABLE_DOCKER: '1',
      ENSEMBLE_SESSION_SECRET: 'test-browser-http-secret',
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
      return { cookie: cookieFromResponse(res), user: (await res.json()).user };
    };

    const admin = await register('br_admin');
    const alice = await register('br_alice');
    const bob = await register('br_bob');

    // Create conversation as Alice.
    const createRes = await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ title: 'Alice Browser Chat' }),
    });
    assert.equal(createRes.status, 200);
    const aliceConvId = (await createRes.json()).conversation.id;

    // Unauth rejected.
    assert.equal((await fetch(`${baseUrl}/api/admin/browser`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/conversations/${aliceConvId}/browser`)).status, 401);

    // Non-admin cannot access admin browser endpoint.
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/browser`, { headers: { Cookie: alice.cookie } })).status,
      403
    );

    // Bob cannot inspect Alice's browser state.
    assert.equal(
      (
        await fetch(`${baseUrl}/api/conversations/${aliceConvId}/browser`, {
          headers: { Cookie: bob.cookie },
        })
      ).status,
      404
    );

    // Alice gets stopped state with 15 min timeout.
    const aliceBrowser = await fetch(`${baseUrl}/api/conversations/${aliceConvId}/browser`, {
      headers: { Cookie: alice.cookie },
    });
    assert.equal(aliceBrowser.status, 200);
    const aliceBody = await aliceBrowser.json();
    assert.equal(aliceBody.enabled, true);
    assert.equal(aliceBody.state.status, 'stopped');
    assert.equal(aliceBody.state.idleTimeoutMinutes, 15);

    // Admin sees empty container list and boolean validation works.
    const adminList = await fetch(`${baseUrl}/api/admin/browser`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(adminList.status, 200);
    assert.deepEqual((await adminList.json()).containers, []);

    const badBool = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ browserAllowUnsafeCode: 'yes' }),
    });
    assert.equal(badBool.status, 400);

    const patchRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ browserIdleTimeoutMinutes: 20, browserMaxConcurrentGlobal: 3 }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.settings.browserIdleTimeoutMinutes, 20);
    assert.equal(patched.settings.browserMaxConcurrentGlobal, 3);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    rmSync(serverDataDir, { recursive: true, force: true });
  }
});
