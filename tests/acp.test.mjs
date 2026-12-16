import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-acp-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const { AcpManager } = await import('../dist/server/acp-manager.js');
const {
  createConversation,
  createUser,
  db,
  deleteProvider,
  deleteProviderAccount,
  deleteUserConversation,
  getModelEntry,
  getProvider,
  getProviderAccount,
  upsertProvider,
  upsertProviderAccount,
} = await import('../dist/server/db.js');
const {
  buildIsolatedAccountEnv,
  discoverAccountAuth,
  getAuthFlow,
  logoutAccountAuth,
  respondToAuthFlow,
  startAccountLoginFlow,
} = await import('../dist/server/acp-auth.js');
const { listRegistryCatalog } = await import('../dist/server/acp-registry.js');
const { createMcpSessionToken, hashPassword, verifyMcpSessionToken } = await import('../dist/server/auth.js');
const { handleEnsembleMcpHttp } = await import('../dist/server/ensemble-mcp.js');
const { scanConversationListeningPorts } = await import('../dist/server/port-scanner.js');

after(() => {
  db.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('AcpManager provisions isolated workspace, runs ACP turn, and stops container with retention', async () => {
  const user = createUser({
    username: `acptest_${Date.now()}`,
    email: `acptest_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const modelEntry = getModelEntry('model-ensemble-sandbox-pro');
  assert.ok(modelEntry, 'Seeded model-ensemble-sandbox-pro must exist');
  const provider = getProvider(modelEntry.providerId);
  assert.ok(provider, 'Provider must exist');

  const events = [];
  const manager = new AcpManager((_convId, msg) => {
    events.push(msg);
    if (msg.type === 'permission_request') {
      manager.resolvePermission(msg.conversationId, msg.permission.requestId, 'allow_once', false);
    }
  });

  const convId = `conv_test_${Date.now()}`;
  createConversation({
    id: convId,
    userId: user.id,
    title: 'Isolated ACP Test',
    modelEntryId: modelEntry.id,
    permissionPolicy: 'ask',
  });

  const assistantMsg = {
    id: `msg_test_${Date.now()}`,
    conversationId: convId,
    userId: user.id,
    role: 'assistant',
    content: '',
    thought: '',
    toolCalls: [],
    plan: [],
    permissions: [],
    trace: [],
    modelEntryId: modelEntry.id,
    modelDisplayName: modelEntry.displayName,
    isStreaming: true,
    createdAt: Date.now(),
  };

  try {
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'ask',
      promptText: '/plan /inspect /permission Verify isolated ACP lifecycle',
      assistantMessage: assistantMsg,
    });

    assert.equal(assistantMsg.stopReason, 'end_turn');
    assert.ok(assistantMsg.thought && assistantMsg.thought.length > 0, 'Expected thought chunks');
    assert.ok(Array.isArray(assistantMsg.blocks) && assistantMsg.blocks.length >= 3, 'Expected interleaved message blocks');
    const firstToolIdx = assistantMsg.blocks.findIndex((b) => b.type === 'tool_call');
    const thoughtAfterTool = assistantMsg.blocks.findIndex(
      (b, idx) => idx > firstToolIdx && b.type === 'thought'
    );
    assert.ok(firstToolIdx >= 0, 'Expected tool_call block in timeline');
    assert.ok(thoughtAfterTool > firstToolIdx, 'Expected thinking block interleaved after/between tool calls');
    assert.ok(assistantMsg.plan && assistantMsg.plan.length === 3, 'Expected 3 plan entries');
    assert.ok(
      assistantMsg.toolCalls?.some((t) => t.name === 'fs/read_text_file' && t.status === 'completed'),
      'Expected completed fs/read_text_file inside isolated workspace'
    );
    assert.ok(
      assistantMsg.permissions?.some((p) => p.status === 'resolved' && p.selectedOptionId === 'allow_once'),
      'Expected resolved permission request'
    );
    assert.ok(events.some((e) => e.type === 'container_progress' && e.progress.progress === 100));
    assert.ok(events.some((e) => e.type === 'turn_complete'));

    await manager.endChatSession(convId, user.id);
    await manager.destroyConversationContainer(convId);
  } finally {
    await manager.closeAll();
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('ACP account discovery, elicitation login flow, and logout work end-to-end', async () => {
  const account = getProviderAccount('acc-sandbox-primary', true);
  assert.ok(account, 'Seeded acc-sandbox-primary must exist');

  const env = buildIsolatedAccountEnv(account);
  assert.ok(env.HOME && env.HOME.includes(account.authSubdir || account.id));
  assert.ok(env.BROWSER && env.BROWSER.includes('xdg-open'));

  const discovered = await discoverAccountAuth(account.id);
  assert.equal(discovered.authState, 'authenticated');
  assert.ok(discovered.authMethods.some((m) => m.id === 'sandbox-oauth'));
  assert.ok(discovered.authMethods.some((m) => m.id === 'sandbox-terminal'));

  const loggedOut = await logoutAccountAuth(account.id);
  assert.equal(loggedOut.authState, 'unauthenticated');

  let flow = await startAccountLoginFlow(account.id, 'sandbox-oauth');
  for (let i = 0; i < 20; i += 1) {
    flow = getAuthFlow(flow.flowId) || flow;
    if (flow.phase === 'waiting_user' || flow.phase === 'failed') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(flow.phase, 'waiting_user');
  assert.ok(flow.elicitationForm, 'Expected sandbox-oauth to trigger elicitation/create form');

  flow = (await respondToAuthFlow(flow.flowId, {
    action: 'accept',
    values: { displayName: 'Unit Test Engineer' },
  })) || flow;

  for (let i = 0; i < 20; i += 1) {
    flow = getAuthFlow(flow.flowId) || flow;
    if (flow.phase === 'completed' || flow.phase === 'failed') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(flow.phase, 'completed');
  const refreshed = getProviderAccount(account.id);
  assert.equal(refreshed?.authState, 'authenticated');
  assert.equal(refreshed?.authAccounts?.[0]?.label, 'Unit Test Engineer');

  // Seeded ACP harnesses have default OAuth accounts ready without requiring API keys
  const antigravityAcc = getProviderAccount('acc-antigravity-primary');
  assert.ok(antigravityAcc, 'Default OAuth account should exist for antigravity-acp');
  assert.equal(antigravityAcc?.apiKeyMasked, undefined);
});

test('listRegistryCatalog filters official ACP agents and detects supported platform binaries', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        agents: [
          {
            id: 'claude-acp',
            name: 'Claude Code ACP',
            version: '1.2.0',
            description: 'Official Claude Code ACP bridge',
            license: 'Apache-2.0',
            distribution: {
              binary: {
                'linux-x86_64': { archive: 'https://example.com/claude.tar.gz', cmd: 'claude-acp' },
                'linux-aarch64': { archive: 'https://example.com/claude-arm.tar.gz', cmd: 'claude-acp' },
              },
            },
          },
          {
            id: 'other-agent',
            name: 'Other Agent',
            version: '0.1.0',
            description: 'Another agent',
            distribution: { npx: { package: 'other-acp' } },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  try {
    const filtered = await listRegistryCatalog('claude');
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, 'claude-acp');
    assert.deepEqual(filtered[0].distributionKinds, ['binary']);
    assert.equal(filtered[0].supportedOnCurrentPlatform, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('discoverAccountAuth and startAccountLoginFlow handle missing ACP binary (ENOENT) without crashing', async () => {
  const pid = `prov_missing_${Date.now()}`;
  upsertProvider({
    id: pid,
    name: 'Missing Binary ACP',
    kind: 'acp',
    command: 'nonexistent-acp-binary-xyz',
    args: ['acp'],
  });
  const acc = upsertProviderAccount({
    id: `acc_missing_${Date.now()}`,
    providerId: pid,
    label: 'Missing Account',
    priority: 1,
  });

  try {
    await assert.rejects(
      () => discoverAccountAuth(acc.id),
      /not installed/i
    );

    const flow = await startAccountLoginFlow(acc.id);
    await new Promise((r) => setTimeout(r, 100));
    const latest = getAuthFlow(flow.flowId) || flow;
    assert.equal(latest.phase, 'failed');
    assert.match(latest.error || '', /not installed/i);
  } finally {
    deleteProviderAccount(acc.id);
    deleteProvider(pid);
  }
});

test('auth-bin xdg-open shim captures OAuth URLs for headless ACP servers', () => {
  const account = getProviderAccount('acc-sandbox-primary', true);
  assert.ok(account);

  const captureFile = join(tempDataDir, 'captured-urls.txt');
  writeFileSync(captureFile, '');

  const env = buildIsolatedAccountEnv(account, {
    ENSEMBLE_AUTH_URL_FILE: captureFile,
  });
  assert.ok(env.BROWSER && env.BROWSER.endsWith('/xdg-open'));
  assert.ok(env.PATH && env.PATH.includes('auth-bin'));

  execFileSync('xdg-open', ['https://accounts.google.com/o/oauth2/auth?client_id=test'], { env });
  const recorded = readFileSync(captureFile, 'utf8').trim();
  assert.equal(recorded, 'https://accounts.google.com/o/oauth2/auth?client_id=test');
});

test('ensemble MCP server exposes scoped port-forwarder tools and scanConversationListeningPorts finds live server', async () => {
  const http = await import('node:http');
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>Detected Test Web App</title>ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const user = createUser({
    username: `mcpuser_${Date.now()}`,
    email: `mcpuser_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_mcp_${Date.now()}`;
  createConversation({ id: convId, userId: user.id, title: 'MCP Port Test' });

  try {
    const scanned = await scanConversationListeningPorts(convId, user.id);
    const match = scanned.find((p) => p.port === port);
    assert.ok(match, 'Scanner should detect active HTTP listener');
    assert.equal(match?.isHttp, true);
    assert.equal(match?.title, 'Detected Test Web App');

    const token = createMcpSessionToken(convId, user.id);
    const verified = verifyMcpSessionToken(token);
    assert.deepEqual(verified, { conversationId: convId, userId: user.id });

    const calls = [];
    const callMcp = async (rpc) => {
      let status = 200;
      let payload = null;
      const req = {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: rpc,
      };
      const res = {
        status(code) { status = code; return this; },
        json(obj) { payload = obj; return this; },
        end() { return this; },
      };
      await handleEnsembleMcpHttp(req, res, (cId, m) => calls.push({ cId, m }));
      return { status, payload };
    };

    const listRes = await callMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.payload.result.tools.some((t) => t.name === 'expose_port'));
    assert.ok(listRes.payload.result.tools.some((t) => t.name === 'scan_ports'));

    const exposeRes = await callMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'expose_port', arguments: { port, label: 'MCP Exposed', publicAccess: false } },
    });
    const exposedData = JSON.parse(exposeRes.payload.result.content[0].text);
    assert.equal(exposedData.forward.containerPort, port);
    assert.ok(exposedData.proxyPath.startsWith('/p/'));
    assert.ok(calls.some((c) => c.cId === convId && c.m.type === 'forwards_updated'));

    const rmRes = await callMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'remove_port_forward', arguments: { forwardId: exposedData.forward.id } },
    });
    const rmData = JSON.parse(rmRes.payload.result.content[0].text);
    assert.equal(rmData.removed, true);
  } finally {
    await new Promise((r) => srv.close(r));
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});
