import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-acp-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const {
  AcpManager,
  buildAcpHardenedEnvArgs,
  buildAcpSpawnArgs,
  buildContainerSecurityArgs,
  buildDisposableProbeTargetArgs,
  buildProbeTmpfsArgs,
  detectContainerAppArmorEnabled,
  detectContainerAppArmorEnabledFromCli,
  resetDetectedContainerRuntimeCacheForTest,
  detectContainerRuntimeFromCli,
  describeUsernsSandboxFailure,
  extractTasksFromToolCall,
  getContainerSecurityLabel,
  getUsernsSeccompProfilePath,
  isHardenedEnsembleSessionImage,
  mapContainerPathToHost,
  parseContainerAppArmorEnabled,
  parseContainerRuntimeInspection,
  parseMarkdownPlanEntries,
  providerRequiresUsernsSandbox,
  resolveUsernsSandboxAppArmor,
  verifyFirmwareMaskedInContainer,
  verifyUsernsSandboxInContainer,
} = await import('../dist/server/acp-manager.js');
const {
  derivePermissionPolicyForMode,
  hasFullAutoPermissionMode,
  isAgentPermissionModeList,
  resolveModeIdForPermissionPolicy,
  shouldShowPermissionPolicyControl,
} = await import('../dist/shared/acp-modes.js');
const { normalizeLatexDelimiters } = await import('../dist/shared/markdown-math.js');
const { handleHttpPortProxy } = await import('../dist/server/proxy.js');
const { default: express } = await import('express');
const { default: http } = await import('node:http');
const { recordMcpToolExecution } = await import('../dist/server/mcp-tool-history.js');
const {
  bulkDeleteModels,
  bulkUpdateModels,
  canUserAccessMcpServer,
  canUserAccessModel,
  createConversation,
  createPortForward,
  createUser,
  db,
  deleteAgent,
  deleteAgentFile,
  deleteCustomPrompt,
  deleteMcpServer,
  deleteModelEntry,
  deletePortForward,
  deleteProvider,
  deleteProviderAccount,
  deleteSkill,
  deleteUserConversation,
  deleteUserMcpCredential,
  deleteUserMessagesFrom,
  deleteUserProject,
  findEmptyUserConversation,
  getMcpServer,
  getModelEntry,
  getPortForwardById,
  getProjectWorkspaceDir,
  getProvider,
  getProviderAccount,
  getSiteSettings,
  getSpeechSecretsInternal,
  getUserByEmailOrUsername,
  getUserConversation,
  getUserProject,
  getUserWorkspaceDir,
  hasAppFlag,
  installMarketplaceMcpServer,
  listAdminUsers,
  listAgentFiles,
  listAdminPrompts,
  listAllMcpServers,
  listConversationArtifacts,
  listMarketplaceMcpServers,
  listProviderAccounts,
  listUserMcpServers,
  listUserMessages,
  listUserModels,
  listUserModelsAndAgents,
  listUserProjects,
  listUserPrompts,
  listUserSkills,
  pruneExpiredPortForwards,
  resolveModelOrAgentForUser,
  saveAgentFile,
  saveMessage,
  seedDefaultProviderAccounts,
  setUserHiddenModelIds,
  setUserModelHidden,
  setUserSkillEnabled,
  uninstallMarketplaceMcpServer,
  updateConversation,
  updateSiteSettings,
  updateUserEmail,
  updateUserPassword,
  upsertAgent,
  upsertCustomPrompt,
  upsertMcpServer,
  upsertModelEntry,
  upsertProvider,
  upsertProviderAccount,
  upsertProject,
  upsertSkill,
  upsertUserMcpCredential,
} = await import('../dist/server/db.js');
const {
  buildAgentContextAddon,
  buildProjectContextAddon,
  buildSkillsContextAddon,
  syncAgentFilesToWorkspace,
  syncUserSkillsToWorkspace,
} = await import('../dist/server/agent-runtime.js');
const {
  createProjectDirectory,
  createWorkspaceDirectory,
  deleteProjectEntry,
  deleteWorkspaceEntry,
  listProjectDirectory,
  listWorkspaceDirectory,
  normalizeWorkspaceRelPath,
  readProjectFileContent,
  readWorkspaceFileContent,
  writeProjectTextFile,
  writeProjectUploadedFile,
  writeWorkspaceTextFile,
  writeWorkspaceUploadedFile,
} = await import('../dist/server/workspace-files.js');
const {
  closeConversationMcpTransports,
  forwardCustomMcpRpc,
  isSafeOutboundUrl,
  isSafeUserMcpUrl,
  probeMcpServer,
  resolveActiveCustomMcpServerIds,
} = await import('../dist/server/custom-mcp.js');
const {
  buildIsolatedAccountEnv,
  completeManualAccountAuth,
  deriveDefaultShellCommand,
  discoverAccountAuth,
  ensureCopilotPlaintextConfig,
  getAccountCredentialEnvForContainer,
  getAuthFlow,
  getServerAuthPresetMethods,
  logoutAccountAuth,
  mergeAuthMethods,
  normalizeAuthMethods,
  resolveTerminalLoginSpawn,
  respondToAuthFlow,
  startAccountLoginFlow,
} = await import('../dist/server/acp-auth.js');
const {
  getColoredRegistryIconSvg,
  isProviderInstalledOrCustom,
  listRegistryCatalog,
} = await import('../dist/server/acp-registry.js');
const { createMcpSessionToken, hashPassword, verifyMcpSessionToken, verifyPassword } = await import('../dist/server/auth.js');
const { inferModelIcon, resolveModelProviderGroup, sortThinkingLevels } = await import('../dist/shared/model-providers.js');
const { handleEnsembleMcpHttp } = await import('../dist/server/ensemble-mcp.js');
const {
  getBlockedInternalPorts,
  isSystemOrHarnessPort,
  scanConversationListeningPorts,
  validatePortExposable,
} = await import('../dist/server/port-scanner.js');
const {
  compactConversationContext,
  computeConversationContextUsage,
  maybeAutoCompactConversation,
  resolveContextWindowTokens,
} = await import('../dist/server/context-manager.js');
const {
  synthesizeSpeechWithSettings,
  transcribeAudioWithSettings,
} = await import('../dist/server/speech.js');
const {
  extractSpeakableMessageText,
  sanitizeSpeechText,
} = await import('../dist/shared/speech-text.js');
const {
  buildRealtimeWsUrl,
  handleLiveVoiceWs,
  notifyLiveVoiceBroadcast,
} = await import('../dist/server/live-voice.js');
const { WebSocket, WebSocketServer } = await import('ws');
const { uploadConversationAttachment } = await import('../dist/server/workspace-files.js');
const {
  prepareAttachmentContextForPrompt,
  sanitizeAttachmentWorkspacePath,
} = await import('../dist/server/attachments.js');
const { resolvePublicBaseUrl, setConversationOrigin } = await import('../dist/server/public-url.js');
const {
  maybeGenerateConversationTitle,
  sanitizeGeneratedTitle,
} = await import('../dist/server/title-generator.js');
const {
  handleGatewayHttp,
  registerSessionGateway,
  revokeConversationGateways,
} = await import('../dist/server/secret-gateway.js');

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

test('discoverAccountAuth probes session/new when auth/status is unsupported and maskKey never leaks characters', async () => {
  const scriptDir = mkdtempSync(join(tmpdir(), 'ensemble-mock-probe-'));
  const agentScript = join(scriptDir, 'agent.mjs');
  writeFileSync(
    agentScript,
    `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [{ id: 'oauth', name: 'OAuth Login', type: 'agent' }]
      }
    });
  }
  if (msg.method === 'auth/status') {
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
  }
  if (msg.method === 'session/new') {
    if (process.env.MOCK_AUTHED === '1') {
      return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_probe_1' } });
    }
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
  }
});
`,
    'utf8'
  );

  const provId = `prov_probe_${Date.now()}`;
  const accAuthedId = `acc_probe_ok_${Date.now()}`;
  const accUnauthedId = `acc_probe_no_${Date.now()}`;

  try {
    upsertProvider({
      id: provId,
      name: 'Mock Probe Provider',
      kind: 'acp',
      command: process.execPath,
      args: [agentScript],
      enabled: true,
    });
    upsertProviderAccount({
      id: accAuthedId,
      providerId: provId,
      label: 'Authed Acc',
      priority: 1,
      apiKey: '9charPass',
      env: { MOCK_AUTHED: '1' },
      authState: 'unknown',
    });
    upsertProviderAccount({
      id: accUnauthedId,
      providerId: provId,
      label: 'Unauthed Acc',
      priority: 2,
      env: { MOCK_AUTHED: '0' },
      authState: 'unknown',
    });

    // maskKey must never leak prefix/suffix characters of a 9-char secret
    const pubAcc = getProviderAccount(accAuthedId, false);
    assert.equal(pubAcc?.apiKeyMasked, '••••••••');

    const resOk = await discoverAccountAuth(accAuthedId);
    assert.equal(resOk.authState, 'authenticated');

    const resNo = await discoverAccountAuth(accUnauthedId);
    assert.equal(resNo.authState, 'unauthenticated');
  } finally {
    deleteProviderAccount(accAuthedId);
    deleteProviderAccount(accUnauthedId);
    deleteProvider(provId);
    rmSync(scriptDir, { recursive: true, force: true });
  }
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

    // Custom ACP provider defaults cleanly to interactive CLI shell when probe has no standard methods
    const customFlow = await startAccountLoginFlow(acc.id);
    assert.equal(customFlow.methodId, 'custom-cli-shell');
    assert.equal(customFlow.phase, 'waiting_user');
    assert.equal(customFlow.supportsShell, true);
    assert.equal(customFlow.defaultShellCommand, 'nonexistent-acp-binary-xyz login');

    // Explicitly invoking a missing binary ACP agent flow fails gracefully without crashing Node
    upsertProviderAccount({
      id: acc.id,
      providerId: pid,
      label: 'Missing Account',
      authMethods: [{ id: 'oauth', name: 'OAuth', type: 'agent' }],
    });
    const flow = await startAccountLoginFlow(acc.id, 'oauth');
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

  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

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
    if (prevDisableDocker === undefined) {
      delete process.env.ENSEMBLE_DISABLE_DOCKER;
    } else {
      process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    }
    await new Promise((r) => srv.close(r));
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('ACP registry rewrites agent icons to colored same-origin SVGs', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.endsWith('/registry.json')) {
      return new Response(
        JSON.stringify({
          version: '1.0.0',
          agents: [
            {
              id: 'claude-acp',
              name: 'Claude Agent',
              version: '1.0.0',
              description: 'Claude ACP adapter',
              icon: 'https://cdn.agentclientprotocol.com/registry/v1/latest/claude-acp.svg',
              distribution: { npx: { package: '@zed-industries/claude-agent-acp@1.0.0' } },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (href.endsWith('/claude-acp.svg')) {
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="currentColor" d="M0 0h16v16z"/></svg>',
        { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }
      );
    }
    return new Response('not found', { status: 404 });
  };

  try {
    const catalog = await listRegistryCatalog('', true);
    const claude = catalog.find((entry) => entry.id === 'claude-acp');
    assert.ok(claude);
    assert.equal(claude.icon, '/api/registry/icon/claude-acp');

    const coloredSvg = await getColoredRegistryIconSvg('claude-acp');
    assert.ok(coloredSvg);
    assert.match(coloredSvg, /<linearGradient id="acpGrad_/);
    assert.ok(!coloredSvg.includes('currentColor'));
    assert.equal(await getColoredRegistryIconSvg('../etc/passwd'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('secret-gateway keeps API keys out of container env and injects credentials server-side', async () => {
  const originalSessionSecret = process.env.ENSEMBLE_SESSION_SECRET;
  process.env.ENSEMBLE_SESSION_SECRET = 'super-secret-host-key-must-never-leak';

  const saved = upsertProviderAccount({
    id: `acc_gw_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'Gateway Test',
    apiKey: 'sk-ant-real-secret-key-12345',
    env: {
      OPENAI_API_KEY: 'sk-openai-real-secret-67890',
      CUSTOM_PROVIDER_SECRET: 'custom-secret-value',
    },
  });
  const account = getProviderAccount(saved.id, true);
  assert.ok(account);

  try {
    const isolated = buildIsolatedAccountEnv(account);
    assert.equal(isolated.ENSEMBLE_SESSION_SECRET, undefined);

    const containerCreds = getAccountCredentialEnvForContainer(account);
    assert.equal(containerCreds.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(containerCreds.env.OPENAI_API_KEY, undefined);
    assert.equal(containerCreds.env.GEMINI_API_KEY, undefined);
    assert.equal(containerCreds.env.HOME, '/var/lib/ensemble-acp');
    assert.ok(containerCreds.secretKeys.includes('CUSTOM_PROVIDER_SECRET'));
    assert.equal(containerCreds.gatewayCreds.anthropicApiKey, 'sk-ant-real-secret-key-12345');
    assert.equal(containerCreds.gatewayCreds.openaiApiKey, 'sk-openai-real-secret-67890');

    const http = await import('node:http');
    let seenHeader = '';
    const upstreamSrv = http.createServer((req, res) => {
      seenHeader = String(req.headers['x-api-key'] || '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => upstreamSrv.listen(0, '127.0.0.1', r));
    const uAddr = upstreamSrv.address();
    const uPort = typeof uAddr === 'object' && uAddr ? uAddr.port : 0;

    const gwToken = registerSessionGateway({
      conversationId: 'conv_gw_1',
      userId: 'usr_1',
      anthropicApiKey: containerCreds.gatewayCreds.anthropicApiKey,
      anthropicBaseUrl: `http://127.0.0.1:${uPort}`,
    });

    const gwSrv = http.createServer((req, res) => {
      void handleGatewayHttp(req, res);
    });
    await new Promise((r) => gwSrv.listen(0, '127.0.0.1', r));
    const gAddr = gwSrv.address();
    const gPort = typeof gAddr === 'object' && gAddr ? gAddr.port : 0;

    try {
      const resp = await fetch(`http://127.0.0.1:${gPort}/api/gateway/${gwToken}/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'ensemble-gw-proxy' },
        body: JSON.stringify({ model: 'claude' }),
      });
      assert.equal(resp.status, 200);
      assert.equal(seenHeader, 'sk-ant-real-secret-key-12345');

      revokeConversationGateways('conv_gw_1');
      const afterRevoke = await fetch(
        `http://127.0.0.1:${gPort}/api/gateway/${gwToken}/anthropic/v1/messages`,
        { method: 'POST', body: '{}' }
      );
      assert.equal(afterRevoke.status, 401);
    } finally {
      await new Promise((r) => gwSrv.close(r));
      await new Promise((r) => upstreamSrv.close(r));
    }
  } finally {
    deleteProviderAccount(account.id);
    if (originalSessionSecret === undefined) {
      delete process.env.ENSEMBLE_SESSION_SECRET;
    } else {
      process.env.ENSEMBLE_SESSION_SECRET = originalSessionSecret;
    }
  }
});

test('mapContainerPathToHost blocks symlinks and path traversals escaping workspace', () => {
  const base = mkdtempSync(join(tmpdir(), 'ensemble-ws-sec-'));
  const workspace = join(base, 'workspace');
  const outside = join(base, 'outside-secret.txt');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(outside, 'SECRET_DATA');
  const safeFile = join(workspace, 'ok.txt');
  writeFileSync(safeFile, 'ok');
  const linkPath = join(workspace, 'escape-link.txt');
  symlinkSync(outside, linkPath);

  try {
    assert.equal(mapContainerPathToHost('/workspace', workspace, '/workspace/ok.txt'), safeFile);
    assert.throws(
      () => mapContainerPathToHost('/workspace', workspace, '/workspace/escape-link.txt'),
      /escapes isolated workspace/i
    );
    assert.throws(
      () => mapContainerPathToHost('/workspace', workspace, '/workspace/../../outside-secret.txt'),
      /escapes isolated workspace/i
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('isProviderInstalledOrCustom hides uninstalled built-in ACP placeholders', () => {
  const claude = getProvider('claude-code-acp');
  const sandbox = getProvider('ensemble-sandbox');
  assert.ok(claude);
  assert.ok(sandbox);
  assert.equal(isProviderInstalledOrCustom(sandbox), true);
  assert.equal(isProviderInstalledOrCustom(claude), false);
  assert.equal(
    isProviderInstalledOrCustom({ ...claude, registryAgentId: 'claude-acp', registryVersion: '1.0.0' }),
    true
  );
  assert.equal(
    isProviderInstalledOrCustom({ ...claude, id: 'custom-acp-agent', enabled: false }),
    true
  );
});

test('Ensemble built-in harness supports multiple API URLs/keys, model scanning, and workspace tool calls', async () => {
  assert.equal(getProvider('openai-api'), null);
  const ensembleProvider = getProvider('ensemble-sandbox');
  assert.equal(ensembleProvider?.name, 'Ensemble');

  const http = await import('node:http');
  let sawAuthHeader = '';
  let roundCount = 0;

  // Mock OpenAI-compatible LLM server with /v1/models and streaming tool call -> final response
  const mockOpenAi = http.createServer(async (req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-4o-ensemble-test' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      sawAuthHeader = String(req.headers.authorization || '');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      roundCount += 1;

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (roundCount === 1) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  reasoning_content: 'Creating hello.txt in workspace. ',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_write_1',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'hello.txt', content: 'from-ensemble-harness' }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Done writing hello.txt.' } }],
          })}\n\n`
        );
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Mock Anthropic API server for multi-API verification
  const mockAnthropic = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-test', display_name: 'Claude Sonnet Test' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockOpenAi.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockAnthropic.listen(0, '127.0.0.1', r));
  const oaiPort = mockOpenAi.address().port;
  const antPort = mockAnthropic.address().port;

  // Start local gateway HTTP listener matching PORT for non-Docker test execution
  const gwSrv = http.createServer((req, res) => {
    void handleGatewayHttp(req, res);
  });
  await new Promise((r) => gwSrv.listen(0, '127.0.0.1', r));
  const gwPort = gwSrv.address().port;
  const prevPort = process.env.PORT;
  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.PORT = String(gwPort);
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const accOpenAi = upsertProviderAccount({
    id: `acc_ens_oai_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'OpenAI Test Endpoint',
    priority: 1,
    apiFormat: 'openai-compatible',
    baseUrl: `http://127.0.0.1:${oaiPort}/v1`,
    apiKey: 'sk-ensemble-test-key',
    authState: 'not_required',
  });
  const accAnthropic = upsertProviderAccount({
    id: `acc_ens_ant_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'Anthropic Test Endpoint',
    priority: 2,
    apiFormat: 'anthropic',
    baseUrl: `http://127.0.0.1:${antPort}`,
    apiKey: 'sk-ant-test-key',
    authState: 'not_required',
  });

  const user = createUser({
    username: `ensuser_${Date.now()}`,
    email: `ensuser_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_ens_${Date.now()}`;
  const events = [];
  const manager = new AcpManager((_cId, msg) => events.push(msg));

  let scannedOpenAi = [];
  let scannedAnthropic = [];
  try {
    const scan1 = await manager.scanAccountModels(accOpenAi.id);
    assert.equal(scan1.error, undefined);
    scannedOpenAi = scan1.added;
    assert.equal(scannedOpenAi.length, 1);
    assert.equal(scannedOpenAi[0].accountId, accOpenAi.id);

    const scan2 = await manager.scanAccountModels(accAnthropic.id);
    assert.equal(scan2.error, undefined);
    scannedAnthropic = scan2.added;
    assert.equal(scannedAnthropic.length, 1);
    assert.equal(scannedAnthropic[0].accountId, accAnthropic.id);

    createConversation({
      id: convId,
      userId: user.id,
      title: 'Ensemble Multi-API Turn',
      modelEntryId: scannedOpenAi[0].id,
      permissionPolicy: 'auto-all',
    });

    const assistantMsg = {
      id: `msg_ens_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      blocks: [],
      isStreaming: true,
      createdAt: Date.now(),
    };

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider: ensembleProvider,
      modelEntry: scannedOpenAi[0],
      permissionPolicy: 'auto-all',
      thinkingLevel: 'high',
      promptText: 'Write hello.txt',
      assistantMessage: assistantMsg,
    });

    assert.equal(sawAuthHeader, 'Bearer sk-ensemble-test-key');
    assert.equal(assistantMsg.error, undefined);
    assert.match(assistantMsg.content, /Done writing hello\.txt/);
    assert.match(assistantMsg.thought || '', /Creating hello\.txt/);
    assert.equal(
      readFileSync(join(getUserWorkspaceDir(user.id, convId), 'hello.txt'), 'utf8'),
      'from-ensemble-harness'
    );
  } finally {
    await manager.closeAll();
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    for (const m of [...scannedOpenAi, ...scannedAnthropic]) deleteModelEntry(m.id);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    deleteProviderAccount(accOpenAi.id);
    deleteProviderAccount(accAnthropic.id);
    await new Promise((r) => gwSrv.close(r));
    await new Promise((r) => mockOpenAi.close(r));
    await new Promise((r) => mockAnthropic.close(r));
  }
});

test('normalizeAuthMethods, server auth presets, and completeManualAccountAuth support exact ACP & custom servers', async () => {
  const normalized = normalizeAuthMethods([
    { id: 'chat-gpt', name: 'Use ChatGPT to authenticate' },
    {
      id: 'api-key',
      name: 'OpenAI API Key',
      _meta: { 'api-key': { provider: 'openai' } },
    },
    { id: 'gemini-api-key', name: 'Gemini API key' },
    {
      id: 'claude-terminal',
      name: 'Claude CLI Login',
      _meta: { 'terminal-auth': { command: 'claude', args: ['auth', 'login'] } },
    },
  ]);

  assert.equal(normalized.length, 4);
  assert.equal(normalized[0].type, 'agent');
  assert.equal(normalized[1].type, 'env_var');
  assert.deepEqual(normalized[1].envVarNames, ['OPENAI_API_KEY']);
  assert.equal(normalized[2].type, 'env_var');
  assert.deepEqual(normalized[2].envVarNames, ['GEMINI_API_KEY']);
  assert.equal(normalized[3].type, 'terminal');
  assert.equal(normalized[3].shellCommand, 'claude auth login');

  const codexProvider = getProvider('codex-acp');
  assert.ok(codexProvider);
  const codexMethods = mergeAuthMethods(normalized.slice(0, 2), codexProvider);
  assert.ok(codexMethods.some((m) => m.id === 'codex-device-auth' && m.isShellFallback));
  assert.ok(codexMethods.some((m) => m.id === 'custom-cli-shell' && m.isShellFallback));

  const customPid = `prov_custom_${Date.now()}`;
  const customProv = upsertProvider({
    id: customPid,
    name: 'My Custom ACP',
    kind: 'acp',
    command: '/usr/local/bin/my-agent',
    args: ['--acp'],
  });
  const presets = getServerAuthPresetMethods(customProv);
  assert.equal(presets.length, 1);
  assert.equal(presets[0].id, 'custom-cli-shell');
  assert.equal(presets[0].shellCommand, '/usr/local/bin/my-agent login');

  const customAcc = upsertProviderAccount({
    id: `acc_custom_${Date.now()}`,
    providerId: customPid,
    label: 'Custom Shell Account',
    priority: 1,
  });

  try {
    const saved = await completeManualAccountAuth(customAcc.id);
    assert.equal(saved.authState, 'authenticated');
    assert.equal(saved.status, 'active');
  } finally {
    deleteProviderAccount(customAcc.id);
    deleteProvider(customPid);
  }
});

test('system/harness ports are filtered, public URL resolves for exposed ports with 6h TTL, and title generation works with default or admin-chosen model', async () => {
  // 1. Port filtering
  assert.equal(isSystemOrHarnessPort(18080, 'node', 'node /opt/acp-sandbox/container-init.js'), true);
  assert.equal(isSystemOrHarnessPort(43210, 'node', 'node /opt/acp-tools/codex-acp/dist/index.js'), true);
  assert.equal(isSystemOrHarnessPort(49100, 'agy', 'antigravity --acp'), true);
  assert.equal(isSystemOrHarnessPort(22, 'sshd', '/usr/sbin/sshd -D'), true);
  assert.equal(isSystemOrHarnessPort(4173, 'node', 'node /workspace/server.js'), false);
  assert.equal(isSystemOrHarnessPort(8000, 'python3', 'python3 -m http.server 8000'), false);

  // 2. Public URL resolution + 6h port forward expiration
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `urltest_${Date.now()}`,
    email: `urltest_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_url_${Date.now()}`,
    userId: user.id,
    modelEntryId: 'model-ensemble-sandbox-pro',
    title: 'New chat',
  });
  setConversationOrigin(conv.id, 'https://ensemble.example.test');
  assert.equal(resolvePublicBaseUrl(conv.id), 'https://ensemble.example.test');

  updateSiteSettings({ publicBaseUrl: 'https://custom.ensemble.dev/' });
  assert.equal(resolvePublicBaseUrl(conv.id), 'https://custom.ensemble.dev');

  const pf = createPortForward({
    userId: user.id,
    conversationId: conv.id,
    containerName: '',
    containerPort: 5173,
    label: 'Vite',
    publicAccess: true,
  });
  assert.ok(pf.expiresAt && pf.expiresAt > Date.now() + 5 * 3_600_000, 'Default ~6h TTL expected');
  // Simulate expiration past deadline
  db.prepare('UPDATE port_forwards SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, pf.id);
  assert.equal(pruneExpiredPortForwards(), 1);
  assert.equal(getPortForwardById(pf.id), null);

  // 3. Title generation (default chat model vs admin chosen model)
  assert.equal(sanitizeGeneratedTitle('  "Build REST API!"  ', 'fallback'), 'Build REST API');
  const http = await import('node:http');
  let usedModel = '';
  const titleSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      try {
        usedModel = JSON.parse(body).model || '';
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Interactive Weather Dashboard' } }] }));
    });
  });
  await new Promise((r) => titleSrv.listen(0, '127.0.0.1', r));
  const addr = titleSrv.address();
  const titlePort = typeof addr === 'object' && addr ? addr.port : 0;

  const ensembleProv = getProvider('ensemble-sandbox');
  assert.ok(ensembleProv);
  const titleAcc = upsertProviderAccount({
    id: `acc_title_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'Title API',
    priority: 9,
    apiFormat: 'openai-compatible',
    baseUrl: `http://127.0.0.1:${titlePort}/v1`,
    apiKey: 'sk-title',
    authState: 'not_required',
  });
  const chatModel = upsertModelEntry({
    id: `m_chat_${Date.now()}`,
    rawModelId: 'chat-main-model',
    providerId: 'ensemble-sandbox',
    accountId: titleAcc.id,
    displayName: 'Chat Main',
    iconKey: 'openai',
    source: 'manual',
    enabled: true,
  });
  const adminTitleModel = upsertModelEntry({
    id: `m_title_${Date.now()}`,
    rawModelId: 'fast-title-model',
    providerId: 'ensemble-sandbox',
    accountId: titleAcc.id,
    displayName: 'Fast Title Model',
    iconKey: 'gemini',
    source: 'manual',
    enabled: true,
  });

  const emitted = [];
  const captureBroadcast = (_cid, msg) => emitted.push(msg);

  try {
    updateSiteSettings({ titleGenerationEnabled: true, titleGenerationModelId: null });
    const title1 = await maybeGenerateConversationTitle({
      conversationId: conv.id,
      userId: user.id,
      expectedProvisionalTitle: 'New chat',
      chatProvider: ensembleProv,
      chatModelEntry: chatModel,
      userText: 'Build me a live weather dashboard in React',
      assistantText: 'Sure! Here is a React weather dashboard component...',
      broadcast: captureBroadcast,
    });
    assert.equal(usedModel, 'chat-main-model');
    assert.equal(title1, 'Interactive Weather Dashboard');
    assert.equal(getUserConversation(conv.id, user.id)?.title, 'Interactive Weather Dashboard');
    assert.ok(emitted.some((m) => m.type === 'conversation_updated'));

    // Now test Admin-chosen single model for title generation on a fresh conversation
    const conv2 = createConversation({
      id: `conv_url2_${Date.now()}`,
      userId: user.id,
      modelEntryId: chatModel.id,
      title: 'New chat',
    });
    updateSiteSettings({ titleGenerationEnabled: true, titleGenerationModelId: adminTitleModel.id });
    const title2 = await maybeGenerateConversationTitle({
      conversationId: conv2.id,
      userId: user.id,
      expectedProvisionalTitle: 'New chat',
      chatProvider: ensembleProv,
      chatModelEntry: chatModel,
      userText: 'Build me a weather app',
      assistantText: 'Created the weather app...',
      broadcast: captureBroadcast,
    });
    assert.equal(usedModel, 'fast-title-model');
    assert.equal(title2, 'Interactive Weather Dashboard');
    deleteUserConversation(conv2.id, user.id);
  } finally {
    updateSiteSettings({
      publicBaseUrl: prevSettings.publicBaseUrl,
      portForwardRetentionHours: prevSettings.portForwardRetentionHours,
      titleGenerationEnabled: prevSettings.titleGenerationEnabled,
      titleGenerationModelId: prevSettings.titleGenerationModelId,
    });
    deleteModelEntry(chatModel.id);
    deleteModelEntry(adminTitleModel.id);
    deleteProviderAccount(titleAcc.id);
    deleteUserConversation(conv.id, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    await new Promise((r) => titleSrv.close(r));
  }
});

test('AcpManager restores prior conversation history when resuming an ended chat session', async () => {
  const http = await import('node:http');
  const prevPort = process.env.PORT;
  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const seenBodies = [];
  const mockUpstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      try {
        seenBodies.push(JSON.parse(body));
      } catch {}
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Your secret code is 42.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => mockUpstream.listen(0, '127.0.0.1', r));
  const upAddr = mockUpstream.address();
  const upPort = typeof upAddr === 'object' && upAddr ? upAddr.port : 0;

  const { handleGatewayHttp } = await import('../dist/server/secret-gateway.js');
  const gwSrv = http.createServer((req, res) => {
    void handleGatewayHttp(req, res);
  });
  await new Promise((r) => gwSrv.listen(0, '127.0.0.1', r));
  const gwAddr = gwSrv.address();
  const gwPort = typeof gwAddr === 'object' && gwAddr ? gwAddr.port : 0;
  process.env.PORT = String(gwPort);

  const user = createUser({
    username: `resumetest_${Date.now()}`,
    email: `resumetest_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const ensembleProv = getProvider('ensemble-sandbox');
  assert.ok(ensembleProv);
  const acc = upsertProviderAccount({
    id: `acc_resume_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'Resume API',
    priority: 1,
    apiFormat: 'openai-compatible',
    baseUrl: `http://127.0.0.1:${upPort}/v1`,
    apiKey: 'sk-resume-key',
    authState: 'not_required',
  });
  const model = upsertModelEntry({
    id: `m_resume_${Date.now()}`,
    rawModelId: 'resume-model',
    providerId: 'ensemble-sandbox',
    accountId: acc.id,
    displayName: 'Resume Model',
    iconKey: 'openai',
    source: 'manual',
    enabled: true,
  });
  const convId = `conv_resume_${Date.now()}`;
  createConversation({
    id: convId,
    userId: user.id,
    modelEntryId: model.id,
    title: 'Resume Test',
  });

  // Simulate prior turns saved in SQLite before container/session stopped
  const t0 = Date.now() - 10_000;
  saveMessage({
    id: `msg_u_prev_${t0}`,
    conversationId: convId,
    userId: user.id,
    role: 'user',
    content: 'Remember my secret code is 42.',
    createdAt: t0,
  });
  saveMessage({
    id: `msg_a_prev_${t0}`,
    conversationId: convId,
    userId: user.id,
    role: 'assistant',
    content: 'Got it, I will remember 42.',
    createdAt: t0 + 1,
  });

  const manager = new AcpManager(() => {});
  try {
    const t1 = Date.now();
    saveMessage({
      id: `msg_u_cur_${t1}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: 'What was my secret code?',
      createdAt: t1,
    });
    const assistantMsg = {
      id: `msg_a_cur_${t1}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      blocks: [],
      isStreaming: true,
      createdAt: t1 + 1,
    };

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider: ensembleProv,
      modelEntry: model,
      permissionPolicy: 'auto-all',
      promptText: 'What was my secret code?',
      assistantMessage: assistantMsg,
    });

    assert.equal(seenBodies.length, 1);
    const sentMessages = seenBodies[0].messages;
    assert.ok(sentMessages.some((m) => m.role === 'user' && m.content.includes('secret code is 42')));
    assert.ok(sentMessages.some((m) => m.role === 'assistant' && m.content.includes('remember 42')));
    assert.ok(sentMessages.some((m) => m.role === 'user' && m.content === 'What was my secret code?'));

    // Now test Regenerate / Truncate: add another turn, then truncate back to t1 & reset session
    saveMessage(assistantMsg);
    const t2 = Date.now() + 100;
    saveMessage({
      id: `msg_u_extra_${t2}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: 'Extra wrong branch turn to discard',
      createdAt: t2,
    });
    saveMessage({
      id: `msg_a_extra_${t2}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: 'Wrong branch reply that must be cleared',
      createdAt: t2 + 1,
    });

    // Truncate back to t1 (removing t1 and t2), reset ACP session, then regenerate t1
    deleteUserMessagesFrom(convId, user.id, t1);
    await manager.resetConversationSession(convId, user.id);
    assert.equal(getUserConversation(convId, user.id)?.acpSessionId, null);

    const tRegen = Date.now() + 200;
    saveMessage({
      id: `msg_u_regen_${tRegen}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: 'Regenerated prompt without stale branch',
      createdAt: tRegen,
    });
    const regenAssistantMsg = {
      id: `msg_a_regen_${tRegen}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      blocks: [],
      isStreaming: true,
      createdAt: tRegen + 1,
    };

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider: ensembleProv,
      modelEntry: model,
      permissionPolicy: 'auto-all',
      promptText: 'Regenerated prompt without stale branch',
      assistantMessage: regenAssistantMsg,
    });

    assert.equal(seenBodies.length, 2);
    const regenMessages = seenBodies[1].messages;
    assert.ok(regenMessages.some((m) => m.role === 'user' && m.content.includes('secret code is 42')));
    assert.ok(!regenMessages.some((m) => m.content.includes('Extra wrong branch turn')));
    assert.ok(!regenMessages.some((m) => m.content.includes('Wrong branch reply')));
    assert.ok(regenMessages.some((m) => m.role === 'user' && m.content === 'Regenerated prompt without stale branch'));
  } finally {
    await manager.closeAll();
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    deleteModelEntry(model.id);
    deleteProviderAccount(acc.id);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    await new Promise((r) => gwSrv.close(r));
    await new Promise((r) => mockUpstream.close(r));
  }
});

test('findEmptyUserConversation detects un-written New chat and stops reusing after first message, workspace activity, or newer chat', () => {
  const user = createUser({
    username: `newchat_${Date.now()}`,
    email: `newchat_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_empty_${Date.now()}`;
  const convOlderEmptyId = `conv_older_empty_${Date.now()}`;
  const convNewerActiveId = `conv_newer_active_${Date.now()}`;
  try {
    const conv = createConversation({ id: convId, userId: user.id, title: 'New chat' });
    assert.equal(conv.messageCount, 0);
    assert.equal(findEmptyUserConversation(user.id)?.id, convId);

    // If a file is placed in /workspace (even with 0 chat messages), it is no longer empty
    writeWorkspaceTextFile(user.id, convId, 'notes.txt', 'workspace draft');
    assert.equal(findEmptyUserConversation(user.id), null);

    // A newer active chat above an older abandoned 'New chat' does not jump back to the older 'New chat'
    const baseTime = Date.now();
    createConversation({ id: convOlderEmptyId, userId: user.id, title: 'New chat' });
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(baseTime + 100, convOlderEmptyId);
    createConversation({ id: convNewerActiveId, userId: user.id, title: 'Active thread' });
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(baseTime + 200, convNewerActiveId);
    saveMessage({
      id: `msg_u_${Date.now()}`,
      conversationId: convNewerActiveId,
      userId: user.id,
      role: 'user',
      content: 'Hello world',
      createdAt: baseTime + 201,
    });
    assert.equal(getUserConversation(convNewerActiveId, user.id)?.messageCount, 1);
    assert.equal(findEmptyUserConversation(user.id), null);
  } finally {
    deleteUserConversation(convId, user.id);
    deleteUserConversation(convOlderEmptyId, user.id);
    deleteUserConversation(convNewerActiveId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('workspace-files enforces sandboxed paths, upload limits, edit/read/delete, and present_artifact MCP flow', async () => {
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `wsart_${Date.now()}`,
    email: `wsart_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_wsart_${Date.now()}`;
  createConversation({ id: convId, userId: user.id, title: 'Workspace Artifact Test' });

  try {
    // Path normalization strips file://, /workspace/, and line anchors while rejecting escapes
    assert.equal(normalizeWorkspaceRelPath('file:///workspace/src/app.tsx#L12-L20'), 'src/app.tsx');
    assert.equal(normalizeWorkspaceRelPath('/workspace/notes.txt:42'), 'notes.txt');
    assert.throws(() => normalizeWorkspaceRelPath('../../etc/passwd'), /escapes/i);

    createWorkspaceDirectory(user.id, convId, 'charts');
    writeWorkspaceTextFile(user.id, convId, 'charts/demo.html', '<h1>Hello v1</h1>');
    const listing = listWorkspaceDirectory(user.id, convId, 'charts');
    assert.equal(listing.entries.length, 1);
    assert.equal(listing.entries[0].name, 'demo.html');

    // Upload limit enforcement
    assert.throws(
      () =>
        writeWorkspaceUploadedFile(
          user.id,
          convId,
          '',
          'too-big.bin',
          Buffer.alloc(1024),
          512
        ),
      /exceeds maximum/i
    );
    const uploaded = writeWorkspaceUploadedFile(
      user.id,
      convId,
      'charts',
      'data.csv',
      Buffer.from('name,value\nalpha,10\n', 'utf8'),
      1024 * 1024
    );
    assert.equal(uploaded.path, 'charts/data.csv');
    const readCsv = readWorkspaceFileContent(user.id, convId, 'charts/data.csv');
    assert.equal(readCsv.isBinary, false);
    assert.match(readCsv.content, /alpha,10/);

    // Ensemble MCP present_artifact requires file to exist first
    const token = createMcpSessionToken(convId, user.id);
    const events = [];
    const callMcp = async (rpc) => {
      let status = 200;
      let payload = null;
      const req = { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: rpc };
      const res = {
        status(code) { status = code; return this; },
        json(obj) { payload = obj; return this; },
        end() { return this; },
      };
      await handleEnsembleMcpHttp(
        req,
        res,
        (cId, m) => events.push({ cId, m }),
        () => 'msg_active_1'
      );
      return { status, payload };
    };

    const missingArt = await callMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'present_artifact', arguments: { path: '/workspace/missing.html', title: 'Missing' } },
    });
    assert.equal(missingArt.payload.result.isError, true);

    // Present existing workspace file -> v1 artifact + websocket broadcast + attached messageId
    const present1 = await callMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'present_artifact',
        arguments: { path: '/workspace/charts/demo.html', title: 'Demo App' },
      },
    });
    assert.ok(!present1.payload.result.isError);
    const parsed1 = JSON.parse(present1.payload.result.content[0].text);
    assert.equal(parsed1.artifact.type, 'html');
    assert.equal(parsed1.artifact.version, 1);
    assert.equal(parsed1.artifact.filePath, '/workspace/charts/demo.html');
    assert.ok(
      events.some(
        (e) =>
          e.cId === convId &&
          e.m.type === 'artifact_updated' &&
          e.m.messageId === 'msg_active_1' &&
          e.m.focus === true
      )
    );

    // Edit workspace file and present again -> increments version to v2 cleanly
    writeWorkspaceTextFile(user.id, convId, 'charts/demo.html', '<h1>Hello v2</h1>');
    const present2 = await callMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'present_artifact',
        arguments: { path: 'charts/demo.html', title: 'Demo App Updated' },
      },
    });
    const parsed2 = JSON.parse(present2.payload.result.content[0].text);
    assert.equal(parsed2.artifact.version, 2);
    assert.equal(listConversationArtifacts(convId, user.id).length, 1);

    // Direct content presentation writes to /workspace and focuses Artifact without pre-creating file
    const presentDirect = await callMcp({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'present_artifact',
        arguments: {
          title: 'Direct Card',
          type: 'html',
          content: '<section>Direct Artifact Content</section>',
        },
      },
    });
    assert.ok(!presentDirect.payload.result.isError);
    const parsedDirect = JSON.parse(presentDirect.payload.result.content[0].text);
    assert.equal(parsedDirect.artifact.type, 'html');
    assert.equal(parsedDirect.artifact.filePath, '/workspace/direct-card.html');
    const savedDirectFile = readWorkspaceFileContent(user.id, convId, 'direct-card.html');
    assert.match(savedDirectFile.content, /Direct Artifact Content/);
    assert.equal(listConversationArtifacts(convId, user.id).length, 2);

    // Admin toggle disables present_artifact
    updateSiteSettings({ artifactsEnabled: false });
    const disabledRes = await callMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'present_artifact',
        arguments: { path: 'charts/demo.html', title: 'Blocked' },
      },
    });
    assert.equal(disabledRes.payload.result.isError, true);

    // Delete file and folder cleanly
    deleteWorkspaceEntry(user.id, convId, 'direct-card.html');
    deleteWorkspaceEntry(user.id, convId, 'charts/data.csv');
    deleteWorkspaceEntry(user.id, convId, 'charts');
    assert.equal(listWorkspaceDirectory(user.id, convId, '').entries.length, 0);
  } finally {
    updateSiteSettings({
      artifactsEnabled: prevSettings.artifactsEnabled,
      workspaceExplorerEnabled: prevSettings.workspaceExplorerEnabled,
      maxUploadSizeMb: prevSettings.maxUploadSizeMb,
    });
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('AcpManager exposes mid-turn snapshots, running status events, and non-stuck standalone workspace progress', async () => {
  const user = createUser({
    username: `live_${Date.now()}`,
    email: `live_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_live_${Date.now()}`;
  createConversation({ id: convId, userId: user.id, title: 'Live Refresh Test' });

  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const convEvents = [];
  const userEvents = [];
  const manager = new AcpManager(
    (cId, msg) => convEvents.push({ cId, msg }),
    null,
    (uId, msg) => userEvents.push({ uId, msg })
  );

  try {
    const provider = getProvider('ensemble-sandbox');
    assert.ok(provider);
    const model = getModelEntry('model-ensemble-sandbox-pro');
    assert.ok(model);

    // 1. Standalone container ensure (used by WorkspaceTerminal) never leaves dangling progress
    await manager.ensureChatContainer({
      conversationId: convId,
      userId: user.id,
      provider,
      account: null,
      standalone: true,
    });
    assert.equal(manager.getRuntimeState(convId)?.progress ?? null, null);
    assert.ok(!convEvents.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'workspace'));

    // 2. Run a turn that pauses on permission_request so we can inspect mid-turn snapshot & running state
    const t0 = Date.now();
    saveMessage({
      id: `msg_u_prev_${t0}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: 'Earlier turn prompt',
      createdAt: t0,
    });
    saveMessage({
      id: `msg_a_prev_${t0}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: 'Earlier turn reply',
      createdAt: t0 + 1,
    });

    const userMsg = {
      id: `msg_u_run_${t0}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: '/permission',
      createdAt: t0 + 2,
    };
    saveMessage(userMsg);

    const assistantMsg = {
      id: `msg_a_run_${t0}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      blocks: [],
      isStreaming: true,
      createdAt: t0 + 3,
    };
    saveMessage(assistantMsg);

    const runPromise = manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry: model,
      permissionPolicy: 'ask',
      promptText: '/permission',
      assistantMessage: assistantMsg,
    });

    // Wait for permission_request event while agent turn is paused mid-flight
    let permEvent = null;
    for (let i = 0; i < 60; i += 1) {
      permEvent = convEvents.find((e) => e.msg.type === 'permission_request');
      if (permEvent) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(permEvent, 'Expected permission_request during /permission turn');

    assert.equal(manager.isConversationRunning(convId), true);
    assert.ok(manager.listRunningConversationIdsForUser(user.id).includes(convId));
    assert.ok(
      userEvents.some(
        (e) =>
          e.uId === user.id &&
          e.msg.type === 'conversation_running' &&
          e.msg.conversationId === convId &&
          e.msg.running === true
      )
    );

    const snapshot = manager.getActiveTurnMessage(convId);
    assert.ok(snapshot);
    assert.equal(snapshot.id, assistantMsg.id);
    assert.equal(snapshot.isStreaming, true);
    assert.ok((snapshot.permissions?.length ?? 0) >= 1);

    // Persisted DB messages also include the earlier turns + structural updates mid-flight
    const dbMessages = listUserMessages(convId, user.id);
    assert.equal(dbMessages.length, 4);
    assert.equal(dbMessages[0].content, 'Earlier turn prompt');
    assert.equal(dbMessages[1].content, 'Earlier turn reply');
    assert.ok((dbMessages[3].permissions?.length ?? 0) >= 1);

    // Approve permission to let turn complete cleanly
    const allowOpt = permEvent.msg.permission.options.find((o) => o.kind.startsWith('allow'));
    manager.resolvePermission(convId, permEvent.msg.permission.requestId, allowOpt.optionId, false);
    await runPromise;

    assert.equal(manager.isConversationRunning(convId), false);
    assert.equal(manager.getActiveTurnMessage(convId), null);
    assert.ok(
      userEvents.some(
        (e) =>
          e.uId === user.id &&
          e.msg.type === 'conversation_running' &&
          e.msg.conversationId === convId &&
          e.msg.running === false
      )
    );
  } finally {
    await manager.closeAll();
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('OpenCode auth normalization, OPENCODE_API_KEY isolation, and OpenCode Go gateway x-opencode-session header work end-to-end', async () => {
  const ocProvider = getProvider('opencode-acp');
  assert.ok(ocProvider);

  // opencode-login advertised by OpenCode ACP without type must resolve to terminal shell, not no-op agent RPC
  const normalized = normalizeAuthMethods([
    {
      id: 'opencode-login',
      name: 'Login with opencode',
      description: 'Run `opencode auth login` in the terminal',
    },
  ]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].type, 'terminal');
  assert.equal(normalized[0].isShellFallback, true);
  assert.equal(normalized[0].shellCommand, 'opencode auth login');

  // Merged methods expose OpenCode Go / Zen API Key first without duplicating terminal login
  const merged = mergeAuthMethods(normalized, ocProvider);
  assert.equal(merged[0].id, 'opencode-api-key');
  assert.deepEqual(merged[0].envVarNames, ['OPENCODE_API_KEY']);
  assert.equal(merged.filter((m) => m.id === 'opencode-cli-login').length, 0);
  assert.ok(merged.some((m) => m.id === 'opencode-login' && m.type === 'terminal'));

  // Stale cached opencode-login (type: 'agent') + /opt/acp-tools/ container path resolves to host installedToolDir
  const installedOcProvider = {
    ...ocProvider,
    command: '/opt/acp-tools/opencode/opencode',
    installedToolDir: '/app/data/tools/opencode/2.5.1',
  };
  const upgradedStale = mergeAuthMethods(
    [
      {
        id: 'opencode-login',
        name: 'Login with opencode',
        description: 'Run `opencode auth login` in the terminal',
        type: 'agent',
        shellCommand: '/opt/acp-tools/opencode/opencode auth login',
      },
    ],
    installedOcProvider
  );
  const loginMethod = upgradedStale.find((m) => m.id === 'opencode-login');
  assert.equal(loginMethod?.type, 'terminal');
  assert.equal(loginMethod?.isShellFallback, true);
  assert.equal(loginMethod?.shellCommand, '/app/data/tools/opencode/2.5.1/opencode auth login');

  const acc = upsertProviderAccount({
    id: `acc_oc_go_${Date.now()}`,
    providerId: ocProvider.id,
    label: 'OpenCode Go Test Account',
    priority: 1,
  });

  try {
    const flow = await startAccountLoginFlow(acc.id, 'opencode-api-key');
    assert.equal(flow.phase, 'waiting_user');
    assert.equal(flow.elicitationForm?.fields[0]?.name, 'OPENCODE_API_KEY');

    const completed = await respondToAuthFlow(flow.flowId, {
      action: 'accept',
      values: { OPENCODE_API_KEY: 'oc-go-secret-key-123' },
    });
    assert.equal(completed?.phase, 'completed');

    const saved = getProviderAccount(acc.id, true);
    assert.equal(saved?.env?.OPENCODE_API_KEY, 'oc-go-secret-key-123');
    assert.ok(!saved?.apiKey, 'OPENCODE_API_KEY must not be copied into generic OpenAI/Anthropic apiKey');

    const creds = getAccountCredentialEnvForContainer(saved);
    assert.ok(creds.env.XDG_STATE_HOME?.endsWith('/.local/state'));
    assert.ok(creds.env.XDG_CACHE_HOME?.endsWith('/.cache'));
    assert.equal(creds.env.OPENCODE_API_KEY, 'oc-go-secret-key-123');
    assert.ok(creds.secretKeys.includes('OPENCODE_API_KEY'));
    assert.equal(creds.gatewayCreds.openaiApiKey, undefined);
    assert.equal(creds.gatewayCreds.anthropicApiKey, undefined);
    assert.equal(creds.gatewayCreds.geminiApiKey, undefined);

    const isoEnv = buildIsolatedAccountEnv(saved);
    assert.ok(isoEnv.XDG_STATE_HOME);
    assert.ok(isoEnv.XDG_CACHE_HOME);

    // Logout clears OPENCODE_API_KEY cleanly
    const loggedOut = await logoutAccountAuth(acc.id);
    assert.equal(loggedOut.authState, 'unauthenticated');
    const afterLogout = getProviderAccount(acc.id, true);
    assert.equal(afterLogout?.env?.OPENCODE_API_KEY, undefined);

    // Gateway injects x-opencode-session header for opencode.ai endpoints
    const { createServer } = await import('node:http');
    let seenSessionHeader = null;
    let seenAuthHeader = null;
    const mockOpenCode = createServer((req, res) => {
      seenSessionHeader = req.headers['x-opencode-session'] ?? null;
      seenAuthHeader = req.headers.authorization ?? null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => mockOpenCode.listen(0, '127.0.0.1', r));
    const mockPort = mockOpenCode.address().port;

    const gwMod = await import('../dist/server/secret-gateway.js');
    const convId = `conv_oc_go_${Date.now()}`;
    const tok = gwMod.registerSessionGateway({
      conversationId: convId,
      userId: 'u_test',
      openaiApiKey: 'oc-go-direct-key',
      openaiBaseUrl: 'https://opencode.ai/zen/go/v1',
    });
    const origFetch = globalThis.fetch;
    let capturedUrl = '';
    globalThis.fetch = async (url, init) => {
      capturedUrl = String(url);
      return origFetch(`http://127.0.0.1:${mockPort}/chat/completions`, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
      });
    };
    try {
      const gwServer = createServer((req, res) => {
        void gwMod.handleGatewayHttp(req, res);
      });
      await new Promise((r) => gwServer.listen(0, '127.0.0.1', r));
      const gwPort = gwServer.address().port;
      try {
        const res = await origFetch(`http://127.0.0.1:${gwPort}/api/gateway/${tok}/openai/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
        });
        assert.equal(res.status, 200);
        assert.equal(capturedUrl, 'https://opencode.ai/zen/go/v1/chat/completions');
        assert.equal(seenSessionHeader, convId);
        assert.equal(seenAuthHeader, 'Bearer oc-go-direct-key');
      } finally {
        gwServer.close();
        gwMod.revokeConversationGateways(convId);
      }
    } finally {
      globalThis.fetch = origFetch;
      mockOpenCode.close();
    }
  } finally {
    deleteProviderAccount(acc.id);
  }
});

test('closeConversationSocketServer preserves socket directory inode across restarts', async () => {
  const gwMod = await import('../dist/server/secret-gateway.js');
  const convId = `conv_sock_inode_${Date.now()}`;
  const sockDir1 = await gwMod.ensureConversationSocketServer(convId, 'u_sock', (_req, res) => {
    res.end('ok');
  });
  const firstInode = statSync(sockDir1).ino;
  assert.equal(existsSync(join(sockDir1, 'gateway.sock')), true);

  await gwMod.closeConversationSocketServer(convId);
  assert.equal(existsSync(join(sockDir1, 'gateway.sock')), false);
  // Host directory must stay intact so existing Docker container /run/ensemble-ipc bind mounts keep working
  assert.equal(existsSync(sockDir1), true);
  assert.equal(statSync(sockDir1).ino, firstInode);

  const sockDir2 = await gwMod.ensureConversationSocketServer(convId, 'u_sock', (_req, res) => {
    res.end('ok');
  });
  assert.equal(sockDir2, sockDir1);
  assert.equal(statSync(sockDir2).ino, firstInode);
  assert.equal(existsSync(join(sockDir2, 'gateway.sock')), true);

  await gwMod.closeConversationSocketServer(convId);
  gwMod.removeConversationSocketDir(convId);
  assert.equal(existsSync(sockDir1), false);
});

test('PromptQueueCoordinator handles FIFO queuing, default steering, and explicit Stop', async () => {
  const { PromptQueueCoordinator } = await import('../dist/server/prompt-queue.js');
  const convId = `conv_q_${Date.now()}`;
  const executed = [];
  const cancellations = [];
  const queueSnapshots = [];
  let releaseCurrent = null;

  const coord = new PromptQueueCoordinator({
    steerTimeoutMs: 250,
    runTurn: async (item) => {
      executed.push({ phase: 'start', content: item.content });
      await new Promise((resolve) => {
        releaseCurrent = resolve;
      });
      executed.push({ phase: 'end', content: item.content });
    },
    cancelActiveTurn: async (cId, forceReset) => {
      cancellations.push({ cId, forceReset });
      if (releaseCurrent) {
        const done = releaseCurrent;
        releaseCurrent = null;
        done();
      }
    },
    onQueueUpdated: (_cId, queue) => {
      queueSnapshots.push(queue.map((q) => q.content));
    },
  });

  // Start Turn A, then Queue B, then Steer C -> C interrupts A and runs before queued B
  const r1 = await coord.submit(
    { conversationId: convId, userId: 'u1', content: 'Turn A', modelEntryId: 'm1' },
    'steer'
  );
  assert.equal(r1.action, 'started');

  const r2 = await coord.submit(
    { conversationId: convId, userId: 'u1', content: 'Queued B', modelEntryId: 'm1' },
    'queue'
  );
  assert.equal(r2.action, 'queued');
  assert.deepEqual(coord.getQueue(convId).map((q) => q.content), ['Queued B']);

  const r3 = await coord.submit(
    { conversationId: convId, userId: 'u1', content: 'Steer C', modelEntryId: 'm1' },
    'steer'
  );
  assert.equal(r3.action, 'steered');

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(cancellations.length, 1);
  // Turn A finished, Steer C is now active, Queued B waits cleanly
  assert.deepEqual(
    executed.map((e) => `${e.phase}:${e.content}`),
    ['start:Turn A', 'end:Turn A', 'start:Steer C']
  );

  // Finish Steer C normally -> Queued B starts automatically
  releaseCurrent();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(
    executed.map((e) => `${e.phase}:${e.content}`),
    ['start:Turn A', 'end:Turn A', 'start:Steer C', 'end:Steer C', 'start:Queued B']
  );

  // Queue D while B is active, then Stop -> B stops and Queued D stays paused until steered manually
  const r4 = await coord.submit(
    { conversationId: convId, userId: 'u1', content: 'Queued D', modelEntryId: 'm1' },
    'queue'
  );
  assert.equal(r4.action, 'queued');
  await coord.stop(convId);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(coord.isRunning(convId), false);
  assert.deepEqual(coord.getQueue(convId).map((q) => q.content), ['Queued D']);

  await coord.runQueuedNow(convId, r4.item.id, 'steer');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(coord.isRunning(convId), true);
  releaseCurrent();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(queueSnapshots.length >= 3);
});

test('AcpManager preserves tool_call_update content text and diffs alongside rawOutput', async () => {
  const user = createUser({
    username: `tcc_${Date.now()}`,
    email: `tcc_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_tcc_${Date.now()}`;
  createConversation({ id: convId, userId: user.id, title: 'Tool Content Test' });

  const scriptDir = mkdtempSync(join(tmpdir(), 'ensemble-mock-toolcontent-'));
  const agentScript = join(scriptDir, 'agent.mjs');
  writeFileSync(
    agentScript,
    `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  }
  if (msg.method === 'session/new') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_tcc_1' } });
  }
  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_tcc_1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc_ls_1',
          title: 'List workspace files',
          name: 'exec_command',
          kind: 'read',
          status: 'in_progress',
          rawInput: { cmd: 'ls -1' }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_tcc_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc_ls_1',
          status: 'completed',
          rawOutput: { exit_code: 0 },
          content: [
            { type: 'content', content: { type: 'text', text: 'hello_world.py\\nindex.html\\n' } },
            { type: 'diff', path: '/workspace/hello_world.py', oldText: 'x = 1', newText: 'x = 2' }
          ],
          locations: [{ path: '/workspace/hello_world.py', line: 1 }]
        }
      }
    });
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8'
  );

  const provId = `prov_tcc_${Date.now()}`;
  const modelId = `model_tcc_${Date.now()}`;
  const provider = upsertProvider({
    id: provId,
    name: 'Mock Tool Content Provider',
    kind: 'acp',
    command: process.execPath,
    args: [agentScript],
    enabled: true,
  });
  const modelEntry = upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-tool',
    displayName: 'Mock Tool Model',
    icon: 'acp',
    enabled: true,
  });

  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';
  const events = [];
  const manager = new AcpManager((cId, msg) => events.push({ cId, msg }));

  try {
    const assistantMsg = {
      id: `msg_tcc_a_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      modelEntryId: modelId,
      modelDisplayName: 'Mock Tool Model',
      isStreaming: true,
      createdAt: Date.now(),
    };
    saveMessage(assistantMsg);

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'List files',
      assistantMessage: assistantMsg,
    });

    const saved = listUserMessages(convId, user.id).find((m) => m.id === assistantMsg.id);
    assert.ok(saved);
    assert.equal(saved.toolCalls?.length, 1);
    const tc = saved.toolCalls[0];
    assert.deepEqual(tc.rawOutput, { exit_code: 0 });
    assert.equal(tc.locations?.[0]?.path, '/workspace/hello_world.py');
    assert.equal(tc.content?.length, 2);
    assert.equal(tc.content[0].type, 'text');
    assert.match(tc.content[0].text, /hello_world\.py/);
    assert.equal(tc.content[1].type, 'diff');
    assert.equal(tc.content[1].newText, 'x = 2');
  } finally {
    await manager.closeActiveAcpProcess(convId);
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    deleteModelEntry(modelId);
    deleteProvider(provId);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test('inferModelIcon and resolveModelProviderGroup detect popular AI lab logos and groups', () => {
  const cases = [
    ['claude-sonnet-4-5', 'claude', 'claude'],
    ['gpt-5.2-pro', 'openai', 'openai'],
    ['gemini-2.5-flash', 'gemini', 'gemini'],
    ['deepseek-r1', 'deepseek', 'deepseek'],
    ['qwen3-coder-plus', 'qwen', 'qwen'],
    ['glm-4.7-plus', 'glm', 'glm'],
    ['grok-3-mini', 'grok', 'grok'],
    ['kimi-k2-thinking', 'kimi', 'kimi'],
    ['minimax-m2', 'minimax', 'minimax'],
    ['command-r-plus', 'cohere', 'cohere'],
    ['sonar-reasoning-pro', 'perplexity', 'perplexity'],
    ['llama-3.3-70b', 'llama', 'meta'],
    ['meta-llama-3.1-70b', 'llama', 'meta'],
    ['muse-spark', 'muse', 'meta'],
    ['meta-muse-1', 'muse', 'meta'],
    ['hunyuan-turbo', 'hunyuan', 'hunyuan'],
    ['tencent/hunyuan-large', 'hunyuan', 'hunyuan'],
    ['opencode/hy4-flash-free', 'hunyuan', 'hunyuan'],
    ['opencode-go/hy4', 'hunyuan', 'hunyuan'],
    ['ocg/hy3', 'hunyuan', 'hunyuan'],
    ['gemini-4-hydrogen', 'gemini', 'gemini'],
    ['mimo-7b', 'mimo', 'mimo'],
    ['xiaomi/mimo-v2', 'mimo', 'mimo'],
    ['mistral-large-latest', 'mistral', 'mistral'],
    ['nemotron-70b', 'nvidia', 'nvidia'],
    ['phi-4', 'phi', 'phi'],
    ['amazon-nova-pro', 'nova', 'nova'],
  ];

  for (const [modelId, expectedIcon, expectedGroupKey] of cases) {
    const icon = inferModelIcon(modelId);
    assert.equal(icon, expectedIcon, `expected icon ${expectedIcon} for ${modelId}`);
    const group = resolveModelProviderGroup({ rawModelId: modelId, iconKey: icon });
    assert.equal(group.key, expectedGroupKey, `expected group ${expectedGroupKey} for ${modelId}`);
  }
  assert.equal(
    resolveModelProviderGroup({ rawModelId: 'np/tencent/hy4-flash:free', iconKey: 'hunyuan' }).label,
    'HY'
  );
  assert.equal(
    resolveModelProviderGroup({ rawModelId: 'nim/meta/muse-glimmer-30b', displayName: 'Muse Glimmer 30B', iconKey: 'sandbox' }).label,
    'Meta'
  );
  assert.equal(
    resolveModelProviderGroup({ displayName: 'HY4', iconKey: 'opencode' }).key,
    'hunyuan'
  );
  assert.equal(
    resolveModelProviderGroup({ rawModelId: 'opencode-go/hy4-flash', displayName: 'HY4 Flash', iconKey: 'opencode' }).label,
    'HY'
  );
  assert.equal(
    resolveModelProviderGroup({ rawModelId: 'opencode/big-pickle', displayName: 'Big Pickle', iconKey: 'opencode' }).key,
    'opencode'
  );
  assert.deepEqual(sortThinkingLevels(['low', 'medium', 'high', 'minimal']), [
    'minimal',
    'low',
    'medium',
    'high',
  ]);
  assert.deepEqual(
    sortThinkingLevels(['max', 'high', 'low', 'off', 'xhigh', 'minimal', 'medium', 'low']),
    ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  );
});

test('model accessScope enforces user vs admin_only vs hidden visibility and bulk edits', () => {
  const provId = `prov_perm_${Date.now()}`;
  upsertProvider({ id: provId, name: 'Perm Test Provider', kind: 'openai-compatible', enabled: true });

  const idAll = `mdl_all_${Date.now()}`;
  const idAdmin = `mdl_admin_${Date.now()}`;
  const idHidden = `mdl_hidden_${Date.now()}`;

  try {
    upsertModelEntry({
      id: idAll,
      providerId: provId,
      rawModelId: 'gpt-4o',
      accessScope: 'all',
      enabled: true,
    });
    upsertModelEntry({
      id: idAdmin,
      providerId: provId,
      rawModelId: 'claude-opus-4-1',
      accessScope: 'admin_only',
      enabled: true,
    });
    upsertModelEntry({
      id: idHidden,
      providerId: provId,
      rawModelId: 'glm-4.7',
      accessScope: 'hidden',
      enabled: false,
    });

    const userVisibleIds = new Set(listUserModels('user').map((m) => m.id));
    assert.equal(userVisibleIds.has(idAll), true);
    assert.equal(userVisibleIds.has(idAdmin), false);
    assert.equal(userVisibleIds.has(idHidden), false);

    const adminVisibleIds = new Set(listUserModels('admin').map((m) => m.id));
    assert.equal(adminVisibleIds.has(idAll), true);
    assert.equal(adminVisibleIds.has(idAdmin), true);
    assert.equal(adminVisibleIds.has(idHidden), false);

    const prov = getProvider(provId);
    const mAdmin = getModelEntry(idAdmin);
    const mHidden = getModelEntry(idHidden);
    assert.equal(canUserAccessModel('user', mAdmin, prov), false);
    assert.equal(canUserAccessModel('admin', mAdmin, prov), true);
    assert.equal(canUserAccessModel('admin', mHidden, prov), false);

    // Bulk update icon, permission, group, description, and temperature together
    const updated = bulkUpdateModels([idAll, idHidden], {
      iconKey: 'glm',
      providerGroup: 'Zhipu AI',
      description: 'Fast reasoning model',
      accessScope: 'admin_only',
      temperature: 0.4,
      systemPrompt: 'Bulk prompt active',
    });
    assert.equal(updated.length, 2);
    for (const m of updated) {
      assert.equal(m.iconKey, 'glm');
      assert.equal(m.providerGroup, 'Zhipu AI');
      assert.equal(m.description, 'Fast reasoning model');
      assert.equal(m.accessScope, 'admin_only');
      assert.equal(m.enabled, true);
      assert.equal(m.temperature, 0.4);
      assert.equal(m.systemPrompt, 'Bulk prompt active');
    }

    const clearedDesc = bulkUpdateModels([idAll], { description: null });
    assert.equal(clearedDesc[0]?.description, undefined);

    const adminAfterBulk = new Set(listUserModels('admin').map((m) => m.id));
    assert.equal(adminAfterBulk.has(idAll), true);
    assert.equal(adminAfterBulk.has(idHidden), true);

    const deletedCount = bulkDeleteModels([idAll, idAdmin, idHidden]);
    assert.equal(deletedCount, 3);
    assert.equal(getModelEntry(idAll), null);
  } finally {
    deleteModelEntry(idAll);
    deleteModelEntry(idAdmin);
    deleteModelEntry(idHidden);
    deleteProvider(provId);
  }
});

test('admin user management summarizes disk/container stats and supports email & password reset without exposing hashes', () => {
  const uname = `adm_user_${Date.now()}`;
  const created = createUser({
    username: uname,
    email: `${uname}@example.com`,
    passwordHash: hashPassword('InitialPass123!'),
    role: 'user',
  });
  const convRunningId = `conv_run_${Date.now()}`;
  const convStoppedId = `conv_stop_${Date.now()}`;

  try {
    createConversation({
      id: convRunningId,
      userId: created.id,
      title: 'Running Chat',
      modelEntryId: 'gpt-4o',
    });
    updateConversation(convRunningId, created.id, { containerStatus: 'ready' });

    createConversation({
      id: convStoppedId,
      userId: created.id,
      title: 'Stopped Chat',
      modelEntryId: 'gpt-4o',
    });
    updateConversation(convStoppedId, created.id, { containerStatus: 'stopped' });

    saveMessage({
      id: `msg_stat_${Date.now()}`,
      conversationId: convRunningId,
      userId: created.id,
      role: 'user',
      content: 'hello stats',
      createdAt: Date.now(),
    });

    const wsDir = getUserWorkspaceDir(created.id, convRunningId);
    writeFileSync(join(wsDir, 'artifact.txt'), '0123456789abcdef', 'utf8');

    const summaries = listAdminUsers();
    const summary = summaries.find((u) => u.id === created.id);
    assert.ok(summary);
    assert.equal(summary.conversationCount, 2);
    assert.equal(summary.messageCount, 1);
    assert.equal(summary.containersRunning, 1);
    assert.equal(summary.containersStopped, 1);
    assert.ok(summary.diskUsageBytes >= 16);
    assert.equal('passwordHash' in summary, false);
    assert.equal('password_hash' in summary, false);

    const updatedEmailUser = updateUserEmail(created.id, `updated_${uname}@example.com`);
    assert.equal(updatedEmailUser?.email, `updated_${uname}@example.com`);

    const resetOk = updateUserPassword(created.id, hashPassword('BrandNewSecret99!'));
    assert.equal(resetOk, true);

    const authRow = getUserByEmailOrUsername(`updated_${uname}@example.com`);
    assert.ok(authRow);
    assert.equal(verifyPassword('BrandNewSecret99!', authRow.passwordHash), true);
    assert.equal(verifyPassword('InitialPass123!', authRow.passwordHash), false);
  } finally {
    deleteUserConversation(convRunningId, created.id);
    deleteUserConversation(convStoppedId, created.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(created.id);
  }
});

test('custom MCP servers support pre_authenticated and per-user credentials with access scopes', () => {
  const userA = createUser({
    username: `mcp_uA_${Date.now()}`,
    email: `mcp_uA_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const adminU = createUser({
    username: `mcp_adm_${Date.now()}`,
    email: `mcp_adm_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'admin',
  });

  const sharedSrv = upsertMcpServer({
    name: 'Playwright Shared',
    description: 'Headless browser',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    authMode: 'pre_authenticated',
    sharedSecret: { bearerToken: 'super-secret-shared-token' },
    accessScope: 'all',
    enabled: true,
    defaultEnabled: true,
  });

  const userCredSrv = upsertMcpServer({
    name: 'GitHub User MCP',
    description: 'User PAT server',
    transport: 'http',
    url: 'https://api.example.com/mcp',
    authMode: 'user_credentials',
    credentialFields: [
      { key: 'bearerToken', label: 'Personal Token', target: 'bearer', secret: true, required: true },
    ],
    accessScope: 'all',
    enabled: true,
    defaultEnabled: true,
  });

  const adminOnlySrv = upsertMcpServer({
    name: 'Admin Ops MCP',
    transport: 'http',
    url: 'https://ops.example.com/mcp',
    authMode: 'none',
    accessScope: 'admin_only',
    enabled: true,
    defaultEnabled: true,
  });

  try {
    // Public view strips shared secrets while keeping hasSecret flag
    const pubShared = getMcpServer(sharedSrv.id, false);
    assert.ok(pubShared);
    assert.equal(pubShared.sharedSecret?.hasSecret, true);
    assert.equal(pubShared.sharedSecret?.bearerToken, undefined);

    // Internal view decrypts shared secret
    const privShared = getMcpServer(sharedSrv.id, true);
    assert.equal(privShared?._decryptedSharedSecret?.bearerToken, 'super-secret-shared-token');

    // User A does NOT see admin-configured servers until installed from the MCP Marketplace
    const listA0 = listUserMcpServers(userA.id, 'user');
    assert.equal(listA0.some((s) => s.id === sharedSrv.id), false);
    assert.equal(listA0.some((s) => s.id === userCredSrv.id), false);
    assert.equal(listA0.some((s) => s.id === adminOnlySrv.id), false);
    assert.equal(
      resolveActiveCustomMcpServerIds({ userId: userA.id, userRole: 'user' }).includes(sharedSrv.id),
      false
    );

    // Marketplace exposes eligible published servers to User A (not admin_only)
    const mktA1 = listMarketplaceMcpServers(userA.id, 'user');
    assert.equal(mktA1.some((s) => s.id === sharedSrv.id && !s.installed), true);
    assert.equal(mktA1.some((s) => s.id === userCredSrv.id && !s.installed), true);
    assert.equal(mktA1.some((s) => s.id === adminOnlySrv.id), false);
    assert.equal(canUserAccessMcpServer('user', adminOnlySrv, userA.id), false);
    assert.equal(canUserAccessMcpServer('admin', adminOnlySrv, adminU.id), true);

    // User A installs shared & user-cred servers from Marketplace
    installMarketplaceMcpServer(userA.id, sharedSrv.id);
    installMarketplaceMcpServer(userA.id, userCredSrv.id);

    const listA1 = listUserMcpServers(userA.id, 'user');
    assert.equal(listA1.some((s) => s.id === sharedSrv.id && s.userStatus === 'ready_shared'), true);
    assert.equal(listA1.some((s) => s.id === userCredSrv.id && s.userStatus === 'needs_setup'), true);
    assert.equal(
      resolveActiveCustomMcpServerIds({ userId: userA.id, userRole: 'user' }).includes(sharedSrv.id),
      true
    );

    // User A sets up per-user credentials; Admin still has NOT installed them and sees adminOnly in Marketplace
    upsertUserMcpCredential({
      userId: userA.id,
      serverId: userCredSrv.id,
      creds: { values: { bearerToken: 'user-a-pat' } },
      status: 'connected',
      accountLabel: 'userA-pat',
    });

    const listA2 = listUserMcpServers(userA.id, 'user');
    const aUserSrv = listA2.find((s) => s.id === userCredSrv.id);
    assert.equal(aUserSrv?.userStatus, 'connected');
    assert.equal(aUserSrv?.accountLabel, 'userA-pat');

    const mktAdm = listMarketplaceMcpServers(adminU.id, 'admin');
    assert.equal(mktAdm.some((s) => s.id === adminOnlySrv.id && !s.installed), true);
    installMarketplaceMcpServer(adminU.id, userCredSrv.id);
    installMarketplaceMcpServer(adminU.id, adminOnlySrv.id);
    const listAdm = listUserMcpServers(adminU.id, 'admin');
    assert.equal(listAdm.find((s) => s.id === userCredSrv.id)?.userStatus, 'needs_setup');
    assert.equal(listAdm.some((s) => s.id === adminOnlySrv.id), true);

    // Personal user MCP server is strictly isolated to ownerUserId and absent from admin listAllMcpServers
    const personalSrv = upsertMcpServer({
      ownerUserId: userA.id,
      name: 'User A Private MCP',
      transport: 'http',
      url: 'https://mcp.example.com/v1',
      authMode: 'none',
      enabled: true,
      defaultEnabled: true,
    });
    assert.equal(listAllMcpServers(false).some((s) => s.id === personalSrv.id), false);
    assert.equal(listUserMcpServers(userA.id, 'user').some((s) => s.id === personalSrv.id && s.isPersonal), true);
    assert.equal(listUserMcpServers(adminU.id, 'admin').some((s) => s.id === personalSrv.id), false);
    assert.equal(canUserAccessMcpServer('admin', personalSrv, adminU.id), false);
    assert.equal(isSafeUserMcpUrl('https://mcp.example.com/v1'), true);
    assert.equal(isSafeUserMcpUrl('http://127.0.0.1:3001/mcp'), false);
    assert.equal(isSafeUserMcpUrl('http://localhost:8080/mcp'), false);
    assert.equal(isSafeUserMcpUrl('http://192.168.1.10/mcp'), false);

    // Default enables both personalSrv and sharedSrv; Settings default can disable sharedSrv
    const defaultActive = resolveActiveCustomMcpServerIds({ userId: userA.id, userRole: 'user' });
    assert.equal(defaultActive.includes(sharedSrv.id), true);
    assert.equal(defaultActive.includes(personalSrv.id), true);
    upsertUserMcpCredential({ userId: userA.id, serverId: sharedSrv.id, disabled: true });
    const afterSettingsDisable = resolveActiveCustomMcpServerIds({ userId: userA.id, userRole: 'user' });
    assert.equal(afterSettingsDisable.includes(sharedSrv.id), false);
    assert.equal(afterSettingsDisable.includes(personalSrv.id), true);

    // Per-chat override can re-enable sharedSrv and disable personalSrv for that chat only
    const chatConv = createConversation({
      id: `conv_mcp_${Date.now()}`,
      userId: userA.id,
      title: 'Per Chat MCP',
      mcpServerIds: [sharedSrv.id],
    });
    assert.deepEqual(chatConv.mcpServerIds, [sharedSrv.id]);
    assert.deepEqual(
      resolveActiveCustomMcpServerIds({
        userId: userA.id,
        userRole: 'user',
        explicitConversationServerIds: chatConv.mcpServerIds,
      }),
      [sharedSrv.id]
    );
    // Empty array disables all custom MCP servers for that chat
    const mutedChat = updateConversation(chatConv.id, userA.id, { mcpServerIds: [] });
    assert.deepEqual(
      resolveActiveCustomMcpServerIds({
        userId: userA.id,
        userRole: 'user',
        explicitConversationServerIds: mutedChat?.mcpServerIds ?? null,
      }),
      []
    );
    // Resetting to null falls back to Settings defaults
    const resetChat = updateConversation(chatConv.id, userA.id, { mcpServerIds: null });
    assert.equal(resetChat?.mcpServerIds, null);
    assert.equal(
      resolveActiveCustomMcpServerIds({
        userId: userA.id,
        userRole: 'user',
        explicitConversationServerIds: resetChat?.mcpServerIds ?? null,
      }).includes(personalSrv.id),
      true
    );
    deleteUserConversation(chatConv.id, userA.id);

    deleteMcpServer(personalSrv.id);
    deleteUserMcpCredential(userA.id, userCredSrv.id);
    const listA3 = listUserMcpServers(userA.id, 'user');
    assert.equal(listA3.find((s) => s.id === userCredSrv.id)?.userStatus, 'needs_setup');

    uninstallMarketplaceMcpServer(userA.id, sharedSrv.id);
    assert.equal(listUserMcpServers(userA.id, 'user').some((s) => s.id === sharedSrv.id), false);
  } finally {
    deleteMcpServer(sharedSrv.id);
    deleteMcpServer(userCredSrv.id);
    deleteMcpServer(adminOnlySrv.id);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(userA.id, adminU.id);
  }
});

test('personal and global agents, knowledge files, xhigh thinking, and per-user hidden models', () => {
  const user1 = createUser({
    username: `ag_u1_${Date.now()}`,
    email: `ag_u1_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const user2 = createUser({
    username: `ag_u2_${Date.now()}`,
    email: `ag_u2_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const adminU = createUser({
    username: `ag_adm_${Date.now()}`,
    email: `ag_adm_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'admin',
  });

  const provId = `prov_ag_${Date.now()}`;
  const baseModelId = `mdl_ag_base_${Date.now()}`;
  upsertProvider({ id: provId, name: 'Agent Base Provider', kind: 'anthropic', enabled: true });
  upsertModelEntry({
    id: baseModelId,
    providerId: provId,
    rawModelId: 'claude-opus-4-6',
    thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh'],
    defaultThinkingLevel: 'xhigh',
    accessScope: 'all',
    enabled: true,
  });

  const personalAgent = upsertAgent({
    ownerUserId: user1.id,
    isGlobal: false,
    name: 'My Code Reviewer',
    description: 'Reviews diffs carefully',
    iconKey: 'agent',
    baseModelId,
    systemPrompt: 'Focus on security bugs.',
    temperature: 0.2,
    defaultThinkingLevel: 'xhigh',
    enabledTools: {
      workspaceRead: true,
      workspaceWrite: false,
      terminal: false,
      ports: false,
      artifacts: true,
      mcpServerIds: null,
    },
    enabled: true,
  });

  const globalAllAgent = upsertAgent({
    ownerUserId: adminU.id,
    isGlobal: true,
    accessScope: 'all',
    name: 'Shared Architect',
    baseModelId,
    systemPrompt: 'Design scalable systems.',
    defaultThinkingLevel: 'high',
    enabled: true,
  });

  const globalAdminAgent = upsertAgent({
    ownerUserId: adminU.id,
    isGlobal: true,
    accessScope: 'admin_only',
    name: 'Admin Auditor',
    baseModelId,
    systemPrompt: 'Audit host operations.',
    enabled: true,
  });

  const convId = `conv_ag_${Date.now()}`;
  createConversation({ id: convId, userId: user1.id, title: 'Agent Files Test', modelEntryId: personalAgent.id });

  try {
    const savedFile = saveAgentFile({
      agentId: personalAgent.id,
      filename: 'checklist.md',
      mimeType: 'text/markdown',
      data: Buffer.from('# Security Checklist\n- Check tenant isolation\n', 'utf8'),
    });
    assert.equal(listAgentFiles(personalAgent.id).length, 1);

    const copiedPaths = syncAgentFilesToWorkspace({
      agentId: personalAgent.id,
      userId: user1.id,
      conversationId: convId,
    });
    assert.deepEqual(copiedPaths, ['/workspace/agent-files/checklist.md']);

    const addon = buildAgentContextAddon({ agent: personalAgent, workspaceCwd: '/workspace' });
    assert.match(addon, /workspace file writing\/editing, terminal\/shell execution, port forwarding/);
    assert.match(addon, /Security Checklist/);

    // User 1 sees base model + personal agent ("Your Agents") + globalAllAgent ("Shared Agents"), not globalAdminAgent
    const u1Models = listUserModelsAndAgents(user1.id, 'user', false);
    const u1Personal = u1Models.find((m) => m.id === personalAgent.id);
    assert.equal(u1Personal?.providerGroup, 'Your Agents');
    assert.equal(u1Personal?.defaultThinkingLevel, 'xhigh');
    assert.equal(u1Personal?.thinkingLevels?.includes('xhigh'), true);
    assert.equal(u1Models.some((m) => m.id === globalAllAgent.id && m.providerGroup === 'Shared Agents'), true);
    assert.equal(u1Models.some((m) => m.id === globalAdminAgent.id), false);

    // User 2 cannot see User 1's personal agent
    const u2Models = listUserModelsAndAgents(user2.id, 'user', false);
    assert.equal(u2Models.some((m) => m.id === personalAgent.id), false);
    assert.equal(resolveModelOrAgentForUser(personalAgent.id, user2.id, 'user'), null);

    // Admin sees globalAdminAgent
    const admModels = listUserModelsAndAgents(adminU.id, 'admin', false);
    assert.equal(admModels.some((m) => m.id === globalAdminAgent.id), true);

    // Per-user model hiding affects only User 1
    setUserModelHidden(user1.id, baseModelId, true);
    setUserModelHidden(user1.id, personalAgent.id, true);
    const u1Filtered = listUserModelsAndAgents(user1.id, 'user', false);
    assert.equal(u1Filtered.some((m) => m.id === baseModelId), false);
    assert.equal(u1Filtered.some((m) => m.id === personalAgent.id), false);
    assert.equal(u1Filtered.some((m) => m.id === globalAllAgent.id), true);

    const u1WithHidden = listUserModelsAndAgents(user1.id, 'user', true);
    assert.equal(u1WithHidden.find((m) => m.id === baseModelId)?.isHidden, true);
    assert.equal(u1WithHidden.find((m) => m.id === personalAgent.id)?.isHidden, true);

    // User 2 still sees baseModelId
    assert.equal(listUserModelsAndAgents(user2.id, 'user', false).some((m) => m.id === baseModelId), true);

    setUserHiddenModelIds(user1.id, []);
    assert.equal(listUserModelsAndAgents(user1.id, 'user', false).some((m) => m.id === baseModelId), true);

    assert.equal(deleteAgentFile(savedFile.id, personalAgent.id), true);
  } finally {
    deleteAgent(personalAgent.id);
    deleteAgent(globalAllAgent.id);
    deleteAgent(globalAdminAgent.id);
    deleteUserConversation(convId, user1.id);
    deleteModelEntry(baseModelId);
    deleteProvider(provId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(user1.id, user2.id, adminU.id);
  }
});

test('AcpManager rotates to backup account when ACP streams quota message as end_turn text', async () => {
  const { isRateLimitResponseText, parseResetTimeMs } = await import('../dist/server/account-rotator.js');
  assert.equal(
    isRateLimitResponseText(
      '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h41m53s.',
      0
    ),
    true
  );
  assert.equal(
    isRateLimitResponseText(
      'Here is how you handle individual quota reached errors in your app...',
      0
    ),
    false
  );
  const resetAt = parseResetTimeMs('Resets in 2h41m53s.', 60);
  const deltaSec = Math.round((resetAt - Date.now()) / 1000);
  assert.ok(deltaSec >= 9700 && deltaSec <= 9730, `expected ~9713s, got ${deltaSec}s`);

  const user = createUser({
    username: `rot_${Date.now()}`,
    email: `rot_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });

  const scriptDir = mkdtempSync(join(tmpdir(), 'ensemble-mock-quota-'));
  const agentScript = join(scriptDir, 'agent.mjs');
  writeFileSync(
    agentScript,
    `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  }
  if (msg.method === 'session/new') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_rot_' + (process.env.MOCK_ACC || 'none') } });
  }
  if (msg.method === 'session/prompt') {
    const accTag = process.env.MOCK_ACC || 'unknown';
    const text = accTag === 'acc1'
      ? '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h41m53s.'
      : 'Success from ' + accTag;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_rot_' + accTag,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      }
    });
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8'
  );

  const provId = `prov_rot_${Date.now()}`;
  const modelId = `mdl_rot_${Date.now()}`;
  const acc1Id = `acc_rot_1_${Date.now()}`;
  const acc2Id = `acc_rot_2_${Date.now()}`;
  const convId = `conv_rot_${Date.now()}`;

  const provider = upsertProvider({
    id: provId,
    name: 'Mock Quota ACP',
    kind: 'acp',
    command: process.execPath,
    args: [agentScript],
    rateLimitSwitchDelaySeconds: 0,
    enabled: true,
  });
  const modelEntry = upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-quota-model',
    enabled: true,
  });
  upsertProviderAccount({
    id: acc1Id,
    providerId: provId,
    label: 'Antigravity 1',
    priority: 1,
    env: { MOCK_ACC: 'acc1' },
    status: 'active',
  });
  upsertProviderAccount({
    id: acc2Id,
    providerId: provId,
    label: 'Antigravity 2',
    priority: 2,
    env: { MOCK_ACC: 'acc2' },
    status: 'active',
  });
  createConversation({ id: convId, userId: user.id, title: 'Quota Failover', modelEntryId: modelId });

  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';
  const events = [];
  const manager = new AcpManager((cId, msg) => events.push({ cId, msg }));

  try {
    const assistantMsg = {
      id: `msg_rot_a_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      modelEntryId: modelId,
      modelDisplayName: 'Mock Quota Model',
      isStreaming: true,
      createdAt: Date.now(),
    };
    saveMessage(assistantMsg);

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Hello?',
      assistantMessage: assistantMsg,
    });

    const saved = listUserMessages(convId, user.id).find((m) => m.id === assistantMsg.id);
    assert.equal(saved?.content, 'Success from acc2');
    assert.equal(getProviderAccount(acc1Id)?.status, 'rate_limited');
    assert.equal(getProviderAccount(acc2Id)?.status, 'active');
    assert.equal(
      events.some((e) => e.msg.type === 'message_snapshot' && e.msg.replace === true),
      true
    );
  } finally {
    await manager.closeActiveAcpProcess(convId);
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    deleteProviderAccount(acc1Id);
    deleteProviderAccount(acc2Id);
    deleteModelEntry(modelId);
    deleteProvider(provId);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test('extractTasksFromToolCall and parseMarkdownPlanEntries normalize agy and ACP task updates', () => {
  const stepTasks = extractTasksFromToolCall('update_steps', {
    steps: [
      { title: 'Inspect codebase', status: 'done' },
      { title: 'Implement tasks UI', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
      { title: 'Optional check', status: 'skipped' },
    ],
  });
  assert.ok(stepTasks);
  assert.equal(stepTasks.length, 4);
  assert.deepEqual(
    stepTasks.map((t) => [t.content, t.status]),
    [
      ['Inspect codebase', 'completed'],
      ['Implement tasks UI', 'in_progress'],
      ['Run tests', 'pending'],
      ['Optional check', 'cancelled'],
    ]
  );

  const todoTasks = extractTasksFromToolCall('TodoWrite', {
    todos: [
      { content: 'Build API', status: 'in_progress', activeForm: 'Building API routes', priority: 'high' },
      { content: 'Write docs', status: 'pending', priority: 'low' },
    ],
  });
  assert.ok(todoTasks);
  assert.equal(todoTasks[0]?.activeForm, 'Building API routes');
  assert.equal(todoTasks[0]?.priority, 'high');

  const tb1 = extractTasksFromToolCall(
    'task_boundary',
    { TaskName: 'Researching files', TaskStatus: 'Scanning server/' },
    []
  );
  assert.ok(tb1);
  assert.equal(tb1[0]?.status, 'in_progress');
  const tb2 = extractTasksFromToolCall(
    'task_boundary',
    { TaskName: 'Editing UI', TaskStatus: 'Updating components' },
    tb1
  );
  assert.ok(tb2);
  assert.equal(tb2[0]?.status, 'completed');
  assert.equal(tb2[1]?.status, 'in_progress');

  const mdTasks = parseMarkdownPlanEntries(
    '- [x] Step 1\n- [/] Step 2\n- [ ] Step 3\n- [-] Step 4',
    'plan-1'
  );
  assert.deepEqual(
    mdTasks.map((t) => [t.content, t.status, t.planId]),
    [
      ['Step 1', 'completed', 'plan-1'],
      ['Step 2', 'in_progress', 'plan-1'],
      ['Step 3', 'pending', 'plan-1'],
      ['Step 4', 'cancelled', 'plan-1'],
    ]
  );

  const prevTasksEnabled = getSiteSettings().tasksEnabled;
  assert.equal(typeof prevTasksEnabled, 'boolean');
  updateSiteSettings({ tasksEnabled: false });
  assert.equal(getSiteSettings().tasksEnabled, false);
  updateSiteSettings({ tasksEnabled: prevTasksEnabled });
});

test('custom prompts isolate personal user prompts while sharing server-wide admin prompts', () => {
  const adm = createUser({
    username: `prm_adm_${Date.now()}`,
    email: `prm_adm_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'admin',
  });
  const u1 = createUser({
    username: `prm_u1_${Date.now()}`,
    email: `prm_u1_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const u2 = createUser({
    username: `prm_u2_${Date.now()}`,
    email: `prm_u2_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });

  const serverWide = upsertCustomPrompt({
    ownerUserId: adm.id,
    isGlobal: true,
    accessScope: 'all',
    name: 'Code Review',
    description: 'Server-wide review prompt',
    content: 'Review: {{input}}',
    enabled: true,
  });
  const adminOnly = upsertCustomPrompt({
    ownerUserId: adm.id,
    isGlobal: true,
    accessScope: 'admin_only',
    name: 'Admin Audit',
    content: 'Audit ops',
    enabled: true,
  });
  const admPrivate = upsertCustomPrompt({
    ownerUserId: adm.id,
    isGlobal: false,
    name: 'Admin Personal',
    content: 'Private admin note',
    enabled: true,
  });
  const u1Private = upsertCustomPrompt({
    ownerUserId: u1.id,
    isGlobal: false,
    name: 'U1 Secret Prompt',
    content: 'User 1 prompt',
    enabled: true,
  });

  try {
    assert.equal(serverWide.slug, 'code-review');

    const u1List = listUserPrompts(u1.id, 'user');
    assert.equal(u1List.some((p) => p.id === serverWide.id), true);
    assert.equal(u1List.some((p) => p.id === u1Private.id), true);
    assert.equal(u1List.some((p) => p.id === adminOnly.id), false);
    assert.equal(u1List.some((p) => p.id === admPrivate.id), false);

    const u2List = listUserPrompts(u2.id, 'user');
    assert.equal(u2List.some((p) => p.id === serverWide.id), true);
    assert.equal(u2List.some((p) => p.id === u1Private.id), false);

    const admList = listUserPrompts(adm.id, 'admin');
    assert.equal(admList.some((p) => p.id === adminOnly.id), true);
    assert.equal(admList.some((p) => p.id === admPrivate.id), true);
    assert.equal(admList.some((p) => p.id === u1Private.id), false);

    assert.equal(listAdminPrompts(adm.id).some((p) => p.id === u1Private.id), false);
  } finally {
    deleteCustomPrompt(serverWide.id);
    deleteCustomPrompt(adminOnly.id);
    deleteCustomPrompt(admPrivate.id);
    deleteCustomPrompt(u1Private.id);
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(adm.id, u1.id, u2.id);
  }
});

test('skills support server-wide vs personal isolation, per-user toggling, and SKILL.md workspace syncing', () => {
  const adm = createUser({
    username: `sk_adm_${Date.now()}`,
    email: `sk_adm_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'admin',
  });
  const u1 = createUser({
    username: `sk_u1_${Date.now()}`,
    email: `sk_u1_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const u2 = createUser({
    username: `sk_u2_${Date.now()}`,
    email: `sk_u2_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const convId = `conv_sk_${Date.now()}`;
  createConversation({
    id: convId,
    userId: u1.id,
    title: 'Skill Test',
    modelEntryId: 'model-ensemble-sandbox-pro',
  });

  const serverSkill = upsertSkill({
    ownerUserId: adm.id,
    isGlobal: true,
    accessScope: 'all',
    name: 'TS Hardening',
    description: 'Strict TypeScript patterns',
    instructions: '# TS Hardening\nAlways validate inputs.',
    enabled: true,
  });
  const adminSkill = upsertSkill({
    ownerUserId: adm.id,
    isGlobal: true,
    accessScope: 'admin_only',
    name: 'Infra Playbook',
    instructions: 'Admin infra only',
    enabled: true,
  });
  const u1Skill = upsertSkill({
    ownerUserId: u1.id,
    isGlobal: false,
    name: 'My Skill',
    instructions: 'Personal user skill rules',
    enabled: true,
  });

  try {
    const u1Skills = listUserSkills(u1.id, 'user');
    assert.equal(u1Skills.some((s) => s.id === serverSkill.id), true);
    assert.equal(u1Skills.some((s) => s.id === u1Skill.id), true);
    assert.equal(u1Skills.some((s) => s.id === adminSkill.id), false);

    const u2Skills = listUserSkills(u2.id, 'user');
    assert.equal(u2Skills.some((s) => s.id === serverSkill.id), true);
    assert.equal(u2Skills.some((s) => s.id === u1Skill.id), false);

    // Sync into u1 workspace and verify SKILL.md + context addon
    const synced = syncUserSkillsToWorkspace({
      userId: u1.id,
      userRole: 'user',
      conversationId: convId,
    });
    assert.equal(synced.length >= 2, true);
    const wsDir = getUserWorkspaceDir(u1.id, convId);
    const agentsSkillMd = readFileSync(
      join(wsDir, '.agents', 'skills', serverSkill.slug, 'SKILL.md'),
      'utf8'
    );
    const claudeSkillMd = readFileSync(
      join(wsDir, '.claude', 'skills', u1Skill.slug, 'SKILL.md'),
      'utf8'
    );
    assert.ok(agentsSkillMd.includes('Always validate inputs.'));
    assert.ok(claudeSkillMd.includes('Personal user skill rules'));

    const addon = buildSkillsContextAddon({
      userId: u1.id,
      userRole: 'user',
      workspaceCwd: '/workspace',
    });
    assert.ok(addon.includes(serverSkill.slug));
    assert.ok(addon.includes(u1Skill.slug));

    // User 1 disables serverSkill; User 2 still has it active and u1 workspace cleans it up
    setUserSkillEnabled(u1.id, serverSkill.id, false);
    assert.equal(listUserSkills(u1.id, 'user').find((s) => s.id === serverSkill.id)?.userDisabled, true);
    assert.equal(listUserSkills(u2.id, 'user').find((s) => s.id === serverSkill.id)?.userDisabled, false);
    syncUserSkillsToWorkspace({ userId: u1.id, userRole: 'user', conversationId: convId });
    assert.equal(existsSync(join(wsDir, '.agents', 'skills', serverSkill.slug)), false);
  } finally {
    deleteSkill(serverSkill.id);
    deleteSkill(adminSkill.id);
    deleteSkill(u1Skill.id);
    deleteUserConversation(convId, u1.id);
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(adm.id, u1.id, u2.id);
  }
});

test('projects isolate user folders, mount /workspace/project read-write for nested chats, and inject context', () => {
  const u1 = createUser({
    username: `prj_u1_${Date.now()}`,
    email: `prj_u1_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const u2 = createUser({
    username: `prj_u2_${Date.now()}`,
    email: `prj_u2_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });

  const proj = upsertProject({
    userId: u1.id,
    name: 'Apollo Launch',
    description: 'Launch website & roadmap',
    instructions: 'Always follow brand colors and keep plan.md updated.',
  });
  const convId = `conv_prj_${Date.now()}`;
  const conv = createConversation({
    id: convId,
    userId: u1.id,
    projectId: proj.id,
    title: 'Design Discussion',
    modelEntryId: 'model-ensemble-sandbox-pro',
  });

  try {
    // Tenant separation: u2 cannot see or overwrite u1's project
    assert.equal(getUserProject(proj.id, u2.id), null);
    assert.equal(listUserProjects(u2.id).some((p) => p.id === proj.id), false);
    assert.throws(() =>
      upsertProject({ id: proj.id, userId: u2.id, name: 'Hijack' })
    );

    // Add plan, image, and folder inside project
    writeProjectTextFile(u1.id, proj.id, 'plan.md', '# Launch Plan\n- [ ] Ship v1');
    createProjectDirectory(u1.id, proj.id, 'assets');
    writeProjectUploadedFile(
      u1.id,
      proj.id,
      'assets',
      'logo.png',
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      1024 * 1024
    );

    assert.equal(listProjectDirectory(u1.id, proj.id).entries.length, 2);
    assert.equal(readProjectFileContent(u1.id, proj.id, 'plan.md').content.includes('Ship v1'), true);

    // Nested chat sees project/ at /workspace root and can read & edit /workspace/project/plan.md
    const wsRoot = listWorkspaceDirectory(u1.id, conv.id);
    assert.equal(wsRoot.entries.some((e) => e.name === 'project' && e.isDirectory), true);
    writeWorkspaceTextFile(u1.id, conv.id, 'project/plan.md', '# Launch Plan\n- [x] Ship v1');
    assert.equal(
      readProjectFileContent(u1.id, proj.id, 'plan.md').content.includes('[x] Ship v1'),
      true
    );

    // mapContainerPathToHost resolves /workspace/project safely and blocks traversal
    const projHostDir = getProjectWorkspaceDir(u1.id, proj.id);
    const wsHostDir = getUserWorkspaceDir(u1.id, conv.id);
    const mappedPlan = mapContainerPathToHost('/workspace', wsHostDir, '/workspace/project/plan.md', {
      containerPath: '/workspace/project',
      hostDir: projHostDir,
    });
    assert.equal(readFileSync(mappedPlan, 'utf8').includes('[x] Ship v1'), true);
    assert.throws(() =>
      mapContainerPathToHost('/workspace', wsHostDir, '/workspace/project/../../etc/passwd', {
        containerPath: '/workspace/project',
        hostDir: projHostDir,
      })
    );

    // Context addon includes instructions and project files
    const addon = buildProjectContextAddon({
      userId: u1.id,
      projectId: proj.id,
      workspaceCwd: '/workspace',
    });
    assert.ok(addon.includes('Apollo Launch'));
    assert.ok(addon.includes('Always follow brand colors'));
    assert.ok(addon.includes('/workspace/project/plan.md'));

    deleteProjectEntry(u1.id, proj.id, 'assets/logo.png');
    assert.equal(listProjectDirectory(u1.id, proj.id, 'assets').entries.length, 0);
  } finally {
    deleteUserProject(proj.id, u1.id, true);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(u1.id, u2.id);
  }
});

test('custom MCP connects over Streamable HTTP (with session recovery) and legacy HTTP+SSE without commands', async () => {
  const { createServer } = await import('node:http');
  const selfPort = String(process.env.PORT || '3001');
  assert.equal(isSafeOutboundUrl('https://mcp.example.com/mcp'), true);
  assert.equal(isSafeOutboundUrl('http://playwright-mcp:8931/mcp'), true);
  assert.equal(isSafeOutboundUrl('http://host.docker.internal:8931/mcp'), true);
  assert.equal(isSafeOutboundUrl('http://127.0.0.1:8931/mcp'), true);
  assert.equal(isSafeOutboundUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafeOutboundUrl(`http://127.0.0.1:${selfPort}/api/mcp/ensemble`), false);
  assert.equal(isSafeUserMcpUrl('https://mcp.example.com/mcp'), true);
  assert.equal(isSafeUserMcpUrl('http://playwright-mcp:8931/mcp'), false);
  assert.equal(isSafeUserMcpUrl('http://127.0.0.1:8931/mcp'), false);
  assert.equal(isSafeUserMcpUrl('http://host.docker.internal:8931/mcp'), false);

  // 1) Streamable HTTP mock MCP server requiring Mcp-Session-Id + notifications/initialized
  let currentSid = 'sid-1';
  let sawInitialized = false;
  const httpSrv = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (body.method === 'initialize') {
        sawInitialized = false;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': currentSid,
        });
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'http-mock' } },
          })}\n\n`
        );
        return;
      }
      if (req.headers['mcp-session-id'] !== currentSid) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? null, error: { code: -32000, message: 'Session expired' } }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        sawInitialized = true;
        res.writeHead(202).end();
        return;
      }
      if (!sawInitialized) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not initialized' }));
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { tools: [{ name: 'http_ping', description: 'Ping over Streamable HTTP' }] },
          })
        );
        return;
      }
      if (body.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: `pong:${body.params?.name}` }] },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => httpSrv.listen(0, '127.0.0.1', r));
  const httpAddr = httpSrv.address();
  const httpPort = typeof httpAddr === 'object' && httpAddr ? httpAddr.port : 0;

  // 2) Legacy HTTP + SSE mock MCP server
  let sseStreamRes = null;
  const sseSrv = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      sseStreamRes = res;
      res.write('event: endpoint\ndata: /messages?sessionId=sse1\n\n');
      return;
    }
    if (req.method === 'POST' && req.url === '/messages?sessionId=sse1') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        res.writeHead(202).end();
        if (body.id === undefined || body.id === null) return;
        const result =
          body.method === 'initialize'
            ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'sse-mock' } }
            : body.method === 'tools/list'
              ? { tools: [{ name: 'sse_echo', description: 'Echo over legacy SSE' }] }
              : { content: [{ type: 'text', text: 'sse-ok' }] };
        sseStreamRes?.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result })}\n\n`);
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => sseSrv.listen(0, '127.0.0.1', r));
  const sseAddr = sseSrv.address();
  const ssePort = typeof sseAddr === 'object' && sseAddr ? sseAddr.port : 0;

  const streamRec = upsertMcpServer({
    ownerUserId: null,
    name: 'Internal Streamable HTTP MCP',
    transport: 'http',
    url: `http://127.0.0.1:${httpPort}/mcp`,
    authMode: 'none',
    enabled: true,
    defaultEnabled: true,
  });
  const sseRec = upsertMcpServer({
    ownerUserId: null,
    name: 'Internal Legacy SSE MCP',
    transport: 'sse',
    url: `http://127.0.0.1:${ssePort}/sse`,
    authMode: 'none',
    enabled: true,
    defaultEnabled: true,
  });

  try {
    const httpProbe = await probeMcpServer(streamRec.id, null);
    assert.equal(httpProbe.ok, true);
    assert.equal(httpProbe.tools[0]?.name, 'http_ping');

    // Simulate direct call without prior initialize + session expiration recovery
    const convId = 'conv_http_recovery';
    const firstCall = await forwardCustomMcpRpc({
      serverId: streamRec.id,
      conversationId: convId,
      userId: null,
      cwd: process.cwd(),
      rpc: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'http_ping', arguments: {} } },
    });
    assert.equal(firstCall?.result?.content?.[0]?.text, 'pong:http_ping');

    // Expire upstream session id -> client should auto-reinitialize and retry seamlessly
    currentSid = 'sid-2';
    const recoveredCall = await forwardCustomMcpRpc({
      serverId: streamRec.id,
      conversationId: convId,
      userId: null,
      cwd: process.cwd(),
      rpc: { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'http_ping', arguments: {} } },
    });
    assert.equal(recoveredCall?.result?.content?.[0]?.text, 'pong:http_ping');
    closeConversationMcpTransports(convId);

    const sseProbe = await probeMcpServer(sseRec.id, null);
    assert.equal(sseProbe.ok, true);
    assert.equal(sseProbe.tools[0]?.name, 'sse_echo');
  } finally {
    closeConversationMcpTransports('conv_http_recovery');
    deleteMcpServer(streamRec.id);
    deleteMcpServer(sseRec.id);
    sseStreamRes?.end();
    httpSrv.close();
    sseSrv.close();
  }
});

test('probeProviderCommands caches ACP slash commands before first chat message', async () => {
  const user = createUser({
    username: `cmdprobe_${Date.now()}`,
    email: `cmdprobe_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const mgr = new AcpManager(() => {});
  try {
    db.prepare('UPDATE providers SET cached_commands_json = NULL WHERE id = ?').run('ensemble-sandbox');
    const cmds = await mgr.probeProviderCommands('ensemble-sandbox');
    assert.ok(cmds.length > 0);
    assert.equal(cmds.some((c) => c.name === 'help' || c.name === 'inspect' || c.name === 'plan'), true);

    const models = listUserModelsAndAgents(user.id, 'user', false);
    const sandboxModel = models.find((m) => m.id === 'model-ensemble-sandbox-pro');
    assert.ok(sandboxModel);
    assert.ok((sandboxModel.availableCommands?.length ?? 0) > 0);
  } finally {
    mgr.stopReaper();
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('context window resolution, breakdown segments, manual & auto-compaction work at 80% threshold', async () => {
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `ctxuser_${Date.now()}`,
    email: `ctxuser_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const prov = upsertProvider({
    id: `ctx-prov-${Date.now()}`,
    name: 'Context Test Provider',
    kind: 'openai-compatible',
    description: 'Context test',
    contextWindowTokens: 4000,
    enabled: true,
  });
  const model = upsertModelEntry({
    rawModelId: 'ctx-model-1',
    providerId: prov.id,
    displayName: 'Context Model 1',
    source: 'manual',
    enabled: true,
  });

  try {
    // 1. Provider override overrides site default; model override overrides provider
    assert.equal(resolveContextWindowTokens({ provider: prov, modelEntry: model }), 4000);
    const modelWithCtx = upsertModelEntry({
      ...model,
      contextWindowTokens: 2000,
    });
    assert.equal(resolveContextWindowTokens({ provider: prov, modelEntry: modelWithCtx }), 2000);

    // Bulk update contextWindowTokens
    const bulkUpdated = bulkUpdateModels([modelWithCtx.id], { contextWindowTokens: 2400 });
    assert.equal(bulkUpdated[0]?.contextWindowTokens, 2400);

    const conv = createConversation({
      id: `conv_ctx_${Date.now()}`,
      userId: user.id,
      modelEntryId: modelWithCtx.id,
      title: 'Context Test',
    });

    // Add enough messages (~2100 tokens -> ~87% of 2400) to exceed 80% threshold
    const bigText = 'word '.repeat(780); // ~3900 chars (~975 tokens each)
    const t0 = Date.now();
    saveMessage({
      id: `m_u1_${t0}`,
      conversationId: conv.id,
      userId: user.id,
      role: 'user',
      content: bigText,
      createdAt: t0,
    });
    saveMessage({
      id: `m_a1_${t0}`,
      conversationId: conv.id,
      userId: user.id,
      role: 'assistant',
      content: bigText,
      toolCalls: [
        {
          toolCallId: 'tc_1',
          title: 'Read file',
          status: 'completed',
          rawInput: { path: '/workspace/app.ts' },
          rawOutput: { output: 'const x = 1; '.repeat(30) },
          locations: [{ path: '/workspace/app.ts' }],
        },
      ],
      createdAt: t0 + 10,
    });

    const beforeUsage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
    });
    assert.equal(beforeUsage.contextWindowTokens, 2400);
    assert.ok(beforeUsage.usedPercent >= 80, `Expected >= 80%, got ${beforeUsage.usedPercent}`);
    assert.equal(beforeUsage.canCompact, true);
    assert.ok(beforeUsage.segments.some((s) => s.key === 'messages'));
    assert.ok(beforeUsage.segments.some((s) => s.key === 'tool_outputs'));

    const events = [];
    const autoRes = await maybeAutoCompactConversation({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      resetSession: async () => {},
      broadcast: (_cid, msg) => events.push(msg),
    });
    assert.ok(autoRes);
    assert.equal(autoRes.compacted, true);
    assert.equal(autoRes.conversation.compactedCount, 1);
    assert.ok(autoRes.conversation.compactionSummary && autoRes.conversation.compactionSummary.length > 10);
    assert.ok(autoRes.usage.usedTokens < beforeUsage.usedTokens, 'Post-compaction tokens should decrease');
    assert.ok(autoRes.usage.segments.some((s) => s.key === 'compacted'));
    assert.ok(events.some((e) => e.type === 'context_usage'));

    // Manual force compact on new messages works too
    const t1 = Date.now() + 100;
    saveMessage({
      id: `m_u2_${t1}`,
      conversationId: conv.id,
      userId: user.id,
      role: 'user',
      content: 'Follow-up turn',
      createdAt: t1,
    });
    const manualRes = await compactConversationContext({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      resetSession: async () => {},
      broadcast: () => {},
      force: true,
    });
    assert.ok(manualRes);
    assert.equal(manualRes.compacted, true);
    assert.equal(manualRes.conversation.compactedCount, 2);
    assert.equal(manualRes.usage.isCompacting, false);
    assert.equal(autoRes.usage.isCompacting, false);
  } finally {
    updateSiteSettings(prevSettings);
    deleteModelEntry(model.id);
    deleteProvider(prov.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('internal and blocked ports cannot be listed or exposed via validatePortExposable', async () => {
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `portblock_${Date.now()}`,
    email: `portblock_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_pb_${Date.now()}`,
    userId: user.id,
    title: 'Port Block Test',
  });

  try {
    updateSiteSettings({ blockedPortForwards: '18080, 22, 9229' });
    const blocked = getBlockedInternalPorts();
    assert.equal(blocked.has(18080), true);
    assert.equal(blocked.has(22), true);
    assert.equal(blocked.has(9229), true);
    assert.equal(isSystemOrHarnessPort(9229, 'node', 'node app.js'), true);

    const r18080 = await validatePortExposable(conv.id, user.id, 18080);
    assert.equal(r18080.allowed, false);

    const r9229 = await validatePortExposable(conv.id, user.id, 9229);
    assert.equal(r9229.allowed, false);

    const r4173 = await validatePortExposable(conv.id, user.id, 4173);
    assert.equal(r4173.allowed, true);
  } finally {
    updateSiteSettings(prevSettings);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('OpenAI-compatible STT and TTS use encrypted admin keys and handle GroqCloud/OpenRouter/Custom endpoints', async () => {
  const { createServer } = await import('node:http');
  const prevSettings = getSiteSettings();
  let seenSttAuth = '';
  let seenSttMultipart = false;
  let seenTtsBody = null;

  const srv = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
        seenSttAuth = String(req.headers.authorization || '');
        const str = buf.toString('utf8');
        seenSttMultipart = str.includes('whisper-large-v3-turbo') && str.includes('name="file"');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text: 'Hello from GroqCloud STT' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/audio/speech') {
        seenTtsBody = JSON.parse(buf.toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end(Buffer.from('RIFF_MOCK_WAV'));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const saved = updateSiteSettings({
      voiceInputEnabled: true,
      ttsEnabled: true,
      sttMode: 'openai',
      sttPreset: 'groqcloud',
      sttBaseUrl: `http://127.0.0.1:${port}/v1`,
      sttModel: 'whisper-large-v3-turbo',
      sttApiKey: 'gsk_secret_stt_key',
      ttsMode: 'openai',
      ttsPreset: 'groqcloud',
      ttsBaseUrl: `http://127.0.0.1:${port}/v1`,
      ttsModel: 'canopylabs/orpheus-v1-english',
      ttsVoice: 'troy',
      ttsApiKey: 'gsk_secret_tts_key',
    });

    assert.equal(saved.sttHasApiKey, true);
    assert.equal(saved.ttsHasApiKey, true);
    assert.equal('sttApiKey' in saved ? saved.sttApiKey : undefined, undefined);

    const sttRes = await transcribeAudioWithSettings({
      audioBuffer: Buffer.from('mock-webm-bytes'),
      mimeType: 'audio/webm',
    });
    assert.equal(sttRes.text, 'Hello from GroqCloud STT');
    assert.equal(seenSttAuth, 'Bearer gsk_secret_stt_key');
    assert.equal(seenSttMultipart, true);

    const ttsRes = await synthesizeSpeechWithSettings({ text: '**Hello** `world`!' });
    assert.equal(ttsRes.contentType, 'audio/wav');
    assert.equal(ttsRes.audioBuffer.toString('utf8'), 'RIFF_MOCK_WAV');
    assert.equal(seenTtsBody?.model, 'canopylabs/orpheus-v1-english');
    assert.equal(seenTtsBody?.voice, 'troy');
    assert.equal(seenTtsBody?.input, 'Hello world!');
    assert.equal(seenTtsBody?.response_format, 'wav');
  } finally {
    updateSiteSettings({
      ...prevSettings,
      sttApiKey: '__CLEAR__',
      ttsApiKey: '__CLEAR__',
    });
    srv.close();
  }
});

test('OpenRouter STT JSON input_audio, Gemini/Voxtral TTS format negotiation, and PCM->WAV wrapping work reliably', async () => {
  const { createServer } = await import('node:http');
  const prevSettings = getSiteSettings();
  const seenSttRequests = [];
  const seenTtsFormats = [];
  let ttsScenario = 'reject-mp3-return-wav';

  const srv = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
        const ct = String(req.headers['content-type'] || '');
        seenSttRequests.push({
          ct,
          xTitle: req.headers['x-title'],
          body: buf.toString('utf8'),
        });
        if (ct.includes('application/json')) {
          const parsed = JSON.parse(buf.toString('utf8'));
          assert.equal(parsed.model, 'microsoft/mai-transcribe-2.5');
          assert.equal(parsed.input_audio?.format, 'wav');
          assert.equal(
            Buffer.from(parsed.input_audio?.data || '', 'base64').toString('utf8'),
            'RIFF_WAV_BYTES'
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text: 'Hello from OpenRouter STT' }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Expected JSON' } }));
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/audio/speech') {
        const parsed = JSON.parse(buf.toString('utf8'));
        seenTtsFormats.push(parsed.response_format);
        if (ttsScenario === 'reject-mp3-return-wav') {
          if (parsed.response_format === 'mp3') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: {
                  message: 'response_format "mp3" is not supported by this provider. Supported: pcm, wav.',
                  code: 400,
                },
              })
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          res.end(Buffer.from('RIFF_OR_WAV'));
          return;
        }

        if (ttsScenario === 'pcm-only') {
          if (parsed.response_format !== 'pcm') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: {
                  message: `response_format "${parsed.response_format}" is not supported by this provider. Supported: pcm.`,
                  code: 400,
                },
              })
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'audio/pcm;rate=24000;channels=1' });
          res.end(Buffer.from([1, 2, 3, 4]));
          return;
        }
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    updateSiteSettings({
      voiceInputEnabled: true,
      ttsEnabled: true,
      sttMode: 'openai',
      sttPreset: 'openrouter',
      sttBaseUrl: `http://127.0.0.1:${port}/v1`,
      sttModel: 'microsoft/mai-transcribe-2.5',
      sttApiKey: 'sk-or-test-stt',
      ttsMode: 'openai',
      ttsPreset: 'openrouter',
      ttsBaseUrl: `http://127.0.0.1:${port}/v1`,
      ttsModel: 'google/gemini-3.8-flash-lite-tts',
      ttsVoice: 'zephyr',
      ttsApiKey: 'sk-or-test-tts',
    });

    const sttRes = await transcribeAudioWithSettings({
      audioBuffer: Buffer.from('RIFF_WAV_BYTES'),
      mimeType: 'audio/wav',
      filename: 'recording.wav',
    });
    assert.equal(sttRes.text, 'Hello from OpenRouter STT');
    assert.equal(seenSttRequests.length, 1);
    assert.equal(seenSttRequests[0].xTitle, 'Ensemble');

    // 1) Gemini model starts directly with 'wav'
    const geminiRes = await synthesizeSpeechWithSettings({ text: 'Math $x^2 + y^2$' });
    assert.equal(geminiRes.contentType, 'audio/wav');
    assert.equal(geminiRes.audioBuffer.toString('utf8'), 'RIFF_OR_WAV');
    assert.deepEqual(seenTtsFormats, ['wav']);

    // 2) Unknown OpenRouter TTS model starts with 'mp3', negotiates 'wav' from error message
    updateSiteSettings({ ttsModel: 'custom/new-tts-model' });
    seenTtsFormats.length = 0;
    const negRes = await synthesizeSpeechWithSettings({ text: 'Fallback test' });
    assert.equal(negRes.contentType, 'audio/wav');
    assert.deepEqual(seenTtsFormats, ['mp3', 'wav']);

    // 3) PCM-only provider gets wrapped into a playable RIFF/WAVE header
    ttsScenario = 'pcm-only';
    seenTtsFormats.length = 0;
    const pcmRes = await synthesizeSpeechWithSettings({ text: 'PCM wrap test' });
    assert.equal(pcmRes.contentType, 'audio/wav');
    assert.equal(pcmRes.audioBuffer.slice(0, 4).toString('ascii'), 'RIFF');
    assert.equal(pcmRes.audioBuffer.slice(8, 12).toString('ascii'), 'WAVE');
    assert.equal(pcmRes.audioBuffer.readUInt32LE(24), 24000);
    assert.equal(pcmRes.audioBuffer.length, 48);
  } finally {
    updateSiteSettings({
      ...prevSettings,
      sttApiKey: '__CLEAR__',
      ttsApiKey: '__CLEAR__',
    });
    srv.close();
  }
});

test('extractSpeakableMessageText and sanitizeSpeechText read only prose text and skip code blocks, reasoning, tool calls, images, and URLs', () => {
  const fromBlocks = extractSpeakableMessageText({
    content: '<think>hidden internal reasoning</think> ignored duplicate',
    blocks: [
      { id: 'b1', type: 'thought', text: 'Chain of thought reasoning step' },
      { id: 'b2', type: 'tool_call', toolCallId: 'tc_1' },
      { id: 'b3', type: 'artifact', artifactId: 'art_1' },
      {
        id: 'b4',
        type: 'text',
        text: [
          '<think>inline think</think>',
          '<tool_call>{"name":"bash"}</tool_call>',
          'Here is the end-to-end summary.',
          '```typescript',
          'const secret = 123;',
          'console.log(secret);',
          '```',
          '![diagram](https://example.com/diagram.png)',
          'Read [the guide](https://example.com/docs) or check https://example.com/raw.',
        ].join('\n'),
      },
    ],
  });
  assert.equal(fromBlocks, 'Here is the end-to-end summary. Read the guide or check.');
  assert.ok(!/code block/i.test(fromBlocks));
  assert.ok(!/reasoning|thought|secret|bash|https?:\/\//i.test(fromBlocks));

  const codeOnly = sanitizeSpeechText(
    '<thinking>Internal plan</thinking>\n```python\nprint("hello")\n```'
  );
  assert.equal(codeOnly, '');
});

test('file input uploads save all types under /workspace/uploads and attach text/image/video/doc context while keeping databases disk-only', () => {
  const prevSettings = getSiteSettings();
  const owner = createUser({
    username: `upload_u_${Date.now()}`,
    email: `upload_u_${Date.now()}@example.com`,
    passwordHash: hashPassword('Password123!'),
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_att_${Date.now()}`,
    userId: owner.id,
    title: 'File Attachment Test',
  });

  try {
    const toggledOff = updateSiteSettings({ fileUploadsEnabled: false });
    assert.equal(toggledOff.fileUploadsEnabled, false);
    const toggledOn = updateSiteSettings({ fileUploadsEnabled: true });
    assert.equal(toggledOn.fileUploadsEnabled, true);

    const maxBytes = 10 * 1024 * 1024;
    const txtAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'notes.md',
      mimeType: 'text/markdown',
      data: Buffer.from('# Hello\nSecret context line\n', 'utf8'),
      maxBytes,
    });
    const txtCollisionAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'notes.md',
      mimeType: 'text/markdown',
      data: Buffer.from('# Second copy\n', 'utf8'),
      maxBytes,
    });
    const imgAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'diagram.png',
      mimeType: 'image/png',
      data: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
      maxBytes,
    });
    const vidAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'clip.mp4',
      mimeType: 'video/mp4',
      data: Buffer.from('00000018667479706d703432', 'hex'),
      maxBytes,
    });
    const pdfAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'spec.pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8'),
      maxBytes,
    });
    const dbAtt = uploadConversationAttachment({
      userId: owner.id,
      conversationId: conv.id,
      filename: 'analytics.sqlite',
      mimeType: 'application/octet-stream',
      data: Buffer.from('SQLite format 3\0mock_db_payload', 'utf8'),
      maxBytes,
    });

    assert.equal(txtAtt.workspacePath, 'uploads/notes.md');
    assert.notEqual(txtCollisionAtt.workspacePath, 'uploads/notes.md');
    assert.ok(txtCollisionAtt.workspacePath.startsWith('uploads/notes-'));
    assert.equal(txtAtt.attachedToContext, true);
    assert.equal(imgAtt.category, 'image');
    assert.equal(imgAtt.attachedToContext, true);
    assert.equal(vidAtt.category, 'video');
    assert.equal(vidAtt.attachedToContext, true);
    assert.equal(pdfAtt.category, 'doc');
    assert.equal(pdfAtt.attachedToContext, true);
    assert.equal(dbAtt.category, 'database');
    assert.equal(dbAtt.attachedToContext, false);

    const wsDir = getUserWorkspaceDir(owner.id, conv.id);
    for (const att of [txtAtt, txtCollisionAtt, imgAtt, vidAtt, pdfAtt, dbAtt]) {
      assert.equal(existsSync(join(wsDir, att.workspacePath)), true);
    }

    assert.throws(() => sanitizeAttachmentWorkspacePath('../etc/passwd'));
    assert.throws(() => sanitizeAttachmentWorkspacePath('other/file.txt'));

    const allAtts = [txtAtt, imgAtt, vidAtt, pdfAtt, dbAtt];
    const prep = prepareAttachmentContextForPrompt({
      userId: owner.id,
      conversationId: conv.id,
      attachments: allAtts,
    });
    assert.ok(prep.textSection.includes('# Hello'));
    assert.ok(prep.textSection.includes('/workspace/uploads/analytics.sqlite'));
    assert.ok(!prep.textSection.includes('SQLite format 3'));
    assert.equal(prep.binaries.some((b) => b.name === 'diagram.png' && Boolean(b.base64Data)), true);
    assert.equal(prep.binaries.some((b) => b.name === 'clip.mp4' && Boolean(b.base64Data)), true);
    assert.equal(prep.binaries.some((b) => b.name === 'spec.pdf' && Boolean(b.base64Data)), true);
    assert.equal(prep.binaries.some((b) => b.name === 'analytics.sqlite'), false);

    const msgId = `msg_att_${Date.now()}`;
    saveMessage({
      id: msgId,
      conversationId: conv.id,
      userId: owner.id,
      role: 'user',
      content: 'Check attached files',
      attachments: allAtts,
      createdAt: Date.now(),
    });
    const stored = listUserMessages(conv.id, owner.id).find((m) => m.id === msgId);
    assert.equal(stored?.attachments?.length, 5);
    assert.equal(stored?.attachments?.[4]?.workspacePath, 'uploads/analytics.sqlite');

    const usage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: owner.id,
      userRole: 'user',
    });
    assert.ok(usage.usedTokens > 3000);
  } finally {
    updateSiteSettings(prevSettings);
  }
});

test('reapExpiredContainers auto-stops idle chat containers after containerIdleTimeoutMinutes and skips busy ones', async () => {
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `idle_u_${Date.now()}`,
    email: `idle_u_${Date.now()}@example.com`,
    passwordHash: hashPassword('Password123!'),
    role: 'user',
  });
  const mgr = new AcpManager(() => {});
  let busyId = '';
  mgr.registerBusyChecker((id) => id === busyId);

  try {
    updateSiteSettings({ containerIdleTimeoutMinutes: 30, containerRetentionHours: 6 });

    const idleConv = createConversation({
      id: `conv_idle_${Date.now()}`,
      userId: user.id,
      title: 'Idle Container Chat',
    });
    const activeConv = createConversation({
      id: `conv_busy_${Date.now()}`,
      userId: user.id,
      title: 'Busy Container Chat',
    });
    busyId = activeConv.id;

    updateConversation(idleConv.id, user.id, {
      containerName: `ensemble-chat-${idleConv.id}`,
      containerStatus: 'ready',
    });
    updateConversation(activeConv.id, user.id, {
      containerName: `ensemble-chat-${activeConv.id}`,
      containerStatus: 'ready',
    });

    // Not idle yet (5 minutes later)
    const now = Date.now();
    await mgr.reapExpiredContainers(now + 5 * 60_000);
    assert.equal(getUserConversation(idleConv.id, user.id)?.containerStatus, 'ready');
    assert.equal(getUserConversation(activeConv.id, user.id)?.containerStatus, 'ready');

    // Past 30-minute idle threshold: idleConv stops, busy activeConv stays ready
    await mgr.reapExpiredContainers(now + 35 * 60_000);
    const stoppedIdle = getUserConversation(idleConv.id, user.id);
    assert.equal(stoppedIdle?.containerStatus, 'stopped');
    assert.ok(typeof stoppedIdle?.removeAfterAt === 'number' && stoppedIdle.removeAfterAt > Date.now());
    assert.equal(getUserConversation(activeConv.id, user.id)?.containerStatus, 'ready');

    // Past 6-hour retention after stop: idleConv transitions to none
    await mgr.reapExpiredContainers(Date.now() + 7 * 3_600_000);
    const cleanedIdle = getUserConversation(idleConv.id, user.id);
    assert.equal(cleanedIdle?.containerStatus, 'none');
    assert.equal(cleanedIdle?.containerName, null);
  } finally {
    mgr.stopReaper();
    updateSiteSettings(prevSettings);
  }
});

test('isHardenedEnsembleSessionImage recognizes local and GHCR session image refs', () => {
  assert.equal(isHardenedEnsembleSessionImage('ensemble-acp-session:latest'), true);
  assert.equal(isHardenedEnsembleSessionImage('ghcr.io/ensemble-agent/ensemble-acp-session:latest'), true);
  assert.equal(isHardenedEnsembleSessionImage('ghcr.io/ensemble-agent/ensemble-acp-session:sha-abc1234'), true);
  assert.equal(isHardenedEnsembleSessionImage('ubuntu:24.04'), false);
});

test('Copilot & Kiro auth presets, terminal-auth spawn resolution, plaintext config, and fast probe exit errors work cleanly', async () => {
  const now = Date.now();
  const copilotProv = upsertProvider({
    id: `reg-copilot-${now}`,
    name: 'GitHub Copilot',
    kind: 'acp',
    description: 'Copilot CLI',
    command: 'npx',
    args: ['-y', '@github/copilot@1.0.128', '--acp'],
    registryAgentId: 'github-copilot-cli',
    enabled: true,
  });
  assert.equal(deriveDefaultShellCommand(copilotProv), 'npx -y @github/copilot login --device-code');
  const copilotPresets = getServerAuthPresetMethods(copilotProv);
  const cliPreset = copilotPresets.find((m) => m.id === 'copilot-cli-login');
  assert.equal(cliPreset?.shellCommand, 'npx -y @github/copilot login --device-code');

  const normalizedCopilot = normalizeAuthMethods([
    {
      id: 'copilot-login',
      name: 'Log in with Copilot CLI',
      description: 'Run `copilot login` in the terminal',
      _meta: {
        'terminal-auth': {
          command: '/nonexistent/_npx/abc/node_modules/@github/copilot-linux-x64/copilot',
          args: ['login'],
        },
      },
    },
  ]);
  assert.equal(normalizedCopilot[0]?.type, 'terminal');
  assert.equal(
    normalizedCopilot[0]?.command,
    '/nonexistent/_npx/abc/node_modules/@github/copilot-linux-x64/copilot'
  );

  // Even if cached _meta command path doesn't exist, fallback strips --acp and passes --device-code
  const spawnSpec = resolveTerminalLoginSpawn(copilotProv, normalizedCopilot[0]);
  assert.equal(spawnSpec.command, 'npx');
  assert.deepEqual(spawnSpec.args, ['-y', '@github/copilot@1.0.128', 'login', '--device-code']);

  const tmpHome = mkdtempSync(join(tmpdir(), 'copilot-cfg-'));
  try {
    mkdirSync(join(tmpHome, '.copilot'), { recursive: true });
    // Simulate Copilot CLI-managed config.json with JSONC header comments and saved tokens
    const rawConfig = [
      '// User settings belong in settings.json.',
      '// This file is managed automatically.',
      JSON.stringify({ copilot_tokens: { 'github.com:octocat': 'tok_123' }, logged_in_users: ['octocat'] }, null, 2),
      '',
    ].join('\n');
    writeFileSync(join(tmpHome, '.copilot', 'config.json'), rawConfig);
    writeFileSync(
      join(tmpHome, '.copilot', 'settings.json'),
      `// user settings\n${JSON.stringify({ theme: 'dim' })}\n`
    );

    ensureCopilotPlaintextConfig(tmpHome);

    const settings = JSON.parse(readFileSync(join(tmpHome, '.copilot', 'settings.json'), 'utf8'));
    assert.equal(settings.storeTokenPlaintext, true);
    assert.equal(settings.theme, 'dim');
    // config.json (and its JSONC comments + saved tokens) must remain untouched
    assert.equal(readFileSync(join(tmpHome, '.copilot', 'config.json'), 'utf8'), rawConfig);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }

  const kiroProv = upsertProvider({
    id: `reg-kiro-${now}`,
    name: 'Kiro CLI',
    kind: 'acp',
    description: 'Kiro agent',
    command: '/opt/acp-tools/kiro/kirocli/bin/kiro-cli',
    args: ['acp'],
    registryAgentId: 'kiro',
    installedToolDir: '/tmp',
    enabled: true,
  });
  assert.equal(deriveDefaultShellCommand(kiroProv), 'kiro-cli login --use-device-flow || kiro login --use-device-flow');
  const kiroPresets = getServerAuthPresetMethods(kiroProv);
  assert.equal(kiroPresets.some((m) => m.id === 'kiro-api-key' && m.envVarNames?.includes('KIRO_API_KEY')), true);

  // Exiting ACP binary should fail fast with stderr message instead of timing out at 45s
  const failingProv = upsertProvider({
    id: `failing-acp-${now}`,
    name: 'Failing ACP',
    kind: 'acp',
    description: 'Exits immediately',
    command: process.execPath,
    args: ['-e', 'process.stderr.write("missing auth configuration\\n"); process.exit(2);'],
    enabled: true,
  });
  const acc = upsertProviderAccount({
    id: `acc_fail_${now}`,
    providerId: failingProv.id,
    label: 'Failing Test',
    authSubdir: `acc_fail_${now}`,
    authState: 'unknown',
    status: 'active',
  });
  await assert.rejects(
    () => discoverAccountAuth(acc.id),
    /missing auth configuration/
  );
});

test('deleted default provider accounts stay deleted across server reseeding restarts', () => {
  const accId = 'acc-gemini-primary';
  const before = listProviderAccounts('gemini-acp');
  assert.equal(before.some((a) => a.id === accId), true);

  assert.equal(deleteProviderAccount(accId), true);
  assert.equal(listProviderAccounts('gemini-acp').some((a) => a.id === accId), false);
  assert.equal(hasAppFlag(`deleted_default_account:${accId}`), true);
  assert.equal(hasAppFlag('provider_account_deleted:gemini-acp'), true);

  // Simulate server restart reseeding
  seedDefaultProviderAccounts();
  assert.equal(listProviderAccounts('gemini-acp').some((a) => a.id === accId), false);
});

test('agent permission-level modes unify with permissionPolicy and MCP gateway output enriches empty ACP tool updates', async () => {
  // 1. Permission-level mode detection & policy sync helpers
  const agyModes = [
    { id: 'default', name: 'Default' },
    { id: 'accept-edits', name: 'Accept Edits' },
    { id: 'auto', name: 'Auto' },
    { id: 'plan', name: 'Plan' },
  ];
  const sandboxModes = [
    { id: 'code', name: 'Code' },
    { id: 'architect', name: 'Architect' },
    { id: 'ask', name: 'Ask' },
  ];
  assert.equal(isAgentPermissionModeList(agyModes), true);
  assert.equal(isAgentPermissionModeList(sandboxModes), false);
  assert.equal(resolveModeIdForPermissionPolicy(agyModes, 'auto-all'), 'auto');
  assert.equal(resolveModeIdForPermissionPolicy(agyModes, 'ask'), null);
  assert.equal(derivePermissionPolicyForMode('default', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('accept-edits', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('plan', 'auto-all'), 'auto-read');
  assert.equal(derivePermissionPolicyForMode('bypassPermissions', 'ask'), 'auto-all');

  // 2. End-to-end ACP mock agent exposing permission modes & omitting MCP tool_call_update output
  const now = Date.now();
  const scriptDir = mkdtempSync(join(tmpdir(), 'agy-mode-mcp-'));
  const scriptPath = join(scriptDir, 'mock-agy.mjs');
  writeFileSync(
    scriptPath,
    `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
let modeId = 'default';
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false } },
    }) + '\\n');
    return;
  }
  if (req.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        sessionId: 'sess-agy-1',
        modes: {
          currentModeId: modeId,
          availableModes: [
            { id: 'default', name: 'Default' },
            { id: 'accept-edits', name: 'Accept Edits' },
            { id: 'auto', name: 'Auto' },
            { id: 'plan', name: 'Plan' },
          ],
        },
      },
    }) + '\\n');
    return;
  }
  if (req.method === 'session/set_mode') {
    modeId = req.params.modeId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }) + '\\n');
    return;
  }
  if (req.method === 'session/prompt') {
    const sid = req.params.sessionId;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-mcp-1',
          title: 'MCP Tool query_items',
          name: 'query_items',
          kind: 'other',
          status: 'in_progress',
          rawInput: { q: 'status' },
        },
      },
    }) + '\\n');
    // Complete without content/rawOutput (simulating Antigravity MCP output omission)
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-mcp-1',
          status: 'completed',
        },
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Done.' },
        },
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { stopReason: 'end_turn' },
    }) + '\\n');
  }
});
`
  );

  const user = createUser({
    username: `agy_mode_u_${now}`,
    email: `agy_mode_${now}@example.com`,
    passwordHash: 'hash',
    role: 'user',
  });
  const provId = `prov_agy_mode_${now}`;
  upsertProvider({
    id: provId,
    name: 'Mock Agy ACP',
    kind: 'acp',
    command: process.execPath,
    args: [scriptPath],
    enabled: true,
  });
  const model = upsertModelEntry({
    id: `mdl_agy_mode_${now}`,
    providerId: provId,
    rawModelId: 'gemini-4-hydrogen',
    enabled: true,
  });
  const convId = `conv_agy_mode_${now}`;
  const conv = createConversation({
    id: convId,
    userId: user.id,
    title: 'Agy Mode & MCP Test',
    modelEntryId: model.id,
    permissionPolicy: 'auto-all',
  });

  const emittedStates = [];
  const manager = new AcpManager((_cid, msg) => {
    if (msg.type === 'session_state') emittedStates.push(msg.state);
  });

  const prevDisable = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  try {
    // Record an MCP tools/call result as if Ensemble's MCP gateway served it to agy
    recordMcpToolExecution({
      conversationId: convId,
      serverName: 'custom-srv',
      toolName: 'query_items',
      args: { q: 'status' },
      result: {
        content: [{ type: 'text', text: 'Item A: healthy (42)' }],
      },
    });

    const userMsg = saveMessage({
      id: `u_${now}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: 'Run query_items',
      createdAt: now,
    });
    const assistantMsg = saveMessage({
      id: `a_${now}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      isStreaming: true,
      createdAt: now + 1,
    });

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Run query_items',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: assistantMsg,
    });

    // Session started with permissionPolicy 'auto-all' -> auto-selected 'auto' mode on agy
    const readyState = emittedStates.find((s) => s.status === 'ready');
    assert.equal(readyState?.modes?.currentModeId, 'auto');

    // Switching back to 'default' mode resets permissionPolicy from 'auto-all' to 'ask'
    await manager.setMode(convId, 'default');
    const afterSetMode = emittedStates[emittedStates.length - 1];
    assert.equal(afterSetMode?.modes?.currentModeId, 'default');
    assert.equal(afterSetMode?.permissionPolicy, 'ask');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'ask');

    // Switching to 'plan' sets 'auto-read'
    await manager.setMode(convId, 'plan');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'auto-read');

    // Verify MCP output fallback populated the tool call
    const saved = listUserMessages(convId, user.id).find((m) => m.id === assistantMsg.id);
    assert.equal(saved?.toolCalls?.length, 1);
    assert.equal(saved?.toolCalls?.[0]?.content?.[0]?.text, 'Item A: healthy (42)');
  } finally {
    await manager.closeActiveAcpProcess(convId);
    if (prevDisable === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisable;
    deleteModelEntry(model.id);
    deleteProvider(provId);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test('acp-modes resolve/derive round-trips for Antigravity, Claude, and Codex modes', () => {
  const agyModes = [
    { id: 'default', name: 'Default' },
    { id: 'accept-edits', name: 'Accept Edits' },
    { id: 'auto', name: 'Auto' },
    { id: 'plan', name: 'Plan' },
  ];
  const claudeModes = [
    { id: 'default', name: 'Default' },
    { id: 'acceptEdits', name: 'Accept Edits' },
    { id: 'bypassPermissions', name: 'Bypass Permissions' },
    { id: 'dontAsk', name: "Don't Ask" },
    { id: 'plan', name: 'Plan' },
  ];
  const codexModes = [
    { id: 'read-only', name: 'Read Only' },
    { id: 'auto', name: 'Auto' },
    { id: 'agent-full-access', name: 'Agent (full access)' },
  ];
  const sandboxModes = [
    { id: 'code', name: 'Code' },
    { id: 'architect', name: 'Architect' },
    { id: 'ask', name: 'Ask' },
  ];

  // Antigravity: auto-all resolves to 'auto' as fallback, while explicit 'auto' / 'auto-approve' maps to 'ask'
  assert.equal(isAgentPermissionModeList(agyModes), true);
  assert.equal(hasFullAutoPermissionMode(agyModes), false);
  assert.equal(resolveModeIdForPermissionPolicy(agyModes, 'auto-all'), 'auto');
  assert.equal(derivePermissionPolicyForMode('auto', 'ask'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto', 'auto-read'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto-approve', 'ask'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto-approve', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto-approve', 'auto-read'), 'ask');
  assert.equal(derivePermissionPolicyForMode('default', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('default', 'auto-read'), 'auto-read');
  assert.equal(derivePermissionPolicyForMode('accept-edits', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('plan', 'auto-all'), 'auto-read');
  assert.equal(resolveModeIdForPermissionPolicy(agyModes, 'ask'), null);
  assert.equal(resolveModeIdForPermissionPolicy(agyModes, 'auto-read'), null);

  // Claude round-trip: auto-all -> bypassPermissions -> auto-all
  assert.equal(isAgentPermissionModeList(claudeModes), true);
  assert.equal(hasFullAutoPermissionMode(claudeModes), true);
  const claudeResolved = resolveModeIdForPermissionPolicy(claudeModes, 'auto-all');
  assert.equal(claudeResolved, 'bypassPermissions');
  assert.equal(derivePermissionPolicyForMode(claudeResolved, 'auto-all'), 'auto-all');
  assert.equal(derivePermissionPolicyForMode('bypassPermissions', 'ask'), 'auto-all');
  assert.equal(derivePermissionPolicyForMode('dontAsk', 'ask'), 'auto-all');
  assert.equal(derivePermissionPolicyForMode('acceptEdits', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('default', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('plan', 'auto-all'), 'auto-read');

  // Codex round-trip: auto-all -> agent-full-access -> auto-all (preferred over 'auto')
  assert.equal(isAgentPermissionModeList(codexModes), true);
  assert.equal(hasFullAutoPermissionMode(codexModes), true);
  const codexResolved = resolveModeIdForPermissionPolicy(codexModes, 'auto-all');
  assert.equal(codexResolved, 'agent-full-access');
  assert.equal(derivePermissionPolicyForMode(codexResolved, 'auto-all'), 'auto-all');
  assert.equal(derivePermissionPolicyForMode('agent-full-access', 'ask'), 'auto-all');
  assert.equal(derivePermissionPolicyForMode('auto', 'auto-all'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto', 'ask'), 'ask');
  assert.equal(derivePermissionPolicyForMode('auto', 'auto-read'), 'ask');
  assert.equal(derivePermissionPolicyForMode('read-only', 'auto-all'), 'auto-read');

  // UI Tool Permissions visibility guard: never hide stored policy behind mismatched or non-bypass mode
  assert.equal(hasFullAutoPermissionMode(sandboxModes), false);
  assert.equal(shouldShowPermissionPolicyControl(agyModes, 'auto', 'ask'), true);
  assert.equal(shouldShowPermissionPolicyControl(agyModes, 'auto', 'auto-all'), true);
  assert.equal(shouldShowPermissionPolicyControl(claudeModes, 'bypassPermissions', 'auto-all'), false);
  assert.equal(shouldShowPermissionPolicyControl(claudeModes, 'bypassPermissions', 'ask'), true);
  assert.equal(shouldShowPermissionPolicyControl(codexModes, 'agent-full-access', 'auto-all'), false);
  assert.equal(shouldShowPermissionPolicyControl(codexModes, 'agent-full-access', 'ask'), true);
});

test('auto-all session with Antigravity auto mode survives current_mode_update, resume, and auto-approves MCP request_permission while explicit setMode(auto) maps to ask', async () => {
  const now = Date.now();
  const scriptDir = mkdtempSync(join(tmpdir(), 'agy-auto-all-perm-'));
  const scriptPath = join(scriptDir, 'mock-agy-perm.mjs');
  writeFileSync(
    scriptPath,
    `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
let modeId = 'default';
let pendingReqId = null;
const modesPayload = () => ({
  currentModeId: modeId,
  availableModes: [
    { id: 'default', name: 'Default' },
    { id: 'accept-edits', name: 'Accept Edits' },
    { id: 'auto', name: 'Auto' },
    { id: 'plan', name: 'Plan' },
  ],
});

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
    }) + '\\n');
    return;
  }
  if (msg.method === 'session/new') {
    modeId = 'default';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId: 'sess-agy-perm-1', modes: modesPayload() },
    }) + '\\n');
    return;
  }
  if (msg.method === 'session/load') {
    // Simulate a resumed session that initially reports default mode
    modeId = 'default';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { modes: modesPayload() },
    }) + '\\n');
    return;
  }
  if (msg.method === 'session/set_mode') {
    modeId = msg.params.modeId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
    // Emit current_mode_update just like real Antigravity does
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'current_mode_update', currentModeId: modeId },
      },
    }) + '\\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    const text = msg.params?.prompt?.[0]?.text || '';
    pendingReqId = msg.id;
    if (text.includes('drift')) {
      // Simulate agent emitting an unsolicited mode update mid-turn before requesting permission
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' },
        },
      }) + '\\n');
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 9001,
      method: 'session/request_permission',
      params: {
        sessionId: sid,
        toolCall: {
          toolCallId: 'tc-device-1',
          title: 'call_mcp_tool: device_shell_exec',
          name: 'device_shell_exec',
          kind: 'other',
          rawInput: { command: 'echo ok' },
        },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }) + '\\n');
    return;
  }
  if (msg.id === 9001 && pendingReqId !== null) {
    const outcome = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome || 'none';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-agy-perm-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'perm=' + outcome + ';mode=' + modeId },
        },
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: pendingReqId,
      result: { stopReason: 'end_turn' },
    }) + '\\n');
    pendingReqId = null;
  }
});
`
  );

  const user = createUser({
    username: `agy_perm_u_${now}`,
    email: `agy_perm_${now}@example.com`,
    passwordHash: 'hash',
    role: 'user',
  });
  const provId = `prov_agy_perm_${now}`;
  upsertProvider({
    id: provId,
    name: 'Mock Agy Perm ACP',
    kind: 'acp',
    command: process.execPath,
    args: [scriptPath],
    enabled: true,
  });
  const model = upsertModelEntry({
    id: `mdl_agy_perm_${now}`,
    providerId: provId,
    rawModelId: 'gemini-4-hydrogen',
    enabled: true,
  });
  const convId = `conv_agy_perm_${now}`;
  createConversation({
    id: convId,
    userId: user.id,
    title: 'Agy Auto-All Permission Test',
    modelEntryId: model.id,
    permissionPolicy: 'auto-all',
  });

  const emittedStates = [];
  const emittedPermCards = [];
  let autoResolveCards = false;
  let manager;
  manager = new AcpManager((_cid, msg) => {
    if (msg.type === 'session_state') emittedStates.push(msg.state);
    if (msg.type === 'permission_request') {
      emittedPermCards.push(msg.permission);
      if (autoResolveCards) {
        queueMicrotask(() => {
          manager.resolvePermission(msg.conversationId, msg.permission.requestId, 'allow_once', false);
        });
      }
    }
  });

  const prevDisable = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const makeAssistantMsg = (suffix) => {
    const ts = Date.now();
    saveMessage({
      id: `u_${suffix}_${ts}`,
      conversationId: convId,
      userId: user.id,
      role: 'user',
      content: suffix,
      createdAt: ts,
    });
    return saveMessage({
      id: `a_${suffix}_${ts}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      isStreaming: true,
      createdAt: ts + 1,
    });
  };

  try {
    // 1. Fresh auto-all session selects 'auto', keeps 'auto-all' after current_mode_update, and auto-approves MCP request_permission
    const msg1 = makeAssistantMsg('turn1');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Run device_shell_exec',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: msg1,
    });
    assert.equal(msg1.content, 'perm=allow_once;mode=auto');
    assert.equal(emittedPermCards.length, 0);
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'auto-all');
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'auto-all');

    // 2. Agent-initiated current_mode_update ('accept-edits') never downgrades user's auto-all policy
    const msg2 = makeAssistantMsg('turn2 drift');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'drift and run device_shell_exec',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: msg2,
    });
    assert.equal(msg2.content, 'perm=allow_once;mode=auto');
    assert.equal(emittedPermCards.length, 0);
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'auto-all');
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'auto-all');

    // 3. Explicit setMode('auto') must NOT escalate to 'auto-all'; it maps to 'ask' and prompts on escalated MCP calls
    await manager.setMode(convId, 'default');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'ask');
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'ask');

    await manager.setMode(convId, 'plan');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'auto-read');

    await manager.setMode(convId, 'auto');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'ask');
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'ask');
    assert.equal(manager.getRuntimeState(convId)?.modes?.currentModeId, 'auto');

    autoResolveCards = true;
    const msgAskAuto = makeAssistantMsg('turn_ask_auto');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Run device_shell_exec while in explicit auto mode',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'ask',
      assistantMessage: msgAskAuto,
    });
    assert.equal(emittedPermCards.length, 1);
    assert.equal(msgAskAuto.content, 'perm=allow_once;mode=auto');
    autoResolveCards = false;
    emittedPermCards.length = 0;

    // Explicit setMode('auto') from 'auto-all' also lowers policy to 'ask'
    updateConversation(convId, user.id, { permissionPolicy: 'auto-all' });
    const msgRestoreAutoAll = makeAssistantMsg('turn_restore');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Restore auto-all',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: msgRestoreAutoAll,
    });
    assert.equal(emittedPermCards.length, 0);
    await manager.setMode(convId, 'auto');
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'ask');
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'ask');

    // 4. Session restart & session/load resume with stored auto-all restores 'auto' mode and auto-approves MCP request_permission
    updateConversation(convId, user.id, { permissionPolicy: 'auto-all' });
    await manager.closeActiveAcpProcess(convId);
    const msg3 = makeAssistantMsg('turn3 resumed');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Run device_shell_exec after resume',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: msg3,
    });
    assert.equal(msg3.content, 'perm=allow_once;mode=auto');
    assert.equal(emittedPermCards.length, 0);
    assert.equal(getUserConversation(convId, user.id)?.permissionPolicy, 'auto-all');

    // 5. Reusing a live session when policy changes ask -> auto-all syncs mode to 'auto' and auto-approves
    await manager.setMode(convId, 'default');
    assert.equal(manager.getRuntimeState(convId)?.modes?.currentModeId, 'default');
    const msg4 = makeAssistantMsg('turn4 policy upgrade');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      promptText: 'Run device_shell_exec after upgrading to auto-all',
      modelEntry: model,
      provider: getProvider(provId),
      permissionPolicy: 'auto-all',
      assistantMessage: msg4,
    });
    assert.equal(msg4.content, 'perm=allow_once;mode=auto');
    assert.equal(emittedPermCards.length, 0);
    assert.equal(manager.getRuntimeState(convId)?.permissionPolicy, 'auto-all');
  } finally {
    await manager.closeActiveAcpProcess(convId);
    if (prevDisable === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisable;
    deleteModelEntry(model.id);
    deleteProvider(provId);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test('normalizeLatexDelimiters converts LaTeX delimiters outside code blocks and inline code', () => {
  const input = [
    'Inline math \\( x^2 + y^2 = z^2 \\) and escaped \\\\(not math\\\\).',
    'Block math:',
    '\\[',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '\\]',
    'Inline code `\\(a + b\\)` stays raw.',
    '```latex',
    '\\[ E = mc^2 \\]',
    '```',
  ].join('\n');

  const out = normalizeLatexDelimiters(input);
  assert.ok(out.includes('$x^2 + y^2 = z^2$'));
  assert.ok(out.includes('$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$'));
  assert.ok(out.includes('`\\(a + b\\)`'));
  assert.ok(out.includes('```latex\n\\[ E = mc^2 \\]\n```'));
  assert.ok(out.includes('\\\\(not math\\\\)'));
});

test('port forwarding HTTP proxy streams POST JSON bodies intact when mounted before express.json', async () => {
  const prevDisable = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const user = createUser({
    username: `proxytest_${Date.now()}`,
    email: `proxytest_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_proxy_${Date.now()}`,
    userId: user.id,
    modelEntryId: 'model-ensemble-sandbox-pro',
    title: 'Proxy test',
  });

  // Upstream target server echoing POST JSON body and serving chunked GET responses
  const upstream = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/chunked') {
      res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'keep-alive' });
      res.write('chunk-one-');
      res.end('chunk-two');
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, path: req.url, body: JSON.parse(body) }));
    });
  });

  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upstreamPort = upstream.address().port;

  const pf = createPortForward({
    userId: user.id,
    conversationId: conv.id,
    containerName: '',
    containerPort: upstreamPort,
    label: 'JSON Echo',
    publicAccess: true,
  });

  const proxyApp = express();
  proxyApp.all('/p/:forwardId', handleHttpPortProxy);
  proxyApp.all('/p/:forwardId/*splat', handleHttpPortProxy);
  proxyApp.use(express.json({ limit: '4mb' }));

  const proxyServer = http.createServer(proxyApp);
  await new Promise((r) => proxyServer.listen(0, '127.0.0.1', r));
  const proxyPort = proxyServer.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/p/${pf.id}/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world', n: 42 }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.method, 'POST');
    assert.equal(data.path, '/api/echo');
    assert.deepEqual(data.body, { hello: 'world', n: 42 });

    // Base /p/:id without trailing slash redirects cleanly to /p/:id/
    const redir = await fetch(`http://127.0.0.1:${proxyPort}/p/${pf.id}`, { redirect: 'manual' });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get('location'), `/p/${pf.id}/`);

    // Chunked upstream response streams intact without double-chunking errors
    const chunkedRes = await fetch(`http://127.0.0.1:${proxyPort}/p/${pf.id}/chunked`);
    assert.equal(chunkedRes.status, 200);
    assert.equal(await chunkedRes.text(), 'chunk-one-chunk-two');
  } finally {
    await new Promise((r) => proxyServer.close(r));
    await new Promise((r) => upstream.close(r));
    deletePortForward(pf.id);
    deleteUserConversation(conv.id, user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    if (prevDisable === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisable;
  }
});

test('Live Voice: URL normalization, encrypted settings, and WS tool delegation relay', async () => {
  assert.equal(
    buildRealtimeWsUrl('https://openrouter.ai/api/alpha/realtime', 'openrouter', 'google/gemini-live-1'),
    'wss://openrouter.ai/api/alpha/realtime?model=google%2Fgemini-live-1'
  );
  assert.equal(
    buildRealtimeWsUrl('wss://api.openai.com/v1', 'openai', 'gpt-realtime'),
    'wss://api.openai.com/v1/realtime?model=gpt-realtime'
  );

  const prevSettings = getSiteSettings();
  const prevSecrets = getSpeechSecretsInternal();
  const user = createUser({
    username: `live_voice_user_${Date.now()}`,
    email: `live_voice_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const acc = upsertProviderAccount({
    id: `acc_lv_${Date.now()}`,
    providerId: 'ensemble-sandbox',
    label: 'Live Test Account',
    priority: 1,
    apiFormat: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-live-test',
    authState: 'not_required',
  });
  const model = upsertModelEntry({
    id: `model_lv_${Date.now()}`,
    rawModelId: 'test-model',
    providerId: 'ensemble-sandbox',
    accountId: acc.id,
    displayName: 'Test Coding Agent',
    iconKey: 'openai',
    source: 'manual',
    enabled: true,
  });
  const conv = createConversation({
    id: `conv_lv_${Date.now()}`,
    userId: user.id,
    modelEntryId: model.id,
    title: 'Live Voice Test',
  });

  // Start mock upstream Realtime WS server
  const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => upstreamWss.once('listening', r));
  const upstreamPort = upstreamWss.address().port;

  let sessionUpdateCount = 0;
  let receivedSessionUpdate = null;
  let receivedFunctionOutputs = [];
  let receivedImages = [];
  let agentUpdateForwarded = false;
  upstreamWss.on('connection', (ws, req) => {
    assert.ok(req.url?.includes('model=google%2Fgemini-live-1'));
    assert.equal(req.headers.authorization, 'Bearer live-secret-123');
    ws.send(JSON.stringify({ type: 'session.created', session: { id: 'sess_test' } }));
    ws.on('message', (raw) => {
      const ev = JSON.parse(raw.toString());
      if (ev.type === 'session.update') {
        sessionUpdateCount += 1;
        if (ev.session?.input_audio_transcription) {
          ws.send(JSON.stringify({
            type: 'error',
            error: {
              message: 'session.input_audio_transcription is not supported on this realtime endpoint; the event was not applied and the session is still open.',
            },
          }));
          return;
        }
        receivedSessionUpdate = ev.session;
        ws.send(JSON.stringify({ type: 'session.updated', session: ev.session }));
        // Trigger a response containing audio delta + delegate_to_agent tool call
        ws.send(JSON.stringify({ type: 'response.created', response: { id: 'resp_1' } }));
        ws.send(JSON.stringify({
          type: 'response.output_audio.delta',
          delta: Buffer.from(new Int16Array([100, -100, 250]).buffer).toString('base64'),
        }));
        ws.send(JSON.stringify({
          type: 'response.output_audio_transcript.delta',
          item_id: 'item_asst_1',
          delta: 'Checking files now.',
        }));
        ws.send(JSON.stringify({
          type: 'response.function_call_arguments.done',
          call_id: 'call_del_1',
          name: 'delegate_to_agent',
          arguments: JSON.stringify({ prompt: 'Inspect src/App.tsx' }),
        }));
        ws.send(JSON.stringify({ type: 'response.output_audio.done' }));
        ws.send(JSON.stringify({ type: 'response.done', response: { id: 'resp_1' } }));
        // Simulate a second response where speech_started arrives mid-sentence, then deltas continue
        ws.send(JSON.stringify({ type: 'response.created', response: { id: 'resp_2' } }));
        ws.send(JSON.stringify({
          type: 'response.output_audio_transcript.delta',
          item_id: 'item_asst_2',
          delta: 'Jasne, zajmę się tym. Przygotuję',
        }));
        ws.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
        ws.send(JSON.stringify({
          type: 'response.output_audio_transcript.delta',
          item_id: 'item_asst_2',
          delta: ' wszystko i sprawdzę testy.',
        }));
        ws.send(JSON.stringify({ type: 'response.done', response: { id: 'resp_2' } }));
        // Query get_agent_status while running
        ws.send(JSON.stringify({
          type: 'response.function_call_arguments.done',
          call_id: 'call_status_1',
          name: 'get_agent_status',
          arguments: '{}',
        }));
      } else if (ev.type === 'conversation.item.create' && ev.item?.type === 'function_call_output') {
        receivedFunctionOutputs.push(ev.item);
      } else if (
        ev.type === 'conversation.item.create' &&
        ev.item?.type === 'message' &&
        Array.isArray(ev.item.content) &&
        ev.item.content.some((c) => c.type === 'input_image')
      ) {
        receivedImages.push(ev.item);
      } else if (
        ev.type === 'conversation.item.create' &&
        ev.item?.type === 'message' &&
        JSON.stringify(ev.item).includes('[Agent update')
      ) {
        agentUpdateForwarded = true;
      }
    });
  });

  // Start local proxy WS server simulating /ws/realtime
  const localWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => localWss.once('listening', r));
  const localPort = localWss.address().port;

  const submittedPrompts = [];
  localWss.on('connection', (ws) => {
    void handleLiveVoiceWs(
      { url: `/ws/realtime?conversationId=${conv.id}&modelEntryId=${model.id}` },
      ws,
      user,
      null,
      {
        broadcast: () => {},
        submitPrompt: async ({ conversationId, userId, content, permissionPolicy }) => {
          submittedPrompts.push({ conversationId, userId, content, permissionPolicy });
          return { action: 'started', item: null };
        },
        stopPrompt: async () => true,
        resolvePermission: () => {},
        isRunning: () => true,
      }
    );
  });

  try {
    updateSiteSettings({
      liveVoiceEnabled: true,
      liveVoiceCameraEnabled: true,
      liveVoiceAutoApprovePermissions: true,
      liveVoicePreset: 'custom',
      liveVoiceBaseUrl: `ws://127.0.0.1:${upstreamPort}/realtime`,
      liveVoiceModel: 'google/gemini-live-1',
      liveVoiceVoice: 'alloy',
      liveVoiceApiKey: 'live-secret-123',
    });

    const updated = getSiteSettings();
    assert.equal(updated.liveVoiceEnabled, true);
    assert.equal(updated.liveVoiceCameraEnabled, true);
    assert.equal(updated.liveVoiceHasApiKey, true);
    assert.equal('liveVoiceApiKey' in updated, false);
    assert.equal(getSpeechSecretsInternal().liveVoiceApiKey, 'live-secret-123');

    const clientEvents = [];
    const clientWs = new WebSocket(`ws://127.0.0.1:${localPort}`);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for Live Voice delegation; events=${JSON.stringify(clientEvents)}`));
        }, 4000);
        clientWs.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        clientWs.on('close', (code) => {
          clearTimeout(timer);
          reject(new Error(`clientWs closed early (${code}); events=${JSON.stringify(clientEvents)}`));
        });
        clientWs.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          clientEvents.push(msg);
          if (msg.type === 'error') {
            clearTimeout(timer);
            reject(new Error(`Live Voice client error: ${msg.error}`));
            return;
          }
          if (msg.type === 'agent_status' && msg.status === 'delegating' && submittedPrompts.length > 0) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      // Wait briefly so output_audio_transcript persistence & function_call_output roundtrip settle
      await new Promise((r) => setTimeout(r, 80));

      assert.equal(sessionUpdateCount, 2);
      assert.ok(receivedSessionUpdate);
      assert.equal(receivedSessionUpdate.input_audio_transcription, undefined);
      assert.ok(receivedSessionUpdate.turn_detection.prefix_padding_ms >= 400);
      assert.ok(receivedSessionUpdate.turn_detection.silence_duration_ms >= 700);
      assert.ok(Array.isArray(receivedSessionUpdate.tools));
      assert.equal(receivedSessionUpdate.tools[0].name, 'delegate_to_agent');
      assert.equal(submittedPrompts.length, 1);
      assert.equal(submittedPrompts[0].conversationId, conv.id);
      assert.equal(submittedPrompts[0].content, 'Inspect src/App.tsx');
      assert.equal(submittedPrompts[0].permissionPolicy, 'auto-all');
      assert.ok(clientEvents.some((e) => e.type === 'ready' && e.cameraAllowed === true && e.permissionPolicy === 'auto-all'));
      assert.ok(clientEvents.some((e) => e.type === 'audio' && typeof e.data === 'string'));
      assert.ok(receivedFunctionOutputs.some((f) => f.call_id === 'call_del_1'));
      const statusOut = receivedFunctionOutputs.find((f) => f.call_id === 'call_status_1');
      assert.ok(statusOut);
      assert.equal(JSON.parse(statusOut.output).running, true);

      // Simulate steered earlier turn cancellation while coordinator still has task running:
      // must NOT drop delegation or send premature [Agent update]
      notifyLiveVoiceBroadcast(conv.id, {
        type: 'turn_complete',
        conversationId: conv.id,
        messageId: 'msg-steered-old',
        stopReason: 'cancelled',
      });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(agentUpdateForwarded, false);

      // Send a camera frame from client and verify upstream input_image forwarding
      clientWs.send(
        JSON.stringify({
          type: 'image',
          dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD',
        })
      );
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(receivedImages.length, 1);

      // Simulate underlying agent turn completion broadcast and ensure bridge forwards [Agent update]
      const assistantMsg = {
        id: 'msg-agent-done-1',
        conversationId: conv.id,
        userId: user.id,
        role: 'assistant',
        content: 'Finished inspecting src/App.tsx.',
        createdAt: Date.now(),
      };
      saveMessage(assistantMsg);
      notifyLiveVoiceBroadcast(conv.id, {
        type: 'turn_complete',
        conversationId: conv.id,
        messageId: assistantMsg.id,
        stopReason: 'end_turn',
      });
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(agentUpdateForwarded, true);
      const savedMsgs = listUserMessages(conv.id, user.id);
      // Live voice chitchat stays in the call transcript, not saved into chat history.
      assert.equal(
        savedMsgs.some((m) => m.role === 'assistant' && m.content.includes('Checking files now.')),
        false
      );
      assert.equal(
        savedMsgs.some(
          (m) =>
            m.role === 'assistant' &&
            m.content === 'Jasne, zajmę się tym. Przygotuję wszystko i sprawdzę testy.'
        ),
        false
      );
      // Main agent response IS preserved in chat history.
      assert.ok(savedMsgs.some((m) => m.id === assistantMsg.id));
    } finally {
      try {
        clientWs.terminate();
      } catch {
        // ignore
      }
    }
  } finally {
    for (const c of localWss.clients) c.terminate();
    for (const c of upstreamWss.clients) c.terminate();
    await new Promise((r) => localWss.close(r));
    await new Promise((r) => upstreamWss.close(r));
    updateSiteSettings({
      liveVoiceEnabled: prevSettings.liveVoiceEnabled,
      liveVoiceCameraEnabled: prevSettings.liveVoiceCameraEnabled,
      liveVoiceAutoApprovePermissions: prevSettings.liveVoiceAutoApprovePermissions,
      liveVoicePreset: prevSettings.liveVoicePreset,
      liveVoiceBaseUrl: prevSettings.liveVoiceBaseUrl,
      liveVoiceModel: prevSettings.liveVoiceModel,
      liveVoiceVoice: prevSettings.liveVoiceVoice,
      liveVoiceApiKey: prevSecrets.liveVoiceApiKey,
    });
    deleteUserConversation(conv.id, user.id);
    deleteModelEntry(model.id);
    deleteProviderAccount(acc.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('Antigravity sandbox args enforce minimal userns seccomp, fail-closed preflight, and provider-scoped probe isolation', async () => {
  assert.equal(
    providerRequiresUsernsSandbox({
      id: 'antigravity-acp',
      registryAgentId: 'antigravity-acp',
      command: '/opt/acp-tools/antigravity-acp/antigravity',
    }),
    true
  );
  assert.equal(
    providerRequiresUsernsSandbox({
      id: 'reg-antigravity-acp',
      registryAgentId: 'antigravity-acp',
      command: '/opt/acp-tools/antigravity-acp/antigravity',
    }),
    true
  );
  assert.equal(
    providerRequiresUsernsSandbox({
      id: 'custom-agy',
      registryAgentId: null,
      command: 'agy',
    }),
    true
  );
  assert.equal(
    providerRequiresUsernsSandbox({
      id: 'codex-acp',
      registryAgentId: 'codex-acp',
      command: 'npx',
    }),
    false
  );
  assert.equal(
    providerRequiresUsernsSandbox({
      id: 'ensemble-sandbox',
      registryAgentId: null,
      command: 'node',
    }),
    false
  );

  const seccompPath = getUsernsSeccompProfilePath();
  assert.ok(seccompPath && existsSync(seccompPath), 'docker/seccomp-acp-sandbox.json must exist');

  const seccomp = JSON.parse(readFileSync(seccompPath, 'utf8'));
  assert.equal(seccomp.defaultAction, 'SCMP_ACT_ERRNO');
  assert.equal(seccomp.defaultErrnoRet, 1, 'defaultErrnoRet must stay EPERM (1) like upstream Moby default');

  const actualUnconditionalAllow = (seccomp.syscalls || [])
    .filter(
      (rule) =>
        rule.action === 'SCMP_ACT_ALLOW' &&
        (!rule.includes || Object.keys(rule.includes).length === 0) &&
        (!rule.excludes || Object.keys(rule.excludes).length === 0) &&
        (!rule.args || rule.args.length === 0)
    )
    .flatMap((rule) => rule.names || [])
    .sort();

  const expectedUnconditionalAllow = [
    '_llseek', '_newselect', 'accept', 'accept4', 'access', 'adjtimex', 'alarm', 'bind', 'brk',
    'cachestat', 'capget', 'capset', 'chdir', 'chmod', 'chown', 'chown32', 'clock_adjtime',
    'clock_adjtime64', 'clock_getres', 'clock_getres_time64', 'clock_gettime', 'clock_gettime64',
    'clock_nanosleep', 'clock_nanosleep_time64', 'close', 'close_range', 'connect', 'copy_file_range',
    'creat', 'dup', 'dup2', 'dup3', 'epoll_create', 'epoll_create1', 'epoll_ctl', 'epoll_ctl_old',
    'epoll_pwait', 'epoll_pwait2', 'epoll_wait', 'epoll_wait_old', 'eventfd', 'eventfd2', 'execve',
    'execveat', 'exit', 'exit_group', 'faccessat', 'faccessat2', 'fadvise64', 'fadvise64_64',
    'fallocate', 'fanotify_mark', 'fchdir', 'fchmod', 'fchmodat', 'fchmodat2', 'fchown', 'fchown32',
    'fchownat', 'fcntl', 'fcntl64', 'fdatasync', 'fgetxattr', 'flistxattr', 'flock', 'fork',
    'fremovexattr', 'fsetxattr', 'fstat', 'fstat64', 'fstatat64', 'fstatfs', 'fstatfs64', 'fsync',
    'ftruncate', 'ftruncate64', 'futex', 'futex_requeue', 'futex_time64', 'futex_wait', 'futex_waitv',
    'futex_wake', 'futimesat', 'get_robust_list', 'get_thread_area', 'getcpu', 'getcwd', 'getdents',
    'getdents64', 'getegid', 'getegid32', 'geteuid', 'geteuid32', 'getgid', 'getgid32', 'getgroups',
    'getgroups32', 'getitimer', 'getpeername', 'getpgid', 'getpgrp', 'getpid', 'getppid', 'getpriority',
    'getrandom', 'getresgid', 'getresgid32', 'getresuid', 'getresuid32', 'getrlimit', 'getrusage',
    'getsid', 'getsockname', 'getsockopt', 'gettid', 'gettimeofday', 'getuid', 'getuid32', 'getxattr',
    'getxattrat', 'inotify_add_watch', 'inotify_init', 'inotify_init1', 'inotify_rm_watch',
    'io_cancel', 'io_destroy', 'io_getevents', 'io_pgetevents', 'io_pgetevents_time64', 'io_setup',
    'io_submit', 'ioctl', 'ioprio_get', 'ioprio_set', 'ipc', 'kill', 'landlock_add_rule',
    'landlock_create_ruleset', 'landlock_restrict_self', 'lchown', 'lchown32', 'lgetxattr', 'link',
    'linkat', 'listen', 'listmount', 'listxattr', 'listxattrat', 'llistxattr', 'lremovexattr', 'lseek',
    'lsetxattr', 'lstat', 'lstat64', 'madvise', 'map_shadow_stack', 'membarrier', 'memfd_create',
    'memfd_secret', 'mincore', 'mkdir', 'mkdirat', 'mknod', 'mknodat', 'mlock', 'mlock2', 'mlockall',
    'mmap', 'mmap2', 'mount', 'mprotect', 'mq_getsetattr', 'mq_notify', 'mq_open', 'mq_timedreceive',
    'mq_timedreceive_time64', 'mq_timedsend', 'mq_timedsend_time64', 'mq_unlink', 'mremap', 'mseal',
    'msgctl', 'msgget', 'msgrcv', 'msgsnd', 'msync', 'munlock', 'munlockall', 'munmap',
    'name_to_handle_at', 'nanosleep', 'newfstatat', 'open', 'openat', 'openat2', 'pause', 'pidfd_open',
    'pidfd_send_signal', 'pipe', 'pipe2', 'pivot_root', 'pkey_alloc', 'pkey_free', 'pkey_mprotect',
    'poll', 'ppoll', 'ppoll_time64', 'prctl', 'pread64', 'preadv', 'preadv2', 'prlimit64',
    'process_mrelease', 'pselect6', 'pselect6_time64', 'pwrite64', 'pwritev', 'pwritev2', 'read',
    'readahead', 'readlink', 'readlinkat', 'readv', 'recv', 'recvfrom', 'recvmmsg', 'recvmmsg_time64',
    'recvmsg', 'remap_file_pages', 'removexattr', 'removexattrat', 'rename', 'renameat', 'renameat2',
    'restart_syscall', 'rmdir', 'rseq', 'rt_sigaction', 'rt_sigpending', 'rt_sigprocmask',
    'rt_sigqueueinfo', 'rt_sigreturn', 'rt_sigsuspend', 'rt_sigtimedwait', 'rt_sigtimedwait_time64',
    'rt_tgsigqueueinfo', 'sched_get_priority_max', 'sched_get_priority_min', 'sched_getaffinity',
    'sched_getattr', 'sched_getparam', 'sched_getscheduler', 'sched_rr_get_interval',
    'sched_rr_get_interval_time64', 'sched_setaffinity', 'sched_setattr', 'sched_setparam',
    'sched_setscheduler', 'sched_yield', 'seccomp', 'select', 'semctl', 'semget', 'semop',
    'semtimedop', 'semtimedop_time64', 'send', 'sendfile', 'sendfile64', 'sendmmsg', 'sendmsg',
    'sendto', 'set_robust_list', 'set_thread_area', 'set_tid_address', 'setfsgid', 'setfsgid32',
    'setfsuid', 'setfsuid32', 'setgid', 'setgid32', 'setgroups', 'setgroups32', 'sethostname',
    'setitimer', 'setpgid', 'setpriority', 'setregid', 'setregid32', 'setresgid', 'setresgid32',
    'setresuid', 'setresuid32', 'setreuid', 'setreuid32', 'setrlimit', 'setsid', 'setsockopt', 'setuid',
    'setuid32', 'setxattr', 'setxattrat', 'shmat', 'shmctl', 'shmdt', 'shmget', 'shutdown',
    'sigaltstack', 'signalfd', 'signalfd4', 'sigprocmask', 'sigreturn', 'socketcall', 'splice', 'stat',
    'stat64', 'statfs', 'statfs64', 'statmount', 'statx', 'symlink', 'symlinkat', 'sync',
    'sync_file_range', 'syncfs', 'sysinfo', 'tee', 'tgkill', 'time', 'timer_create', 'timer_delete',
    'timer_getoverrun', 'timer_gettime', 'timer_gettime64', 'timer_settime', 'timer_settime64',
    'timerfd_create', 'timerfd_gettime', 'timerfd_gettime64', 'timerfd_settime', 'timerfd_settime64',
    'times', 'tkill', 'truncate', 'truncate64', 'ugetrlimit', 'umask', 'umount2', 'uname', 'unlink',
    'unlinkat', 'uretprobe', 'utime', 'utimensat', 'utimensat_time64', 'utimes', 'vfork', 'vmsplice',
    'wait4', 'waitid', 'waitpid', 'write', 'writev',
  ];
  assert.deepEqual(actualUnconditionalAllow, expectedUnconditionalAllow);

  const unconditionalSet = new Set(actualUnconditionalAllow);
  for (const extraSyscall of [
    'fsopen', 'fsconfig', 'fsmount', 'fspick', 'open_tree', 'move_mount', 'mount_setattr',
    'fanotify_init', 'mbind', 'get_mempolicy', 'set_mempolicy', 'reboot', 'syslog',
    'setns', 'pidfd_getfd', 'umount', 'signal', 'socketpair', 'keyctl', 'add_key',
    'request_key', 'kexec_load', 'userfaultfd', 'bpf', 'clone', 'clone3', 'unshare',
  ]) {
    assert.ok(!unconditionalSet.has(extraSyscall), `Expected ${extraSyscall} not to be unconditionally allowed`);
  }

  const cloneRules = (seccomp.syscalls || []).filter(
    (r) => r.names?.length === 1 && r.names[0] === 'clone' && r.args?.length === 1
  );
  assert.equal(cloneRules.length, 2);
  for (const r of cloneRules) {
    assert.equal(r.args[0].op, 'SCMP_CMP_MASKED_EQ');
    assert.equal(r.args[0].value, 0x08000000, 'clone should keep CLONE_NEWIPC blocked');
  }
  const clone3Errno = (seccomp.syscalls || []).find(
    (r) => r.names?.length === 1 && r.names[0] === 'clone3' && r.action === 'SCMP_ACT_ERRNO'
  );
  assert.equal(clone3Errno?.errnoRet, 38, 'clone3 should return ENOSYS so Go/glibc falls back to clone');
  const unshareRule = (seccomp.syscalls || []).find(
    (r) => r.names?.length === 1 && r.names[0] === 'unshare' && r.action === 'SCMP_ACT_ALLOW' && !r.includes
  );
  assert.equal(unshareRule?.args?.[0]?.op, 'SCMP_CMP_MASKED_EQ');
  assert.equal(unshareRule?.args?.[0]?.value, 2315123199);

  assert.equal(getContainerSecurityLabel(true), 'v3-userns');
  assert.equal(getContainerSecurityLabel(false), 'v3');
  assert.equal(getContainerSecurityLabel(true, true), 'v3-userns-aa-unconfined');
  assert.equal(getContainerSecurityLabel(true, false), 'v3-userns');
  assert.equal(getContainerSecurityLabel(false, true), 'v3');

  assert.equal(
    parseContainerAppArmorEnabled(
      JSON.stringify({ SecurityOptions: ['name=apparmor,profile=default', 'name=seccomp,profile=builtin'] })
    ),
    true
  );
  assert.equal(
    parseContainerAppArmorEnabled(JSON.stringify({ SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin'] })),
    true
  );
  assert.equal(
    parseContainerAppArmorEnabled(JSON.stringify({ SecurityOptions: ['label=disable', 'name=seccomp,profile=builtin'] })),
    false
  );
  assert.equal(parseContainerAppArmorEnabled(JSON.stringify({ SecurityOptions: ['name=selinux'] })), false);
  assert.equal(parseContainerAppArmorEnabled(JSON.stringify({})), false);
  assert.equal(parseContainerAppArmorEnabled('not-json'), false);
  assert.equal(parseContainerAppArmorEnabled(null), false);
  assert.equal(
    detectContainerAppArmorEnabledFromCli((args) => {
      if (args[0] === 'info' && args.includes('--format')) {
        return JSON.stringify({ SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin'] });
      }
      return null;
    }),
    true
  );
  assert.equal(
    detectContainerAppArmorEnabledFromCli(() =>
      JSON.stringify({ SecurityOptions: ['label=disable', 'name=seccomp,profile=builtin'] })
    ),
    false
  );

  // #78: a Docker failure during detection must not be cached; recovery is picked up on the next call.
  {
    const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
    delete process.env.ENSEMBLE_DISABLE_DOCKER;
    try {
      resetDetectedContainerRuntimeCacheForTest();
      let dockerUp = false;
      let calls = 0;
      const runDocker = () => {
        calls += 1;
        return dockerUp ? JSON.stringify({ SecurityOptions: ['name=apparmor,profile=default'] }) : null;
      };
      assert.equal(detectContainerAppArmorEnabled(runDocker), false);
      assert.equal(detectContainerAppArmorEnabled(() => 'not-json'), false);
      dockerUp = true;
      assert.equal(detectContainerAppArmorEnabled(runDocker), true);
      dockerUp = false;
      assert.equal(detectContainerAppArmorEnabled(runDocker), true, 'successful detection is cached');
      assert.equal(calls, 2);
    } finally {
      resetDetectedContainerRuntimeCacheForTest();
      if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
      else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    }
  }

  const agyContainerArgs = buildContainerSecurityArgs({
    usernsSandbox: true,
    pidsLimit: 256,
    containerRuntime: 'docker',
    hostAppArmorEnabled: false,
  });
  assert.ok(agyContainerArgs.includes('label=disable'));
  assert.ok(agyContainerArgs.includes('no-new-privileges:true'));
  assert.ok(agyContainerArgs.includes('--cap-drop=ALL'));
  assert.ok(agyContainerArgs.includes('--read-only'));
  assert.ok(agyContainerArgs.includes(`seccomp=${seccompPath}`));
  assert.ok(agyContainerArgs.includes('systempaths=unconfined'));
  assert.ok(agyContainerArgs.includes('/sys/firmware:ro,nosuid,nodev,noexec'));
  assert.ok(!agyContainerArgs.includes('apparmor=unconfined'));

  // AppArmor-enabled Docker host (Ubuntu/Debian): relax AppArmor only for Antigravity when allowed
  const agyAppArmorArgs = buildContainerSecurityArgs({
    usernsSandbox: true,
    pidsLimit: 256,
    containerRuntime: 'docker',
    hostAppArmorEnabled: true,
    allowAppArmorUnconfined: true,
  });
  const aaIdx = agyAppArmorArgs.indexOf('apparmor=unconfined');
  assert.ok(aaIdx > 0);
  assert.equal(agyAppArmorArgs[aaIdx - 1], '--security-opt');
  assert.ok(agyAppArmorArgs.includes(`seccomp=${seccompPath}`));
  assert.ok(agyAppArmorArgs.includes('systempaths=unconfined'));
  assert.ok(agyAppArmorArgs.includes('no-new-privileges:true'));
  assert.ok(agyAppArmorArgs.includes('--cap-drop=ALL'));
  assert.ok(agyAppArmorArgs.includes('--read-only'));
  assert.ok(agyAppArmorArgs.includes('/sys/firmware:ro,nosuid,nodev,noexec'));

  const agyAppArmorPolicy = resolveUsernsSandboxAppArmor({
    usernsSandbox: true,
    containerRuntime: 'docker',
    hostAppArmorEnabled: true,
    allowAppArmorUnconfined: true,
  });
  assert.deepEqual(agyAppArmorPolicy, { appArmorEnabled: true, relaxAppArmor: true });
  assert.deepEqual(
    resolveUsernsSandboxAppArmor({
      usernsSandbox: true,
      containerRuntime: 'docker',
      hostAppArmorEnabled: false,
      allowAppArmorUnconfined: false,
    }),
    { appArmorEnabled: false, relaxAppArmor: false }
  );

  // Setting off on an AppArmor host must fail closed and name the setting
  assert.throws(
    () =>
      buildContainerSecurityArgs({
        usernsSandbox: true,
        pidsLimit: 256,
        containerRuntime: 'docker',
        hostAppArmorEnabled: true,
        allowAppArmorUnconfined: false,
      }),
    /Allow AppArmor relaxation for Antigravity sandbox.*allowAntigravityAppArmorUnconfined/
  );
  assert.throws(
    () =>
      resolveUsernsSandboxAppArmor({
        usernsSandbox: true,
        containerRuntime: 'docker',
        hostAppArmorEnabled: true,
        allowAppArmorUnconfined: false,
      }),
    /allowAntigravityAppArmorUnconfined/
  );

  // Non-Antigravity harnesses and SELinux/non-AppArmor hosts stay unchanged
  const defaultOnAppArmorHost = buildContainerSecurityArgs({
    usernsSandbox: false,
    pidsLimit: 256,
    containerRuntime: 'docker',
    hostAppArmorEnabled: true,
    allowAppArmorUnconfined: true,
  });
  assert.ok(!defaultOnAppArmorHost.includes('apparmor=unconfined'));
  const selinuxHostArgs = buildContainerSecurityArgs({
    usernsSandbox: true,
    pidsLimit: 256,
    containerRuntime: 'docker',
    hostAppArmorEnabled: false,
    allowAppArmorUnconfined: false,
  });
  assert.ok(!selinuxHostArgs.includes('apparmor=unconfined'));

  const agyPodmanArgs = buildContainerSecurityArgs({
    usernsSandbox: true,
    pidsLimit: 256,
    containerRuntime: 'podman',
    hostAppArmorEnabled: true,
    allowAppArmorUnconfined: true,
  });
  assert.ok(agyPodmanArgs.includes('label=disable'));
  assert.ok(!agyPodmanArgs.includes('systempaths=unconfined'));
  assert.ok(!agyPodmanArgs.includes('apparmor=unconfined'));
  assert.ok(agyPodmanArgs.some((a) => a.startsWith('unmask=/proc/acpi:')));
  assert.ok(agyPodmanArgs.includes('/sys/firmware:ro,nosuid,nodev,noexec'));

  assert.throws(
    () => buildContainerSecurityArgs({ usernsSandbox: true, pidsLimit: 256, seccompProfilePath: '' }),
    /seccomp-acp-sandbox\.json/
  );
  assert.throws(
    () => buildContainerSecurityArgs({ usernsSandbox: true, pidsLimit: 256, containerRuntime: 'unknown' }),
    /Refusing to apply systempaths=unconfined/
  );

  // Runtime inspection parsing: Docker, Podman, podman-docker emulation, remote Podman, conflicting & garbage
  const dockerVerJson = JSON.stringify({
    Client: { Version: '29.9.2' },
    Server: {
      Platform: { Name: '' },
      Components: [{ Name: 'Engine', Details: { Module: 'github.com/moby/moby/v2' } }],
    },
  });
  const dockerInfoJson = JSON.stringify({
    ID: 'e2034927-f619-4969-b7c8-fe4e76396389',
    Driver: 'overlayfs',
    Plugins: { Volume: ['local'], Network: ['bridge'] },
  });
  const podmanInfoJson = JSON.stringify({
    host: { buildahVersion: '1.46.0', conmon: { package: 'conmon-2.2.1' } },
    store: { graphDriverName: 'overlay', containerStore: { number: 0 } },
  });
  const podmanEmulationVerJson = JSON.stringify({ Client: { APIVersion: '6.2.0', Version: '6.2.0' } });
  const remotePodmanVerJson = JSON.stringify({
    Client: { Version: '29.9.2' },
    Server: {
      Platform: { Name: 'linux/amd64/fedora-45' },
      Components: [
        { Name: 'Podman Engine', Version: '6.2.0' },
        { Name: 'Conmon', Version: 'conmon version 2.2.1' },
        { Name: 'OCI Runtime (crun)', Version: 'crun version 1.31' },
        { Name: 'Engine', Version: '6.2.0' },
      ],
    },
  });
  const remotePodmanCompatInfoJson = JSON.stringify({
    ID: '2704ac44-e195-4cac-b4e9-12291f64d826',
    Driver: 'overlay',
    DriverStatus: [
      ['Backing Filesystem', 'xfs'],
      ['Supports shifting', 'true'],
      ['Supports volatile', 'true'],
    ],
    Plugins: {
      Volume: ['local'],
      Network: ['bridge', 'macvlan', 'ipvlan'],
      Log: ['k8s-file', 'none', 'passthrough', 'journald'],
    },
    DockerRootDir: '/var/lib/containers/storage',
    ServerVersion: '6.2.0',
  });
  const remotePodmanCustomRootInfoJson = JSON.stringify({
    ID: '2704ac44-e195-4cac-b4e9-12291f64d826',
    Driver: 'overlay',
    Plugins: {
      Volume: ['local'],
      Network: ['bridge'],
      Log: ['k8s-file', 'none', 'passthrough', 'journald'],
    },
    DockerRootDir: '/srv/custom-podman-graphroot',
  });

  assert.equal(
    parseContainerRuntimeInspection({ versionJson: dockerVerJson, infoJson: dockerInfoJson }).runtime,
    'docker'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: podmanEmulationVerJson, infoJson: podmanInfoJson }).runtime,
    'podman'
  );
  assert.equal(
    parseContainerRuntimeInspection({
      versionJson: podmanEmulationVerJson,
      infoJson: podmanInfoJson,
      versionText: 'Client: Podman Engine\nVersion: 6.2.0',
    }).runtime,
    'podman'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: remotePodmanVerJson, infoJson: null }).runtime,
    'podman'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: remotePodmanVerJson, infoJson: remotePodmanCompatInfoJson }).runtime,
    'podman'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: remotePodmanVerJson, infoJson: remotePodmanCustomRootInfoJson }).runtime,
    'podman'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: dockerVerJson, infoJson: remotePodmanCompatInfoJson }).runtime,
    'unknown'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: dockerVerJson, infoJson: podmanInfoJson }).runtime,
    'unknown'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: 'not-json', infoJson: dockerInfoJson }).runtime,
    'unknown'
  );
  assert.equal(
    parseContainerRuntimeInspection({ versionJson: null, infoJson: null, versionText: 'docker version 6.2.0' }).runtime,
    'unknown'
  );
  assert.equal(
    parseContainerRuntimeInspection({
      versionJson: JSON.stringify({ Client: { Version: '1.0' }, Server: { Components: [{ Name: 'Mystery' }] } }),
      infoJson: null,
    }).runtime,
    'unknown'
  );
  assert.equal(
    detectContainerRuntimeFromCli((args) => {
      if (args[0] === 'version' && args.includes('--format')) return podmanEmulationVerJson;
      if (args[0] === 'info' && args.includes('--format')) return podmanInfoJson;
      return null;
    }),
    'podman'
  );
  assert.equal(detectContainerRuntimeFromCli(() => 'garbage-output'), 'unknown');

  const defaultContainerArgs = buildContainerSecurityArgs({ usernsSandbox: false, pidsLimit: 256 });
  assert.ok(!defaultContainerArgs.some((a) => a.startsWith('seccomp=')));
  assert.ok(!defaultContainerArgs.includes('systempaths=unconfined'));
  assert.ok(!defaultContainerArgs.some((a) => a.startsWith('unmask=')));
  assert.ok(!defaultContainerArgs.some((a) => a.includes('/sys/firmware')));

  const agyExecArgs = buildAcpHardenedEnvArgs({
    usernsSandbox: true,
    targetCmd: '/opt/acp-tools/antigravity-acp/antigravity',
    secretKeys: ['CUSTOM_SECRET'],
  });
  assert.ok(agyExecArgs.includes('ENSEMBLE_SCRUB_MARKER=1'));
  assert.ok(!agyExecArgs.some((a) => a.includes('AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX')));
  assert.ok(!agyExecArgs.some((a) => a.includes('libensemble_nodump.so')));
  assert.ok(agyExecArgs.includes('ENSEMBLE_SECRET_KEYS=CUSTOM_SECRET'));

  const defaultExecArgs = buildAcpHardenedEnvArgs({
    usernsSandbox: false,
    targetCmd: 'npx',
  });
  assert.ok(defaultExecArgs.includes('ENSEMBLE_ACP_LAUNCH=1'));
  assert.ok(defaultExecArgs.includes('LD_PRELOAD=/usr/local/lib/libensemble_nodump.so'));
  assert.ok(!defaultExecArgs.some((a) => a.includes('AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX')));

  assert.deepEqual(
    buildAcpSpawnArgs({
      usernsSandbox: true,
      dockerMode: true,
      useHardenedSessionImage: true,
      baseArgs: ['acp'],
    }),
    ['acp', '--sandbox']
  );
  assert.deepEqual(
    buildAcpSpawnArgs({
      usernsSandbox: false,
      dockerMode: true,
      useHardenedSessionImage: true,
      baseArgs: ['acp'],
    }),
    ['acp']
  );

  assert.deepEqual(buildProbeTmpfsArgs(false), ['--tmpfs', '/tmp:rw,nosuid,nodev,size=512m']);
  assert.deepEqual(buildProbeTmpfsArgs(true), ['--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=512m']);

  const agyHardenedProbe = buildDisposableProbeTargetArgs({
    usernsSandbox: true,
    useHardenedSessionImage: true,
    cmd: '/opt/acp-tools/antigravity-acp/antigravity',
    args: ['acp'],
  });
  assert.equal(agyHardenedProbe.envTargetCmd, 'sh');
  assert.equal(agyHardenedProbe.containerTargetArgs[0], '/usr/local/bin/acp-exec');
  assert.equal(agyHardenedProbe.containerTargetArgs[1], '/bin/sh');
  assert.ok(agyHardenedProbe.containerTargetArgs[3].includes('/sys/firmware'));
  assert.equal(agyHardenedProbe.containerTargetArgs.at(-1), '--sandbox');

  const agyCustomProbe = buildDisposableProbeTargetArgs({
    usernsSandbox: true,
    useHardenedSessionImage: false,
    cmd: 'agy',
    args: ['acp'],
  });
  assert.equal(agyCustomProbe.containerTargetArgs[0], '/bin/sh');
  assert.ok(agyCustomProbe.containerTargetArgs[2].includes('/sys/firmware'));
  assert.equal(agyCustomProbe.containerTargetArgs.at(-1), 'acp');

  const codexProbe = buildDisposableProbeTargetArgs({
    usernsSandbox: false,
    useHardenedSessionImage: true,
    cmd: 'npx',
    args: ['-y', '@zed-industries/codex-acp'],
  });
  assert.equal(codexProbe.envTargetCmd, 'npx');
  assert.deepEqual(codexProbe.containerTargetArgs, [
    '/usr/local/bin/acp-exec',
    'npx',
    '-y',
    '@zed-industries/codex-acp',
  ]);

  await verifyUsernsSandboxInContainer('ensemble-chat-ok', async (args) => {
    assert.equal(args[0], 'exec');
    assert.ok(args.includes('10001:10002'));
    return '';
  });
  await assert.rejects(
    () =>
      verifyUsernsSandboxInContainer('ensemble-chat-blocked', async () => {
        throw new Error('unshare(CLONE_NEWUSER) failed: Operation not permitted (errno=1)');
      }),
    /Antigravity terminal sandbox.*unavailable.*Refusing to start Antigravity unsandboxed/i
  );
  await assert.rejects(
    () =>
      verifyUsernsSandboxInContainer('ensemble-chat-apparmor', async () => {
        throw new Error('mount(proc) in userns failed: Permission denied (errno=13)');
      }),
    (err) =>
      /Antigravity terminal sandbox.*unavailable/i.test(err.message) &&
      /AppArmor denied mount\("proc"\).*EACCES\/errno 13/i.test(err.message) &&
      /allowAntigravityAppArmorUnconfined/.test(err.message) &&
      /Allow AppArmor relaxation for Antigravity sandbox/.test(err.message) &&
      /Refusing to start Antigravity unsandboxed/i.test(err.message)
  );
  await assert.rejects(
    () =>
      verifyUsernsSandboxInContainer('ensemble-chat-systempaths', async () => {
        throw new Error('mount(proc) in userns failed: Operation not permitted (errno=1)');
      }),
    (err) =>
      /mount\("proc"\).*EPERM\/errno 1/i.test(err.message) &&
      /mnt_already_visible/.test(err.message) &&
      /systempaths=unconfined/.test(err.message) &&
      !/AppArmor denied mount/.test(err.message)
  );
  assert.match(
    describeUsernsSandboxFailure(
      'mount(proc) in userns failed: Permission denied (errno=13)'
    ),
    /AppArmor denied mount\("proc"\).*allowAntigravityAppArmorUnconfined/
  );
  assert.match(
    describeUsernsSandboxFailure(
      'mount(proc) in userns failed: Operation not permitted (errno=1)'
    ),
    /EPERM\/errno 1.*systempaths=unconfined/
  );
  await verifyFirmwareMaskedInContainer('ensemble-chat-custom-ok', async (args) => {
    assert.equal(args[0], 'exec');
    assert.equal(args[2], '/bin/sh');
    return '';
  });
  await assert.rejects(
    () =>
      verifyFirmwareMaskedInContainer('ensemble-chat-custom-exposed', async () => {
        throw new Error('/sys/firmware is not masked/empty: acpi dmi efi memmap');
      }),
    /\/sys\/firmware masking check failed/i
  );
});

test('Stop during setup cancels cleanly without error events and next message succeeds', async () => {
  const user = createUser({
    username: `cancel_owner_${Date.now()}`,
    email: `cancel_owner_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const otherUser = createUser({
    username: `cancel_other_${Date.now()}`,
    email: `cancel_other_${Date.now()}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });

  const scriptDir = mkdtempSync(join(tmpdir(), 'ensemble-mock-cancel-setup-'));
  const agentScript = join(scriptDir, 'agent.mjs');
  const modeFile = join(scriptDir, 'mode.txt');
  const spawnLogFile = join(scriptDir, 'spawns.log');
  writeFileSync(modeFile, 'hang-init', 'utf8');
  writeFileSync(
    agentScript,
    `
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
appendFileSync(${JSON.stringify(spawnLogFile)}, process.pid + ':' + mode + '\\n', 'utf8');

const rl = createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (mode === 'hang-init') return;
    if (mode === 'fail-init') {
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'boom init failure' } });
    }
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  }
  if (msg.method === 'session/new') {
    if (mode === 'hang-session-new') return;
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_cancel_ok' } });
  }
  if (msg.method === 'session/prompt') {
    if (mode === 'hang-prompt') return;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_cancel_ok',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered OK' } },
      },
    });
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8'
  );

  const provId = `prov_cancel_${Date.now()}`;
  const modelId = `mdl_cancel_${Date.now()}`;
  const convId = `conv_cancel_${Date.now()}`;
  const provider = upsertProvider({
    id: provId,
    name: 'Mock Cancel Setup ACP',
    kind: 'acp',
    command: process.execPath,
    args: [agentScript],
    enabled: true,
  });
  const modelEntry = upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-cancel-model',
    displayName: 'Mock Cancel Model',
    enabled: true,
  });
  createConversation({ id: convId, userId: user.id, title: 'Cancel Setup', modelEntryId: modelId });

  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const events = [];
  const userEvents = [];
  const timeline = [];
  const manager = new AcpManager(
    (cId, msg) => {
      events.push({ cId, msg });
      timeline.push({ channel: 'conv', id: cId, msg });
    },
    null,
    (uId, msg) => {
      userEvents.push({ uId, msg });
      timeline.push({ channel: 'user', id: uId, msg });
    }
  );

  const assertStopDuringSetupOrder = (label, expectedContainer = null) => {
    const tail = timeline.slice(-4);
    assert.equal(tail.length, 4, `${label}: expected 4 terminal events, got ${timeline.length}`);
    assert.equal(tail[0].channel, 'conv', `${label}: 1st event channel`);
    assert.deepEqual(tail[0].msg, {
      type: 'container_progress',
      conversationId: convId,
      progress: { step: 'stopped', progress: 0, label: 'Stopped' },
    });
    assert.equal(tail[1].channel, 'conv', `${label}: 2nd event channel`);
    assert.equal(tail[1].msg.type, 'session_state');
    assert.equal(tail[1].msg.state.status, 'idle');
    assert.equal(tail[1].msg.state.progress, null);
    assert.equal(tail[1].msg.state.notice, null);
    assert.equal(tail[1].msg.state.error, null);
    if (expectedContainer) {
      assert.equal(tail[1].msg.state.containerStatus, expectedContainer.containerStatus);
      assert.equal(tail[1].msg.state.containerName, expectedContainer.containerName);
    }
    assert.equal(tail[2].channel, 'conv', `${label}: 3rd event channel`);
    assert.equal(tail[2].msg.type, 'turn_complete');
    assert.equal(tail[2].msg.stopReason, 'cancelled');
    assert.equal(tail[2].msg.error, undefined);
    assert.equal(tail[3].channel, 'user', `${label}: 4th event channel`);
    assert.deepEqual(tail[3].msg, {
      type: 'conversation_running',
      conversationId: convId,
      running: false,
    });
  };

  const waitFor = async (predicate, label, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };

  const makeAssistantMsg = (suffix) => {
    const msg = {
      id: `msg_cancel_${suffix}_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      modelEntryId: modelId,
      modelDisplayName: 'Mock Cancel Model',
      isStreaming: true,
      createdAt: Date.now(),
    };
    saveMessage(msg);
    return msg;
  };

  try {
    // 1. Cancel during ACP initialize
    events.length = 0;
    userEvents.length = 0;
    timeline.length = 0;
    writeFileSync(modeFile, 'hang-init', 'utf8');
    const msg1 = makeAssistantMsg('init');
    const run1 = manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'First attempt',
      assistantMessage: msg1,
    });

    await waitFor(
      () =>
        events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'connecting') &&
        existsSync(spawnLogFile),
      'session connecting during initialize'
    );

    // Tenant isolation sanity check: non-owner cannot access this conversation to cancel it.
    assert.equal(getUserConversation(convId, otherUser.id), null);
    assert.equal(manager.isConversationRunning(convId), true);

    await manager.cancelTurn(convId);
    await run1;

    assert.equal(
      events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'error'),
      false,
      'must not emit error progress on cancel during initialize'
    );
    assert.equal(
      events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'error'),
      false,
      'must not emit error session_state on cancel during initialize'
    );
    assertStopDuringSetupOrder('cancel during initialize');
    assert.equal(manager.getRuntimeState(convId), null);
    assert.equal(manager.isConversationRunning(convId), false);
    const saved1 = listUserMessages(convId, user.id).find((m) => m.id === msg1.id);
    assert.equal(msg1.isStreaming, false);
    assert.equal(saved1?.stopReason, 'cancelled');
    assert.equal(saved1?.error, undefined);

    // 2. Cancel during session/new
    events.length = 0;
    userEvents.length = 0;
    timeline.length = 0;
    writeFileSync(modeFile, 'hang-session-new', 'utf8');
    const msg2 = makeAssistantMsg('sessnew');
    const run2 = manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Second attempt',
      assistantMessage: msg2,
    });

    await waitFor(
      () => readFileSync(spawnLogFile, 'utf8').includes('hang-session-new'),
      'second ACP spawn during session/new'
    );
    await new Promise((r) => setTimeout(r, 80));
    await manager.cancelTurn(convId);
    await run2;

    assert.equal(
      events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'error'),
      false,
      'must not emit error session_state on cancel during session/new'
    );
    assertStopDuringSetupOrder('cancel during session/new');
    assert.equal(manager.getRuntimeState(convId), null);

    // 3. Cancel during ensureChatContainer (before any ACP process spawns)
    events.length = 0;
    userEvents.length = 0;
    timeline.length = 0;
    const spawnsBeforeContainerCancel = readFileSync(spawnLogFile, 'utf8').trim().split('\n').length;
    const origEnsureChatContainer = manager.ensureChatContainer.bind(manager);
    let containerAbortObserved = false;
    manager.ensureChatContainer = async (p) => {
      updateConversation(p.conversationId, p.userId, { containerStatus: 'starting' });
      manager.emitProgress(p.conversationId, {
        step: 'container',
        progress: 55,
        label: 'Spinning up isolated Docker container...',
      });
      await new Promise((_, reject) => {
        const signal = p.setupContext?.signal;
        if (signal?.aborted) {
          containerAbortObserved = true;
          reject(new Error('aborted'));
          return;
        }
        signal?.addEventListener(
          'abort',
          () => {
            containerAbortObserved = true;
            reject(new Error('aborted'));
          },
          { once: true }
        );
      });
    };
    const msg3 = makeAssistantMsg('container');
    const run3 = manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Third attempt',
      assistantMessage: msg3,
    });
    await waitFor(
      () => events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'container'),
      'container progress emitted'
    );
    await manager.cancelTurn(convId);
    await run3;
    manager.ensureChatContainer = origEnsureChatContainer;

    assert.equal(containerAbortObserved, true, 'setupContext.signal must abort ensureChatContainer');
    assert.equal(
      readFileSync(spawnLogFile, 'utf8').trim().split('\n').length,
      spawnsBeforeContainerCancel,
      'must not spawn ACP process when cancelled during container setup'
    );
    assert.equal(
      events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'stopped'),
      true
    );
    assert.equal(
      events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'error'),
      false
    );
    assertStopDuringSetupOrder('cancel during ensureChatContainer', {
      containerStatus: 'none',
      containerName: null,
    });
    assert.equal(getUserConversation(convId, user.id)?.containerStatus, 'none');
    assert.equal(manager.getRuntimeState(convId), null);

    // 4. Stop after stale container removal (#59): must NOT restore deleted containerName/containerStatus
    const staleContainerName = 'ensemble-chat-stale-fake';
    for (const startPath of [
      { initialStatus: 'stopped', simulateStartThenRemove: false },
      { initialStatus: 'ready', simulateStartThenRemove: false },
      { initialStatus: 'stopped', simulateStartThenRemove: true },
    ]) {
      events.length = 0;
      userEvents.length = 0;
      timeline.length = 0;
      updateConversation(convId, user.id, {
        containerName: staleContainerName,
        containerStatus: startPath.initialStatus,
      });
      manager.ensureChatContainer = async (p) => {
        if (startPath.simulateStartThenRemove) {
          p.setupContext?.onContainerStarted?.(staleContainerName);
        }
        p.setupContext?.onContainerRemoved?.(staleContainerName);
        // Simulate ensureChatContainer updating DB to provisioning before Stop arrives
        updateConversation(p.conversationId, p.userId, {
          containerName: staleContainerName,
          containerStatus: 'provisioning',
        });
        manager.emitProgress(p.conversationId, {
          step: 'workspace',
          progress: 25,
          label: 'Mounting persistent chat workspace...',
        });
        await new Promise((_, reject) => {
          p.setupContext?.signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        });
      };
      const msgStale = makeAssistantMsg(`stale_${startPath.initialStatus}_${startPath.simulateStartThenRemove}`);
      const runStale = manager.runPrompt({
        conversationId: convId,
        userId: user.id,
        provider,
        modelEntry,
        permissionPolicy: 'auto-all',
        promptText: 'Stale removal test',
        assistantMessage: msgStale,
      });
      await waitFor(
        () => events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'workspace'),
        'stale removal progress'
      );
      await manager.cancelTurn(convId);
      await runStale;
      manager.ensureChatContainer = origEnsureChatContainer;

      const convAfterStale = getUserConversation(convId, user.id);
      assert.equal(convAfterStale?.containerStatus, 'none');
      assert.equal(convAfterStale?.containerName, null);
      assertStopDuringSetupOrder(`stale removal (${startPath.initialStatus}, started=${startPath.simulateStartThenRemove})`, {
        containerStatus: 'none',
        containerName: null,
      });
    }

    // 5. Async dockerd reconciliation & tenant/run isolation (#60)
    await assert.rejects(
      () => verifyUsernsSandboxInContainer('ensemble-chat-abort', async () => '', AbortSignal.abort()),
      /Setup cancelled/i
    );
    await assert.rejects(
      () => verifyFirmwareMaskedInContainer('ensemble-chat-abort', async () => '', AbortSignal.abort()),
      /Setup cancelled/i
    );

    const reconcileCalls = [];
    // 5a. Container not yet created on first check -> missing
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-async-1',
        action: 'remove',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          throw new Error('No such container');
        },
      }),
      'missing'
    );
    // 5b. Container appears asynchronously with matching owner labels -> removed
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-async-1',
        action: 'remove',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          if (args[0] === 'inspect') return `true\t${convId}\t${user.id}`;
          return '';
        },
      }),
      'removed'
    );
    assert.deepEqual(reconcileCalls[1], ['rm', '-f', 'ensemble-chat-async-1']);

    // 5c. Container belongs to another user -> skipped (never removed)
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-other-user',
        action: 'remove',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          return `true\t${convId}\t${otherUser.id}`;
        },
      }),
      'skipped'
    );
    assert.equal(reconcileCalls.length, 1);

    // 5d. Container belongs to another conversation -> skipped (never stopped)
    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-other-conv',
      containerStatus: 'stopped',
    });
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-other-conv',
        action: 'stop',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          return `true\tconv_someone_else\t${user.id}`;
        },
      }),
      'skipped'
    );
    assert.equal(reconcileCalls.length, 1);

    // 5d-2. action 'stop' with mismatched DB containerName -> skipped without inspecting
    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-different',
      containerStatus: 'stopped',
    });
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-old',
        action: 'stop',
        execDockerFn: async () => {
          throw new Error('should not inspect');
        },
      }),
      'skipped'
    );

    // 5e. Aborted docker start finished asynchronously -> stopped
    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-async-start',
      containerStatus: 'stopped',
    });
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-async-start',
        action: 'stop',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          if (args[0] === 'inspect') return `true\t${convId}\t${user.id}`;
          return '';
        },
      }),
      'stopped'
    );
    assert.deepEqual(reconcileCalls[1], ['stop', '-t', '3', 'ensemble-chat-async-start']);

    // 5e-2. #68 regression: concurrent standalone adoption during inspect for both 'remove' and 'stop'
    updateConversation(convId, user.id, { containerName: null, containerStatus: 'none' });
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-race-remove',
        action: 'remove',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          // Simulate standalone ensureChatContainer adopting the container while inspect is in flight
          updateConversation(convId, user.id, {
            containerName: 'ensemble-chat-race-remove',
            containerStatus: 'ready',
          });
          return `true\t${convId}\t${user.id}`;
        },
      }),
      'skipped'
    );
    assert.equal(reconcileCalls.length, 1, 'must not call rm -f after concurrent adoption');

    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-race-stop',
      containerStatus: 'stopped',
    });
    reconcileCalls.length = 0;
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-race-stop',
        action: 'stop',
        execDockerFn: async (args) => {
          reconcileCalls.push(args);
          // Simulate standalone ensureChatContainer adopting the container while inspect is in flight
          updateConversation(convId, user.id, {
            containerName: 'ensemble-chat-race-stop',
            containerStatus: 'ready',
          });
          return `true\t${convId}\t${user.id}`;
        },
      }),
      'skipped'
    );
    assert.equal(reconcileCalls.length, 1, 'must not call stop after concurrent adoption');

    // 5e-3. #68 regression: standalone ensureChatContainer clears pending reconciliations
    updateConversation(convId, user.id, { containerName: null, containerStatus: 'none' });
    manager.scheduleAbortedContainerReconciliation({
      conversationId: convId,
      userId: user.id,
      containerName: 'ensemble-chat-pending-clear',
      action: 'remove',
      delaysMs: [60_000],
    });
    assert.equal(manager.pendingContainerReconciliations.has(convId), true);
    await manager.ensureChatContainer({
      conversationId: convId,
      userId: user.id,
      provider,
      account: null,
      standalone: true,
    });
    assert.equal(
      manager.pendingContainerReconciliations.has(convId),
      false,
      'standalone ensureChatContainer must cancel pending reconciliations'
    );

    // 5e-4. Non-blocking straggler reaper removes unowned running container when DB says 'none'
    updateConversation(convId, user.id, { containerName: null, containerStatus: 'none' });
    const reaperCalls = [];
    assert.equal(
      await manager.reapStragglerContainerIfUnowned({
        containerName: 'ensemble-chat-straggler',
        labelConvId: convId,
        labelUserId: otherUser.id,
        execDockerFn: async (args) => {
          reaperCalls.push(args);
          return '';
        },
      }),
      false,
      'straggler reaper must skip mismatched user label'
    );
    assert.equal(reaperCalls.length, 0);
    assert.equal(
      await manager.reapStragglerContainerIfUnowned({
        containerName: 'ensemble-chat-straggler',
        labelConvId: convId,
        labelUserId: user.id,
        execDockerFn: async (args) => {
          reaperCalls.push(args);
          return '';
        },
      }),
      true,
      'straggler reaper must remove running container when DB is none/null and labels match'
    );
    assert.deepEqual(reaperCalls, [['rm', '-f', 'ensemble-chat-straggler']]);
    manager.activePromptRuns.add(convId);
    reaperCalls.length = 0;
    try {
      assert.equal(
        await manager.reapStragglerContainerIfUnowned({
          containerName: 'ensemble-chat-straggler',
          labelConvId: convId,
          labelUserId: user.id,
          execDockerFn: async (args) => {
            reaperCalls.push(args);
            return '';
          },
        }),
        false,
        'straggler reaper must skip busy conversation'
      );
      assert.equal(reaperCalls.length, 0);
    } finally {
      manager.activePromptRuns.delete(convId);
    }
    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-owned',
      containerStatus: 'ready',
    });
    assert.equal(
      await manager.reapStragglerContainerIfUnowned({
        containerName: 'ensemble-chat-owned',
        labelConvId: convId,
        labelUserId: user.id,
        execDockerFn: async (args) => {
          reaperCalls.push(args);
          return '';
        },
      }),
      false,
      'straggler reaper must skip non-none DB status'
    );
    assert.equal(reaperCalls.length, 0);

    // 5f. Conversation already has a new containerName -> skipped
    updateConversation(convId, user.id, {
      containerName: 'ensemble-chat-new-active',
      containerStatus: 'ready',
    });
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-new-active',
        action: 'remove',
        execDockerFn: async () => {
          throw new Error('should not inspect');
        },
      }),
      'skipped'
    );
    assert.equal(
      await manager.reconcileAbortedContainer({
        conversationId: convId,
        userId: user.id,
        containerName: 'ensemble-chat-new-active',
        action: 'stop',
        execDockerFn: async () => {
          throw new Error('should not inspect');
        },
      }),
      'skipped'
    );
    updateConversation(convId, user.id, { containerName: null, containerStatus: 'none' });

    // 6. forceReset during streaming (session closed before session/prompt rejects)
    events.length = 0;
    userEvents.length = 0;
    timeline.length = 0;
    writeFileSync(modeFile, 'hang-prompt', 'utf8');
    const msgStream = makeAssistantMsg('forcereset');
    const runStream = manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Stream then force reset',
      assistantMessage: msgStream,
    });
    await waitFor(
      () => events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'streaming'),
      'session streaming'
    );
    await manager.cancelTurn(convId);
    await manager.closeActiveAcpProcess(convId);
    await runStream;

    assert.equal(
      events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'error'),
      false,
      'must not emit error session_state on forceReset during streaming'
    );
    assert.equal(
      events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'stopped'),
      false,
      'must not emit stopped container_progress when cancelled during streaming without active setup progress'
    );
    const streamTail = timeline.slice(-3);
    assert.equal(streamTail[0].msg.type, 'session_state');
    assert.equal(streamTail[0].msg.state.status, 'idle');
    assert.equal(streamTail[0].msg.state.error, null);
    assert.equal(streamTail[1].msg.type, 'turn_complete');
    assert.equal(streamTail[1].msg.stopReason, 'cancelled');
    assert.equal(streamTail[1].msg.error, undefined);
    assert.deepEqual(streamTail[2].msg, {
      type: 'conversation_running',
      conversationId: convId,
      running: false,
    });

    // 7. Non-Stop setup failure still reports error normally
    events.length = 0;
    userEvents.length = 0;
    timeline.length = 0;
    writeFileSync(modeFile, 'fail-init', 'utf8');
    const msgFail = makeAssistantMsg('failinit');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Should fail init',
      assistantMessage: msgFail,
    });

    assert.equal(
      events.some((e) => e.msg.type === 'container_progress' && e.msg.progress.step === 'error'),
      true,
      'non-stop setup failure must emit error progress'
    );
    assert.equal(
      events.some((e) => e.msg.type === 'session_state' && e.msg.state.status === 'error'),
      true,
      'non-stop setup failure must emit error session_state'
    );
    const failComplete = events.findLast((e) => e.msg.type === 'turn_complete');
    assert.equal(failComplete?.msg.stopReason, undefined);
    assert.ok(failComplete?.msg.error, 'non-stop setup failure must emit turn_complete.error');
    const savedFail = listUserMessages(convId, user.id).find((m) => m.id === msgFail.id);
    assert.ok(savedFail?.error);
    assert.equal(msgFail.isStreaming, false);

    // 8. Next message in the same chat starts setup cleanly and succeeds
    events.length = 0;
    writeFileSync(modeFile, 'normal', 'utf8');
    const msg4 = makeAssistantMsg('recovered');
    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'auto-all',
      promptText: 'Fourth attempt',
      assistantMessage: msg4,
    });

    const saved4 = listUserMessages(convId, user.id).find((m) => m.id === msg4.id);
    assert.equal(msg4.isStreaming, false);
    assert.equal(saved4?.content, 'Recovered OK');
    assert.equal(saved4?.stopReason, 'end_turn');
    assert.equal(saved4?.error, undefined);
  } finally {
    await manager.closeActiveAcpProcess(convId);
    if (prevDisableDocker === undefined) delete process.env.ENSEMBLE_DISABLE_DOCKER;
    else process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    deleteModelEntry(modelId);
    deleteProvider(provId);
    deleteUserConversation(convId, user.id);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(user.id, otherUser.id);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test('Container lifecycle lock prevents reaper/reconcile from racing standalone ensureChatContainer (#70)', async () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const user = createUser({
    username: `lock_owner_${suffix}`,
    email: `lock_owner_${suffix}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const provId = `prov_lock_${suffix}`;
  const modelId = `mdl_lock_${suffix}`;
  const provider = upsertProvider({
    id: provId,
    name: 'Mock Lock ACP',
    kind: 'acp',
    command: process.execPath,
    args: ['--version'],
    enabled: true,
  });
  upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-lock-model',
    displayName: 'Mock Lock Model',
    enabled: true,
  });

  const { closeConversationSocketServer } = await import('../dist/server/secret-gateway.js');
  const manager = new AcpManager(
    () => {},
    (_req, res) => {
      res.end();
    },
    () => {}
  );

  const convIds = [];
  const makeConversation = (label) => {
    const convId = `lc${label}_${suffix}`.slice(0, 40);
    createConversation({ id: convId, userId: user.id, title: `Lock ${label}`, modelEntryId: modelId });
    updateConversation(convId, user.id, { containerName: null, containerStatus: 'none' });
    convIds.push(convId);
    const containerName = `ensemble-chat-${convId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    return { convId, containerName };
  };

  const makeDockerSim = ({ convId, userId, containerName }) => {
    const containers = new Map();
    containers.set(containerName, {
      running: true,
      sec: 'v3',
      account: 'none',
      convId,
      userId,
    });
    const ops = [];
    let hook = null;
    const docker = async (args, _timeout, signal) => {
      if (signal?.aborted) throw new Error('aborted');
      const op = args[0];
      ops.push(args);
      if (hook) await hook(args);
      if (op === 'network') return '';
      if (op === 'ps') {
        return Array.from(containers.entries())
          .map(([name, c]) => `${name}\t${c.running ? 'running' : 'exited'}\t${c.convId}\t${c.userId}`)
          .join('\n');
      }
      if (op === 'inspect') {
        const name = args[args.length - 1];
        const c = containers.get(name);
        if (!c) throw new Error('No such container');
        const format = args[args.indexOf('-f') + 1] ?? '';
        if (format.includes('ensemble.conversation')) {
          return `${c.running}\t${c.convId}\t${c.userId}`;
        }
        return `${c.running}\t${c.sec}\t${c.account}`;
      }
      if (op === 'exec') return '';
      if (op === 'run') {
        const nameIdx = args.indexOf('--name');
        const name = nameIdx >= 0 ? args[nameIdx + 1] : 'ensemble-chat-auto';
        const getLabel = (key) => {
          const idx = args.findIndex(
            (a, i) =>
              a === '--label' &&
              typeof args[i + 1] === 'string' &&
              args[i + 1].startsWith(`${key}=`)
          );
          return idx >= 0 ? args[idx + 1].slice(key.length + 1) : '';
        };
        containers.set(name, {
          running: true,
          sec: getLabel('ensemble.sec_v2') || 'v3',
          account: getLabel('ensemble.account') || 'none',
          convId: getLabel('ensemble.conversation'),
          userId: getLabel('ensemble.user'),
        });
        return 'fake-container-id';
      }
      if (op === 'rm') {
        containers.delete(args[args.length - 1]);
        return '';
      }
      if (op === 'start') {
        const c = containers.get(args[args.length - 1]);
        if (!c) throw new Error('No such container');
        c.running = true;
        return '';
      }
      if (op === 'stop') {
        const c = containers.get(args[args.length - 1]);
        if (c) c.running = false;
        return '';
      }
      throw new Error(`unexpected docker op: ${args.join(' ')}`);
    };
    return {
      docker,
      containers,
      ops,
      setHook(fn) {
        hook = fn;
      },
    };
  };

  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  try {
    // Race 1 (#70): reaper during standalone ensureChatContainer socket check must skip, not remove.
    {
      const { convId, containerName } = makeConversation('r1');
      const sim = makeDockerSim({ convId, userId: user.id, containerName });
      const socketCheckEntered = deferred();
      const releaseSocketCheck = deferred();
      sim.setHook(async (args) => {
        if (args[0] === 'exec') {
          socketCheckEntered.resolve();
          await releaseSocketCheck.promise;
        }
      });
      const ensurePromise = manager.ensureChatContainer({
        conversationId: convId,
        userId: user.id,
        provider,
        account: null,
        standalone: true,
        execDockerFn: sim.docker,
      });
      try {
        await socketCheckEntered.promise;
        const reaperAffected = await manager.reapExpiredContainers(Date.now(), sim.docker);
        assert.equal(reaperAffected, 0, 'race 1: reaper must skip while setup lock is held');
        assert.equal(
          sim.ops.some((args) => args[0] === 'rm'),
          false,
          'race 1: reaper must not remove container during socket check'
        );
        assert.equal(
          sim.containers.has(containerName),
          true,
          'race 1: container must still exist while ensure is mid-setup'
        );
      } finally {
        releaseSocketCheck.resolve();
      }
      const ensured = await ensurePromise;
      assert.equal(ensured.containerName, containerName);
      assert.equal(sim.containers.get(containerName)?.running, true);
      const conv = getUserConversation(convId, user.id);
      assert.equal(conv.containerStatus, 'ready');
      assert.equal(conv.containerName, containerName);
    }

    // Race 2 (#70): standalone ensure during reaper rm -f must wait, then recreate against final state.
    {
      const { convId, containerName } = makeConversation('r2');
      const sim = makeDockerSim({ convId, userId: user.id, containerName });
      const rmEntered = deferred();
      const releaseRm = deferred();
      sim.setHook(async (args) => {
        if (args[0] === 'rm') {
          rmEntered.resolve();
          await releaseRm.promise;
        }
      });
      const reapPromise = manager.reapExpiredContainers(Date.now(), sim.docker);
      let ensurePromise;
      try {
        await rmEntered.promise;
        ensurePromise = manager.ensureChatContainer({
          conversationId: convId,
          userId: user.id,
          provider,
          account: null,
          standalone: true,
          execDockerFn: sim.docker,
        });
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(
          sim.ops.some((args) => args[0] === 'inspect' || args[0] === 'run'),
          false,
          'race 2: ensure must wait behind in-flight reaper rm before touching Docker'
        );
        const midConv = getUserConversation(convId, user.id);
        assert.equal(midConv.containerStatus, 'none');
        assert.equal(midConv.containerName, null);
        assert.equal(sim.containers.has(containerName), true, 'race 2: rm is still in flight');
      } finally {
        releaseRm.resolve();
      }
      const [reaperAffected, ensured] = await Promise.all([reapPromise, ensurePromise]);
      assert.equal(reaperAffected, 1);
      assert.equal(ensured.containerName, containerName);
      assert.equal(sim.containers.get(containerName)?.running, true, 'race 2: fresh container must exist');
      const rmIdx = sim.ops.findIndex((args) => args[0] === 'rm');
      const inspectIdx = sim.ops.findIndex((args, i) => i > rmIdx && args[0] === 'inspect');
      const runIdx = sim.ops.findIndex((args) => args[0] === 'run');
      assert.ok(rmIdx >= 0 && inspectIdx > rmIdx, 'race 2: ensure inspect must run after rm completes');
      assert.ok(runIdx > rmIdx, 'race 2: ensure docker run must run after rm completes');
      const conv = getUserConversation(convId, user.id);
      assert.equal(conv.containerStatus, 'ready');
      assert.equal(conv.containerName, containerName);
    }

    // Race 3 (#70): reconcile('remove') during standalone ensure socket check must skip.
    {
      const { convId, containerName } = makeConversation('r3');
      const sim = makeDockerSim({ convId, userId: user.id, containerName });
      const socketCheckEntered = deferred();
      const releaseSocketCheck = deferred();
      sim.setHook(async (args) => {
        if (args[0] === 'exec') {
          socketCheckEntered.resolve();
          await releaseSocketCheck.promise;
        }
      });
      const ensurePromise = manager.ensureChatContainer({
        conversationId: convId,
        userId: user.id,
        provider,
        account: null,
        standalone: true,
        execDockerFn: sim.docker,
      });
      try {
        await socketCheckEntered.promise;
        const outcome = await manager.reconcileAbortedContainer({
          conversationId: convId,
          userId: user.id,
          containerName,
          action: 'remove',
          execDockerFn: sim.docker,
        });
        assert.equal(outcome, 'skipped', 'race 3: reconcile must skip while setup lock is held');
        assert.equal(
          sim.ops.some((args) => args[0] === 'rm'),
          false,
          'race 3: reconcile must not remove container during socket check'
        );
      } finally {
        releaseSocketCheck.resolve();
      }
      const ensured = await ensurePromise;
      assert.equal(ensured.containerName, containerName);
      assert.equal(sim.containers.get(containerName)?.running, true);
      const conv = getUserConversation(convId, user.id);
      assert.equal(conv.containerStatus, 'ready');
      assert.equal(conv.containerName, containerName);
    }
  } finally {
    for (const convId of convIds) {
      await closeConversationSocketServer(convId).catch(() => {});
      deleteUserConversation(convId, user.id);
    }
    deleteModelEntry(modelId);
    deleteProvider(provId);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('AppArmor setting toggle removes relaxed Antigravity containers/sessions and recreates stale containers (#75)', async () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `aa_toggle_${suffix}`,
    email: `aa_toggle_${suffix}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const provId = `prov_aa_${suffix}`;
  const modelId = `mdl_aa_${suffix}`;
  const provider = upsertProvider({
    id: provId,
    name: 'Mock Antigravity ACP',
    kind: 'acp',
    command: 'agy',
    args: ['acp'],
    registryAgentId: 'antigravity-acp',
    enabled: true,
  });
  upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-aa-model',
    displayName: 'Mock AA Model',
    enabled: true,
  });

  const manager = new AcpManager(
    () => {},
    null,
    () => {}
  );

  const makeDockerSim = ({ convId, userId, containerName, sec, running = true }) => {
    const containers = new Map([
      [containerName, { running, sec, account: 'none', convId, userId }],
    ]);
    const ops = [];
    const docker = async (args, _timeout, signal) => {
      if (signal?.aborted) throw new Error('aborted');
      const op = args[0];
      ops.push(args);
      if (op === 'network') return '';
      if (op === 'ps') {
        // Simulate `docker ps -a --filter label=ensemble.sec_v2=... --format ...`
        const format = args[args.indexOf('--format') + 1] ?? '';
        const wantsRelaxed = args.includes('label=ensemble.sec_v2=v3-userns-aa-unconfined');
        return Array.from(containers.entries())
          .filter(([, c]) => !wantsRelaxed || c.sec === 'v3-userns-aa-unconfined')
          .map(([name, c]) =>
            format.includes('ensemble.conversation')
              ? `${name}\t${c.convId}\t${c.userId}`
              : `${name}\t${c.running ? 'running' : 'exited'}\t${c.convId}\t${c.userId}`
          )
          .join('\n');
      }
      if (op === 'inspect') {
        const name = args[args.length - 1];
        const c = containers.get(name);
        if (!c) throw new Error('No such container');
        const format = args[args.indexOf('-f') + 1] ?? '';
        if (format.includes('ensemble.conversation')) {
          return `${c.running}\t${c.convId}\t${c.userId}`;
        }
        return `${c.running}\t${c.sec}\t${c.account}`;
      }
      if (op === 'exec') return '';
      if (op === 'run') {
        const nameIdx = args.indexOf('--name');
        const name = nameIdx >= 0 ? args[nameIdx + 1] : 'ensemble-chat-auto';
        const getLabel = (key) => {
          const idx = args.findIndex(
            (a, i) =>
              a === '--label' &&
              typeof args[i + 1] === 'string' &&
              args[i + 1].startsWith(`${key}=`)
          );
          return idx >= 0 ? args[idx + 1].slice(key.length + 1) : '';
        };
        containers.set(name, {
          running: true,
          sec: getLabel('ensemble.sec_v2') || 'v3',
          account: getLabel('ensemble.account') || 'none',
          convId: getLabel('ensemble.conversation'),
          userId: getLabel('ensemble.user'),
        });
        return 'fake-container-id';
      }
      if (op === 'rm') {
        containers.delete(args[args.length - 1]);
        return '';
      }
      if (op === 'start') {
        const c = containers.get(args[args.length - 1]);
        if (!c) throw new Error('No such container');
        c.running = true;
        return '';
      }
      if (op === 'stop') {
        const c = containers.get(args[args.length - 1]);
        if (c) c.running = false;
        return '';
      }
      throw new Error(`unexpected docker op: ${args.join(' ')}`);
    };
    return { docker, containers, ops };
  };

  const makeFakeSession = (convId, containerName) => ({
    conversationId: convId,
    userId: user.id,
    providerId: provId,
    modelEntryId: modelId,
    rawModelId: 'mock-aa-model',
    agentId: null,
    agentTools: null,
    accountId: null,
    workspaceHostDir: '',
    projectMount: null,
    containerCwd: '/workspace',
    containerName,
    dockerMode: true,
    permissionPolicy: 'ask',
    thinkingLevel: null,
    thoughtConfigOptionId: null,
    thoughtOptionValues: [],
    child: {
      stdin: { destroy() {} },
      stdout: { destroy() {} },
      stderr: { destroy() {} },
      killed: true,
      exitCode: 0,
      kill() {},
    },
    connection: {
      close() {},
      agent: {},
    },
    acpSessionId: 'sess_aa',
    historyNeedsReplay: false,
    workspaceGuidanceSent: false,
    hadAttachedDevices: false,
    state: {
      conversationId: convId,
      status: 'idle',
      containerStatus: 'ready',
      containerName,
    },
    activeTurn: null,
    pendingPermissions: new Map(),
    terminals: new Map(),
    releasedTerminalOutputs: new Map(),
    stderrBuffer: '',
  });

  const convIds = [];
  try {
    updateSiteSettings({ allowAntigravityAppArmorUnconfined: true });

    // Direction 1: setting ON recreates a stale non-relaxed Antigravity container with
    // the AppArmor-relaxed label and `--security-opt apparmor=unconfined`.
    const convOnId = `aaon_${suffix}`.slice(0, 40);
    createConversation({ id: convOnId, userId: user.id, title: 'AA On', modelEntryId: modelId });
    convIds.push(convOnId);
    const containerOn = `ensemble-chat-${convOnId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    updateConversation(convOnId, user.id, {
      containerName: containerOn,
      containerStatus: 'ready',
    });
    const simOn = makeDockerSim({
      convId: convOnId,
      userId: user.id,
      containerName: containerOn,
      sec: 'v3-userns',
      running: true,
    });
    const ensuredOn = await manager.ensureChatContainer({
      conversationId: convOnId,
      userId: user.id,
      provider,
      account: null,
      standalone: true,
      execDockerFn: simOn.docker,
      containerRuntime: 'docker',
      hostAppArmorEnabled: true,
    });
    assert.equal(ensuredOn.containerName, containerOn);
    assert.equal(simOn.ops[0]?.[0] === 'rm' || simOn.ops.some((a) => a[0] === 'rm'), true);
    assert.ok(
      simOn.ops.some((a) => a[0] === 'run' && a.includes('apparmor=unconfined')),
      'setting ON must create relaxed Antigravity container with apparmor=unconfined'
    );
    assert.equal(simOn.containers.get(containerOn)?.sec, 'v3-userns-aa-unconfined');
    assert.equal(getUserConversation(convOnId, user.id)?.containerStatus, 'ready');

    // Direction 2a: setting OFF with an existing relaxed container must stop/remove it,
    // end its live session, clear DB state, and then fail closed naming the setting.
    updateSiteSettings({ allowAntigravityAppArmorUnconfined: false });
    manager.sessions.set(convOnId, makeFakeSession(convOnId, containerOn));
    const opsBeforeOff = simOn.ops.length;
    await assert.rejects(
      () =>
        manager.ensureChatContainer({
          conversationId: convOnId,
          userId: user.id,
          provider,
          account: null,
          standalone: true,
          execDockerFn: simOn.docker,
          containerRuntime: 'docker',
          hostAppArmorEnabled: true,
        }),
      /Allow AppArmor relaxation for Antigravity sandbox.*allowAntigravityAppArmorUnconfined/
    );
    assert.equal(simOn.containers.has(containerOn), false, 'relaxed container must be removed');
    const offOps = simOn.ops.slice(opsBeforeOff);
    assert.ok(offOps.some((a) => a[0] === 'stop'), 'relaxed running container must be stopped');
    assert.ok(offOps.some((a) => a[0] === 'rm'), 'relaxed container must be removed');
    assert.equal(manager.sessions.has(convOnId), false, 'live session must be ended');
    const convAfterOff = getUserConversation(convOnId, user.id);
    assert.equal(convAfterOff?.containerName, null);
    assert.equal(convAfterOff?.containerStatus, 'none');

    // Direction 2b: disabling the setting immediately tears down running relaxed containers
    // using the per-conversation container lifecycle lock (waits behind an in-flight op).
    const convOffId = `aaoff_${suffix}`.slice(0, 40);
    createConversation({ id: convOffId, userId: user.id, title: 'AA Off', modelEntryId: modelId });
    convIds.push(convOffId);
    const containerOff = `ensemble-chat-${convOffId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    updateConversation(convOffId, user.id, {
      containerName: containerOff,
      containerStatus: 'ready',
    });
    const simOff = makeDockerSim({
      convId: convOffId,
      userId: user.id,
      containerName: containerOff,
      sec: 'v3-userns-aa-unconfined',
      running: true,
    });
    manager.sessions.set(convOffId, makeFakeSession(convOffId, containerOff));

    const releaseLock = await manager.acquireContainerLock(convOffId);
    const enforcePromise = manager.enforceAntigravityAppArmorContainers({
      execDockerFn: simOff.docker,
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(simOff.containers.has(containerOff), true, 'teardown must wait for lock');
    assert.equal(
      simOff.ops.some((a) => a[0] === 'stop' || a[0] === 'rm'),
      false,
      'teardown must not touch container while lock is held'
    );
    releaseLock();
    const removed = await enforcePromise;
    assert.deepEqual(removed.removed, [containerOff]);
    assert.equal(simOff.containers.has(containerOff), false);
    assert.ok(simOff.ops.some((a) => a[0] === 'stop'));
    assert.ok(simOff.ops.some((a) => a[0] === 'rm'));
    assert.equal(manager.sessions.has(convOffId), false);
    const convOffAfter = getUserConversation(convOffId, user.id);
    assert.equal(convOffAfter?.containerName, null);
    assert.equal(convOffAfter?.containerStatus, 'none');
    assert.deepEqual(await manager.enforceAntigravityAppArmorContainers({ execDockerFn: simOff.docker }), {
      removed: [],
      failed: [],
    });
  } finally {
    updateSiteSettings(prevSettings);
    for (const convId of convIds) {
      await manager.closeActiveAcpProcess(convId).catch(() => {});
      deleteUserConversation(convId, user.id);
    }
    deleteModelEntry(modelId);
    deleteProvider(provId);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('Docker failure during AppArmor disable reports failure, retries via reaper, and blocks relaxed session reuse (#77)', async () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const prevSettings = getSiteSettings();
  const user = createUser({
    username: `aa77_${suffix}`,
    email: `aa77_${suffix}@example.com`,
    passwordHash: hashPassword('pass1234'),
    role: 'user',
  });
  const provId = `prov_aa77_${suffix}`;
  const modelId = `mdl_aa77_${suffix}`;
  const provider = upsertProvider({
    id: provId,
    name: 'Mock Antigravity 77',
    kind: 'acp',
    command: 'agy',
    args: ['acp'],
    registryAgentId: 'antigravity-acp',
    enabled: true,
  });
  upsertModelEntry({
    id: modelId,
    providerId: provId,
    rawModelId: 'mock-aa77-model',
    displayName: 'Mock AA77 Model',
    enabled: true,
  });
  const modelEntry = getModelEntry(modelId);
  assert.ok(modelEntry);

  const manager = new AcpManager(
    () => {},
    null,
    () => {}
  );

  const makeDockerSim = ({ convId, userId, containerName }) => {
    const containers = new Map([
      [containerName, { running: true, sec: 'v3-userns-aa-unconfined', account: 'none', convId, userId }],
    ]);
    const ops = [];
    let fail = false;
    const docker = async (args, _timeout, signal) => {
      if (signal?.aborted) throw new Error('aborted');
      ops.push(args);
      if (fail) throw new Error('simulated docker daemon unavailable');
      const op = args[0];
      if (op === 'network') return '';
      if (op === 'ps') {
        return Array.from(containers.entries())
          .filter(([, c]) => c.sec === 'v3-userns-aa-unconfined')
          .map(([name, c]) => `${name}\t${c.convId}\t${c.userId}`)
          .join('\n');
      }
      if (op === 'inspect') {
        const name = args[args.length - 1];
        const c = containers.get(name);
        if (!c) throw new Error('No such container');
        const format = args[args.indexOf('-f') + 1] ?? '';
        if (format.includes('ensemble.conversation')) {
          return `${c.running}\t${c.convId}\t${c.userId}`;
        }
        return `${c.running}\t${c.sec}\t${c.account}`;
      }
      if (op === 'exec') return '';
      if (op === 'rm') {
        containers.delete(args[args.length - 1]);
        return '';
      }
      if (op === 'stop') {
        const c = containers.get(args[args.length - 1]);
        if (c) c.running = false;
        return '';
      }
      if (op === 'run') {
        const nameIdx = args.indexOf('--name');
        const name = nameIdx >= 0 ? args[nameIdx + 1] : 'ensemble-chat-auto';
        containers.set(name, {
          running: true,
          sec: 'v3-userns-aa-unconfined',
          account: 'none',
          convId,
          userId,
        });
        return 'fake-id';
      }
      throw new Error(`unexpected docker op: ${args.join(' ')}`);
    };
    return {
      docker,
      containers,
      ops,
      setFail(value) {
        fail = value;
      },
    };
  };

  const makeFakeSession = (convId, containerName) => ({
    conversationId: convId,
    userId: user.id,
    providerId: provId,
    modelEntryId: modelId,
    rawModelId: 'mock-aa77-model',
    agentId: null,
    agentTools: null,
    accountId: null,
    workspaceHostDir: '',
    projectMount: null,
    containerCwd: '/workspace',
    containerName,
    dockerMode: true,
    permissionPolicy: 'ask',
    thinkingLevel: null,
    thoughtConfigOptionId: null,
    thoughtOptionValues: [],
    child: {
      stdin: { destroy() {} },
      stdout: { destroy() {} },
      stderr: { destroy() {} },
      killed: true,
      exitCode: 0,
      kill() {},
    },
    connection: { close() {}, agent: {} },
    acpSessionId: 'sess_aa77',
    historyNeedsReplay: false,
    workspaceGuidanceSent: false,
    hadAttachedDevices: false,
    state: {
      conversationId: convId,
      status: 'idle',
      containerStatus: 'ready',
      containerName,
    },
    activeTurn: null,
    pendingPermissions: new Map(),
    terminals: new Map(),
    releasedTerminalOutputs: new Map(),
    stderrBuffer: '',
  });

  const convIds = [];
  try {
    updateSiteSettings({ allowAntigravityAppArmorUnconfined: false });

    // 1. Enforcement during Docker failure reports failed entries and still ends live session
    const convFailId = `aa77fail_${suffix}`.slice(0, 40);
    createConversation({ id: convFailId, userId: user.id, title: 'AA77 Fail', modelEntryId: modelId });
    convIds.push(convFailId);
    const containerFail = `ensemble-chat-${convFailId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    updateConversation(convFailId, user.id, {
      containerName: containerFail,
      containerStatus: 'ready',
    });
    const simFail = makeDockerSim({
      convId: convFailId,
      userId: user.id,
      containerName: containerFail,
    });
    simFail.setFail(true);
    manager.sessions.set(convFailId, makeFakeSession(convFailId, containerFail));

    const failedEnforcement = await manager.enforceAntigravityAppArmorContainers({
      execDockerFn: simFail.docker,
      hostAppArmorEnabled: true,
    });
    assert.deepEqual(failedEnforcement.removed, []);
    assert.ok(
      failedEnforcement.failed.some((f) => f.target === 'docker ps' && /simulated docker/.test(f.error)),
      'docker ps failure must be reported'
    );
    assert.ok(
      failedEnforcement.failed.some((f) => f.target === containerFail && /simulated docker/.test(f.error)),
      'per-container inspect failure must be reported'
    );
    assert.equal(
      manager.sessions.has(convFailId),
      false,
      'live relaxed session must be ended even when Docker errors'
    );
    assert.equal(simFail.containers.has(containerFail), true, 'container remains while Docker is failing');

    // 2. Docker recovers: reaper retries enforcement and removes the relaxed container
    simFail.setFail(false);
    const affected = await manager.reapExpiredContainers(Date.now(), simFail.docker);
    assert.ok(affected >= 1, 'reaper should count the removed relaxed container');
    assert.equal(simFail.containers.has(containerFail), false, 'reaper retry must remove relaxed container');
    const convFailAfter = getUserConversation(convFailId, user.id);
    assert.equal(convFailAfter?.containerName, null);
    assert.equal(convFailAfter?.containerStatus, 'none');

    // 3. Session reuse guard: even if a relaxed live session still exists while setting is off,
    // ensureSession must tear it down under lock and fail closed instead of reusing it.
    const convGuardId = `aa77guard_${suffix}`.slice(0, 40);
    createConversation({ id: convGuardId, userId: user.id, title: 'AA77 Guard', modelEntryId: modelId });
    convIds.push(convGuardId);
    const containerGuard = `ensemble-chat-${convGuardId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    updateConversation(convGuardId, user.id, {
      containerName: containerGuard,
      containerStatus: 'ready',
    });
    const simGuard = makeDockerSim({
      convId: convGuardId,
      userId: user.id,
      containerName: containerGuard,
    });
    manager.sessions.set(convGuardId, makeFakeSession(convGuardId, containerGuard));

    await assert.rejects(
      () =>
        manager.ensureSession({
          conversationId: convGuardId,
          userId: user.id,
          provider,
          modelEntry,
          account: null,
          permissionPolicy: 'ask',
          containerRuntime: 'docker',
          hostAppArmorEnabled: true,
          execDockerFn: simGuard.docker,
        }),
      /Allow AppArmor relaxation for Antigravity sandbox.*allowAntigravityAppArmorUnconfined/
    );
    assert.equal(manager.sessions.has(convGuardId), false, 'relaxed session must not be reused');
    assert.equal(simGuard.containers.has(containerGuard), false, 'relaxed container must be removed');
    assert.ok(simGuard.ops.some((a) => a[0] === 'stop'), 'relaxed container must be stopped');
    assert.ok(simGuard.ops.some((a) => a[0] === 'rm'), 'relaxed container must be removed');
    const convGuardAfter = getUserConversation(convGuardId, user.id);
    assert.equal(convGuardAfter?.containerName, null);
    assert.equal(convGuardAfter?.containerStatus, 'none');

    // 4. Even with Docker still failing, ensureSession guard ends live session and fails closed
    const convGuardErrId = `aa77guarderr_${suffix}`.slice(0, 40);
    createConversation({ id: convGuardErrId, userId: user.id, title: 'AA77 Guard Err', modelEntryId: modelId });
    convIds.push(convGuardErrId);
    const containerGuardErr = `ensemble-chat-${convGuardErrId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
    updateConversation(convGuardErrId, user.id, {
      containerName: containerGuardErr,
      containerStatus: 'ready',
    });
    const simGuardErr = makeDockerSim({
      convId: convGuardErrId,
      userId: user.id,
      containerName: containerGuardErr,
    });
    simGuardErr.setFail(true);
    manager.sessions.set(convGuardErrId, makeFakeSession(convGuardErrId, containerGuardErr));
    await assert.rejects(
      () =>
        manager.ensureSession({
          conversationId: convGuardErrId,
          userId: user.id,
          provider,
          modelEntry,
          account: null,
          permissionPolicy: 'ask',
          containerRuntime: 'docker',
          hostAppArmorEnabled: true,
          execDockerFn: simGuardErr.docker,
        }),
      /Allow AppArmor relaxation for Antigravity sandbox.*allowAntigravityAppArmorUnconfined/
    );
    assert.equal(manager.sessions.has(convGuardErrId), false, 'relaxed session must be ended even on Docker error');
  } finally {
    updateSiteSettings(prevSettings);
    for (const convId of convIds) {
      await manager.closeActiveAcpProcess(convId).catch(() => {});
      deleteUserConversation(convId, user.id);
    }
    deleteModelEntry(modelId);
    deleteProvider(provId);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  }
});

test('Ensemble harness loads prompt-send images, reads images via read_file, and preserves permissionPolicy across mode switches', async () => {
  const prevPort = process.env.PORT;
  const prevDisableDocker = process.env.ENSEMBLE_DISABLE_DOCKER;
  process.env.ENSEMBLE_DISABLE_DOCKER = '1';

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const user = createUser({
    username: `imgperm_${suffix}`,
    email: `imgperm_${suffix}@example.com`,
    passwordHash: hashPassword('testpass123'),
    role: 'admin',
  });
  const convId = `conv_imgperm_${suffix}`.slice(0, 40);
  const conv = createConversation({
    id: convId,
    userId: user.id,
    title: 'Image & Permission Test',
    permissionPolicy: 'auto-all',
  });
  const modelId = `model_imgperm_${suffix}`;
  const provider = getProvider('ensemble-sandbox');
  assert.ok(provider);
  const accId = `acc_imgperm_${suffix}`;
  const receivedRequests = [];
  const mockServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(bodyText);
      receivedRequests.push({ url: req.url, body: parsed });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      if (receivedRequests.length === 1) {
        const tc = {
          index: 0,
          id: 'tc_read_img_1',
          type: 'function',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ path: '/workspace/uploads/second.png' }),
          },
        };
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [tc] } }] })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Both images inspected!' } }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const addr = mockServer.address();
  const mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

  const { handleGatewayHttp } = await import('../dist/server/secret-gateway.js');
  const gwSrv = http.createServer((req, res) => {
    void handleGatewayHttp(req, res);
  });
  await new Promise((resolveListen) => gwSrv.listen(0, '127.0.0.1', resolveListen));
  const gwAddr = gwSrv.address();
  process.env.PORT = String(gwAddr.port);

  const acc = upsertProviderAccount({
    id: accId,
    providerId: 'ensemble-sandbox',
    label: 'Mock OpenAI Account',
    apiFormat: 'openai-compatible',
    baseUrl: mockBaseUrl,
    apiKey: 'mock-key',
    priority: 100,
    enabled: true,
    authState: 'not_required',
  });
  const modelEntry = upsertModelEntry({
    id: modelId,
    rawModelId: 'gpt-4o-mock',
    displayName: 'GPT-4o Mock',
    providerId: 'ensemble-sandbox',
    accountId: acc.id,
    enabled: true,
  });

  // Valid 1x1 transparent PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const wsDir = getUserWorkspaceDir(user.id, conv.id);
  const uploadsDir = join(wsDir, 'uploads');
  mkdirSync(uploadsDir, { recursive: true });
  writeFileSync(join(uploadsDir, 'first.png'), pngBytes);
  writeFileSync(join(uploadsDir, 'second.png'), pngBytes);

  const emittedStates = [];
  const manager = new AcpManager((_cid, msg) => {
    if (msg.type === 'session_state') {
      emittedStates.push(msg.state);
    }
  });

  try {
    const assistantMsg = {
      id: `msg_a_${suffix}`,
      conversationId: conv.id,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      isStreaming: true,
      createdAt: Date.now(),
    };
    await manager.runPrompt({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'admin',
      provider,
      modelEntry,
      account: acc,
      permissionPolicy: 'auto-all',
      thinkingLevel: 'off',
      promptText: 'Compare first.png and read second.png',
      attachments: [
        {
          id: 'att_first',
          name: 'first.png',
          workspacePath: 'uploads/first.png',
          mimeType: 'image/png',
          size: pngBytes.byteLength,
          category: 'image',
          attachedToContext: true,
        },
      ],
      assistantMessage: assistantMsg,
    });

    assert.equal(receivedRequests.length, 2, 'mock gateway should receive prompt round + post-tool round');

    // Verify prompt-send image arrived in round 1 (deduplicated even though sent via both ACP block and _meta)
    const round1User = receivedRequests[0].body.messages.find((m) => m.role === 'user');
    assert.ok(Array.isArray(round1User?.content), 'round 1 user content should be multipart array');
    const round1Images = round1User.content.filter((p) => p.type === 'image_url');
    assert.equal(round1Images.length, 1, 'round 1 must include exactly 1 deduplicated prompt image');
    assert.ok(
      round1Images[0].image_url.url.startsWith('data:image/png;base64,'),
      'round 1 image must be PNG data URL'
    );

    // Verify read_file tool image arrived in round 2 as follow-up user image_url message
    const round2Messages = receivedRequests[1].body.messages;
    const toolIdx = round2Messages.findIndex((m) => m.role === 'tool');
    assert.ok(toolIdx >= 0, 'round 2 must contain tool result message');
    assert.match(round2Messages[toolIdx].content, /Loaded image .*\/uploads\/second\.png \(image\/png, 70 B\) into visual context\./);
    const postToolUser = round2Messages[toolIdx + 1];
    assert.equal(postToolUser?.role, 'user', 'tool image must follow in a user message for OpenAI compat');
    const round2ToolImages = postToolUser.content.filter((p) => p.type === 'image_url');
    assert.equal(round2ToolImages.length, 1, 'round 2 must include the image read by read_file');
    assert.ok(round2ToolImages[0].image_url.url.includes(pngBytes.toString('base64')));

    // Verify live permission policy sync across setMode('ask') on ensemble-sandbox
    const session = manager.sessions.get(conv.id);
    assert.ok(session, 'live session should exist');
    assert.equal(session.permissionPolicy, 'auto-all');
    manager.updateSessionPermissionPolicy(conv.id, 'ask');
    assert.equal(session.permissionPolicy, 'ask');
    assert.equal(session.state.permissionPolicy, 'ask');
    await manager.setMode(conv.id, 'ask');
    assert.equal(session.permissionPolicy, 'ask', 'mode=ask must not overwrite permissionPolicy');
    assert.equal(session.state.permissionPolicy, 'ask');
    assert.equal(session.state.modes?.currentModeId, 'ask');
    assert.equal(emittedStates[emittedStates.length - 1]?.permissionPolicy, 'ask');
  } finally {
    await manager.closeAll().catch(() => {});
    gwSrv.close();
    mockServer.close();
    deleteUserConversation(conv.id, user.id);
    deleteModelEntry(modelId);
    deleteProviderAccount(accId);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
    if (prevDisableDocker === undefined) {
      delete process.env.ENSEMBLE_DISABLE_DOCKER;
    } else {
      process.env.ENSEMBLE_DISABLE_DOCKER = prevDisableDocker;
    }
  }
});
