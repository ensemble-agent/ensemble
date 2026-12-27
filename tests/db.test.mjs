import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-db-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const {
  attachMessageBranchMeta,
  bulkUpdateModels,
  consumeOneTimeShare,
  createConversation,
  createPortForward,
  createUser,
  db,
  deleteAgent,
  deletePortForward,
  deleteProvider,
  deleteProviderAccount,
  deleteUserConversation,
  deleteUserMessagesFrom,
  ensureConversationBranchLinks,
  getActiveLeafIdForNewTurn,
  getConversationByShareToken,
  getModelEntry,
  getProviderAccount,
  getSiteSettings,
  getUserConversation,
  getUserMessage,
  listUserConversations,
  listUserMessages,
  listUserModels,
  listUserModelsAndAgents,
  resolveModelOrAgentForUser,
  saveMessage,
  setConversationActiveLeaf,
  setConversationShare,
  setUserModelPermission,
  switchConversationMessageBranch,
  updateConversation,
  updateSiteSettings,
  upsertAgent,
  upsertModelEntry,
  upsertProvider,
  upsertProviderAccount,
} = await import('../dist/server/db.js');
const {
  clampPermissionPolicy,
  isPermissionPolicyAllowed,
  resolveEffectivePermissionSettings,
} = await import('../dist/shared/permissions.js');
const { decryptSecret, encryptSecret, hashPassword, verifyPassword } = await import('../dist/server/auth.js');
const { formatModelDisplayName, inferModelIcon } = await import('../dist/server/model-utils.js');
const { groupModelsByProvider, resolveModelProviderGroup } = await import('../dist/shared/model-providers.js');
const { handleRateLimitAndRotate, refreshExpiredRateLimits, selectActiveAccount } = await import('../dist/server/account-rotator.js');

after(() => {
  db.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('Model formatting and icon inference transform raw IDs cleanly', () => {
  assert.equal(formatModelDisplayName('gemini-4-hydrogen'), 'Gemini 4 Hydrogen');
  assert.equal(formatModelDisplayName('gemini-2.5-pro'), 'Gemini 2.5 Pro');
  assert.equal(formatModelDisplayName('GEMINI-2.5-PRO'), 'Gemini 2.5 Pro');
  assert.equal(formatModelDisplayName('claude-sonnet-4-5'), 'Claude Sonnet 4.5');
  assert.equal(formatModelDisplayName('gpt-4o-mini'), 'GPT-4o Mini');
  assert.equal(inferModelIcon('gemini-4-hydrogen'), 'gemini');
  assert.equal(inferModelIcon('claude-sonnet-4-5'), 'claude');
  assert.equal(inferModelIcon('gpt-4o-mini'), 'openai');
  // Raw model brand takes precedence over harness hint
  assert.equal(inferModelIcon('deepseek-r1', 'OpenCode (Official ACP)'), 'deepseek');
  assert.equal(inferModelIcon('claude-sonnet-4-5', 'antigravity-acp'), 'claude');
  assert.equal(inferModelIcon('qwq-32b', 'Ensemble'), 'qwen');

  const grouped = groupModelsByProvider([
    { id: '1', displayName: 'Qwen 2.5 Coder', iconKey: 'qwen' },
    { id: '2', displayName: 'DeepSeek R1', iconKey: 'deepseek' },
    { id: '3', displayName: 'Gemini 2.5 Pro', iconKey: 'gemini' },
    { id: '4', displayName: 'GPT-4o', iconKey: 'openai' },
    { id: '5', displayName: 'Grok 3', iconKey: 'spark' },
    { id: '6', displayName: 'Custom Model', iconKey: 'spark', providerGroup: 'Internal Lab' },
  ]);
  assert.deepEqual(
    grouped.map((g) => g.label),
    ['Gemini', 'GPT / OpenAI', 'DeepSeek', 'Qwen', 'Grok', 'Internal Lab']
  );
  assert.equal(resolveModelProviderGroup({ displayName: 'GPT-4.1', iconKey: 'openai' }).key, 'openai');
});

test('Multi-user data separation isolates conversations, messages, and port forwards', () => {
  const pwHash = hashPassword('supersecret');
  assert.equal(verifyPassword('supersecret', pwHash), true);
  assert.equal(verifyPassword('wrongpass', pwHash), false);

  const u1 = createUser({
    username: `u1_${Date.now()}`,
    email: `u1_${Date.now()}@example.com`,
    passwordHash: pwHash,
    role: 'admin',
  });
  const u2 = createUser({
    username: `u2_${Date.now()}`,
    email: `u2_${Date.now()}@example.com`,
    passwordHash: pwHash,
    role: 'user',
  });

  const c1 = createConversation({
    id: `conv_u1_${Date.now()}`,
    userId: u1.id,
    title: 'User 1 Chat',
  });

  assert.equal(listUserConversations(u1.id).some((c) => c.id === c1.id), true);
  assert.equal(listUserConversations(u2.id).some((c) => c.id === c1.id), false);
  assert.equal(getUserConversation(c1.id, u2.id), null);

  updateConversation(c1.id, u1.id, { title: 'Renamed', pinned: true });
  assert.equal(getUserConversation(c1.id, u1.id)?.title, 'Renamed');

  const t1 = Date.now();
  saveMessage({
    id: `m1_${t1}`,
    conversationId: c1.id,
    userId: u1.id,
    role: 'user',
    content: 'Hello',
    createdAt: t1,
  });
  saveMessage({
    id: `m2_${t1}`,
    conversationId: c1.id,
    userId: u1.id,
    role: 'assistant',
    content: 'World',
    createdAt: t1 + 10,
  });
  assert.equal(listUserMessages(c1.id, u1.id).length, 2);
  assert.equal(listUserMessages(c1.id, u2.id).length, 0);

  deleteUserMessagesFrom(c1.id, u1.id, t1 + 10);
  assert.equal(listUserMessages(c1.id, u1.id).length, 1);

  const pf = createPortForward({
    userId: u1.id,
    conversationId: c1.id,
    containerName: 'ensemble-chat-test',
    containerPort: 4173,
    label: 'Preview',
    publicAccess: false,
  });
  assert.equal(pf.containerPort, 4173);
  deletePortForward(pf.id);

  deleteUserConversation(c1.id, u1.id);
  db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(u1.id, u2.id);
});

test('Provider account rotation switches with delay on rate limit and switches back on reset', async () => {
  assert.equal(getSiteSettings().containerRetentionHours, 6);

  const pid = `prov_rot_${Date.now()}`;
  const provider = upsertProvider({
    id: pid,
    name: 'Test Rotator Provider',
    kind: 'acp',
    rateLimitSwitchDelaySeconds: 0,
  });
  upsertModelEntry({ rawModelId: 'gemini-4-hydrogen', providerId: pid });

  const acc1 = upsertProviderAccount({
    id: `acc1_${Date.now()}`,
    providerId: pid,
    label: 'Account 1',
    priority: 1,
    apiKey: 'key-1',
  });
  const acc2 = upsertProviderAccount({
    id: `acc2_${Date.now()}`,
    providerId: pid,
    label: 'Account 2',
    priority: 2,
    apiKey: 'key-2',
  });

  assert.equal(selectActiveAccount(pid)?.id, acc1.id);
  const rotated = await handleRateLimitAndRotate(provider, acc1, '429 rate limit exceeded');
  assert.equal(rotated?.id, acc2.id);
  assert.equal(selectActiveAccount(pid)?.id, acc2.id);

  // Simulate limit reset elapsed
  upsertProviderAccount({
    id: acc1.id,
    providerId: pid,
    label: acc1.label,
    status: 'rate_limited',
    rateLimitedUntil: Date.now() - 1000,
  });
  refreshExpiredRateLimits(pid);
  assert.equal(selectActiveAccount(pid)?.id, acc1.id);

  // Verify switch delay emits concise notice and 0% -> 100% progress ticks
  const delayedProvider = { ...provider, rateLimitSwitchDelaySeconds: 1 };
  const ticks = [];
  const rotatedDelayed = await handleRateLimitAndRotate(
    delayedProvider,
    acc1,
    '429 rate limit exceeded',
    (msg, pct) => ticks.push({ msg, pct })
  );
  assert.equal(rotatedDelayed?.id, acc2.id);
  assert.ok(ticks.length >= 2);
  assert.equal(ticks[0].pct, 0);
  assert.match(ticks[0].msg, /^Switching to Account 2 in \d+s$/);
  assert.equal(ticks[ticks.length - 1].pct, 100);
  assert.equal(ticks[ticks.length - 1].msg, 'Switching to Account 2...');

  deleteProviderAccount(acc1.id);
  deleteProviderAccount(acc2.id);
  deleteProvider(pid);
});

test('Encrypted credentials and model specs persist safely in SQLite', () => {
  const secret = 'sk-test-secret-123456';
  const encrypted = encryptSecret(secret);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSecret(encrypted), secret);

  const pid = `prov_sec_${Date.now()}`;
  upsertProvider({ id: pid, name: 'Encrypted Provider', kind: 'openai' });

  const acc = upsertProviderAccount({
    id: `acc_sec_${Date.now()}`,
    providerId: pid,
    label: 'Encrypted Account',
    apiKey: secret,
    env: { CUSTOM_TOKEN: 'tok-xyz' },
  });

  const rawRow = db.prepare('SELECT api_key, env_json FROM provider_accounts WHERE id = ?').get(acc.id);
  assert.ok(rawRow.api_key.startsWith('enc:v1:'), 'API key must be encrypted at rest');
  assert.ok(rawRow.env_json.startsWith('enc:v1:'), 'Account env JSON must be encrypted at rest');

  const unmasked = getProviderAccount(acc.id, true);
  assert.equal(unmasked?.apiKey, secret);
  assert.equal(unmasked?.env?.CUSTOM_TOKEN, 'tok-xyz');

  const model = upsertModelEntry({
    rawModelId: 'gpt-4o-mini',
    providerId: pid,
    providerGroup: 'OpenAI Custom',
    systemPrompt: 'Always respond concisely.',
    temperature: 0.4,
    thinkingLevels: ['low', 'medium', 'high'],
    defaultThinkingLevel: 'high',
    enabled: true,
  });
  const loadedModel = getModelEntry(model.id);
  assert.equal(loadedModel?.providerGroup, 'OpenAI Custom');
  assert.equal(loadedModel?.systemPrompt, 'Always respond concisely.');
  assert.equal(loadedModel?.temperature, 0.4);
  assert.deepEqual(loadedModel?.thinkingLevels, ['low', 'medium', 'high']);
  assert.equal(loadedModel?.defaultThinkingLevel, 'high');

  const userModels = listUserModels();
  assert.ok(userModels.some((m) => m.id === 'model-ensemble-sandbox-pro' && Array.isArray(m.thinkingLevels)));
  assert.ok(userModels.some((m) => m.id === model.id && m.providerGroup === 'OpenAI Custom'));

  const ocGoModel = upsertModelEntry({
    rawModelId: 'opencode-go/deepseek-v4-pro',
    providerId: 'opencode-acp',
    enabled: true,
  });
  assert.equal(ocGoModel.displayName, 'DeepSeek V4 Pro');
  assert.equal(ocGoModel.iconKey, 'deepseek');
  assert.equal(ocGoModel.providerGroup, 'OpenCode');
  const ocGoGroup = resolveModelProviderGroup(ocGoModel);
  assert.equal(ocGoGroup.key, 'deepseek');
  assert.equal(ocGoGroup.label, 'DeepSeek');
  assert.equal(ocGoGroup.iconKey, 'deepseek');

  const ocGoMimoModel = upsertModelEntry({
    rawModelId: 'opencode-go/mimo-v2-pro',
    providerId: 'opencode-acp',
    enabled: true,
  });
  assert.equal(ocGoMimoModel.displayName, 'MiMo V2 Pro');
  assert.equal(ocGoMimoModel.iconKey, 'mimo');
  assert.equal(ocGoMimoModel.providerGroup, 'OpenCode');
  const ocGoMimoGroup = resolveModelProviderGroup(ocGoMimoModel);
  assert.equal(ocGoMimoGroup.key, 'mimo');
  assert.equal(ocGoMimoGroup.label, 'MiMo');
  assert.equal(ocGoMimoGroup.iconKey, 'mimo');

  const mergedOpenCodeGroups = groupModelsByProvider([
    ocGoModel,
    ocGoMimoModel,
    { displayName: 'Big Pickle', iconKey: 'opencode', rawModelId: 'opencode/big-pickle' },
    { displayName: 'Legacy Go Model', iconKey: 'spark', providerGroup: 'OpenCode Go' },
  ]);
  const groupsByKey = new Map(mergedOpenCodeGroups.map((g) => [g.key, g]));
  assert.equal(groupsByKey.get('opencode')?.label, 'OpenCode');
  assert.equal(groupsByKey.get('opencode')?.models.length, 2);
  assert.equal(groupsByKey.get('deepseek')?.models.length, 1);
  assert.equal(groupsByKey.get('mimo')?.models.length, 1);
  db.prepare('DELETE FROM models WHERE id IN (?, ?)').run(ocGoModel.id, ocGoMimoModel.id);

  assert.equal(getSiteSettings().ensembleMcpEnabled, true);
  assert.equal(getSiteSettings().modelPickerSplitByProvider, true);
  const updatedSettings = updateSiteSettings({ modelPickerSplitByProvider: false });
  assert.equal(updatedSettings.modelPickerSplitByProvider, false);
  updateSiteSettings({ modelPickerSplitByProvider: true });

  deleteProviderAccount(acc.id);
  deleteProvider(pid);
});

test('Chat sharing generates opaque tokens, switches modes, and revokes cleanly', () => {
  const pwHash = hashPassword('sharepass');
  const owner = createUser({
    username: `share_owner_${Date.now()}`,
    email: `share_owner_${Date.now()}@example.com`,
    passwordHash: pwHash,
    role: 'user',
  });
  const other = createUser({
    username: `share_other_${Date.now()}`,
    email: `share_other_${Date.now()}@example.com`,
    passwordHash: pwHash,
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_share_${Date.now()}`,
    userId: owner.id,
    title: 'Shared chat',
  });

  assert.equal(conv.shareMode, null);
  assert.equal(conv.shareToken, null);
  assert.equal(getConversationByShareToken('nonexistent'), null);

  // Only the owner can configure sharing
  assert.equal(setConversationShare(conv.id, other.id, 'public'), null);
  assert.equal(getUserConversation(conv.id, owner.id)?.shareMode ?? null, null);

  const pub = setConversationShare(conv.id, owner.id, 'public');
  assert.equal(pub?.shareMode, 'public');
  assert.ok(pub?.shareToken && pub.shareToken.length >= 32);
  assert.equal(getConversationByShareToken(pub.shareToken)?.id, conv.id);

  // Switching access mode keeps the existing link token
  const reg = setConversationShare(conv.id, owner.id, 'registered');
  assert.equal(reg?.shareMode, 'registered');
  assert.equal(reg?.shareToken, pub.shareToken);
  assert.equal(getConversationByShareToken(pub.shareToken)?.shareMode, 'registered');

  // Revoking clears the token so old links stop resolving; re-sharing mints a new token
  const off = setConversationShare(conv.id, owner.id, 'off');
  assert.equal(off?.shareMode, null);
  assert.equal(off?.shareToken, null);
  assert.equal(getConversationByShareToken(pub.shareToken), null);

  const reshared = setConversationShare(conv.id, owner.id, 'public');
  assert.ok(reshared?.shareToken && reshared.shareToken !== pub.shareToken);
  assert.equal(getConversationByShareToken(pub.shareToken), null);
  assert.equal(getConversationByShareToken(reshared.shareToken)?.id, conv.id);

  // Expiration and one-time options persist and can be cleared
  const expiresAt = Date.now() + 60 * 60 * 1000;
  const timed = setConversationShare(conv.id, owner.id, 'public', {
    expiresAt,
    oneTime: true,
  });
  assert.equal(timed?.shareExpiresAt, expiresAt);
  assert.equal(timed?.shareOneTime, true);
  assert.equal(getConversationByShareToken(timed.shareToken)?.shareOneTime, true);

  const multi = setConversationShare(conv.id, owner.id, 'public', {
    expiresAt: null,
    oneTime: false,
  });
  assert.equal(multi?.shareExpiresAt, null);
  assert.equal(multi?.shareOneTime, false);

  const oneTime = setConversationShare(conv.id, owner.id, 'public', {
    expiresAt: null,
    oneTime: true,
  });
  assert.ok(oneTime?.shareToken);
  // First consumption clears the link; a second consumption is rejected
  assert.equal(consumeOneTimeShare(conv.id, oneTime.shareToken), true);
  assert.equal(getConversationByShareToken(oneTime.shareToken), null);
  assert.equal(consumeOneTimeShare(conv.id, oneTime.shareToken), false);
  const afterConsume = getUserConversation(conv.id, owner.id);
  assert.equal(afterConsume?.shareMode ?? null, null);
  assert.equal(afterConsume?.shareToken ?? null, null);
  assert.equal(afterConsume?.shareOneTime, false);

  assert.equal(getSiteSettings().chatSharingEnabled, true);
  assert.equal(getSiteSettings().allowPublicChatSharing, true);
  const toggled = updateSiteSettings({
    chatSharingEnabled: false,
    allowPublicChatSharing: false,
  });
  assert.equal(toggled.chatSharingEnabled, false);
  assert.equal(toggled.allowPublicChatSharing, false);
  updateSiteSettings({ chatSharingEnabled: true, allowPublicChatSharing: true });

  assert.equal(getSiteSettings().allowAntigravityAppArmorUnconfined, true);
  const aaOff = updateSiteSettings({ allowAntigravityAppArmorUnconfined: false });
  assert.equal(aaOff.allowAntigravityAppArmorUnconfined, false);
  assert.equal(getSiteSettings().allowAntigravityAppArmorUnconfined, false);
  // Malformed non-boolean values must never fail open and re-enable the security switch
  for (const invalidValue of ['false', 0, 1, null, {}, []]) {
    const unchanged = updateSiteSettings({ allowAntigravityAppArmorUnconfined: invalidValue });
    assert.equal(unchanged.allowAntigravityAppArmorUnconfined, false);
  }
  const aaOn = updateSiteSettings({ allowAntigravityAppArmorUnconfined: true });
  assert.equal(aaOn.allowAntigravityAppArmorUnconfined, true);
  assert.equal(getSiteSettings().allowAntigravityAppArmorUnconfined, true);
});

test('Per-provider, per-model, per-agent, and per-user permission defaults and caps resolve and enforce cleanly', () => {
  assert.equal(clampPermissionPolicy('auto-all', 'auto-read'), 'auto-read');
  assert.equal(clampPermissionPolicy('auto-read', 'ask'), 'ask');
  assert.equal(isPermissionPolicyAllowed('auto-all', 'auto-read'), false);
  assert.equal(isPermissionPolicyAllowed('auto-read', 'auto-read'), true);

  const combined = resolveEffectivePermissionSettings({
    providerDefault: 'auto-all',
    providerMax: 'auto-all',
    modelDefault: 'auto-all',
    modelMax: 'auto-read',
    agentDefault: 'auto-all',
    userOverride: 'auto-all',
  });
  assert.equal(combined.maxPermissionPolicy, 'auto-read');
  assert.equal(combined.defaultPermissionPolicy, 'auto-read');

  const user = createUser({
    username: `perm_${Date.now()}`,
    email: `perm_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const pid = `prov_perm_${Date.now()}`;
  upsertProvider({
    id: pid,
    name: 'Perm Provider',
    kind: 'acp',
    defaultPermissionPolicy: 'auto-read',
    maxPermissionPolicy: 'auto-read',
    enabled: true,
  });
  const m1 = upsertModelEntry({
    rawModelId: 'perm-model-1',
    providerId: pid,
    enabled: true,
  });
  const m2 = upsertModelEntry({
    rawModelId: 'perm-model-2',
    providerId: pid,
    enabled: true,
  });

  // Bulk update model defaults and caps
  bulkUpdateModels([m1.id, m2.id], {
    defaultPermissionPolicy: 'ask',
    maxPermissionPolicy: 'auto-read',
  });
  assert.equal(getModelEntry(m1.id)?.defaultPermissionPolicy, 'ask');
  assert.equal(getModelEntry(m2.id)?.maxPermissionPolicy, 'auto-read');

  // Create global agent inheriting base model cap but setting auto-all default (must clamp to auto-read!)
  const ag = upsertAgent({
    ownerUserId: user.id,
    isGlobal: true,
    name: 'Perm Agent',
    baseModelId: m1.id,
    defaultPermissionPolicy: 'auto-all',
    enabled: true,
  });

  const resolvedAg = resolveModelOrAgentForUser(ag.id, user.id, 'user');
  assert.equal(resolvedAg?.maxPermissionPolicy, 'auto-read');
  assert.equal(resolvedAg?.defaultPermissionPolicy, 'auto-read');

  // User overrides m2 to auto-read -> reflected in listUserModelsAndAgents
  setUserModelPermission(user.id, m2.id, 'auto-read');
  const userEntries = listUserModelsAndAgents(user.id, 'user', true);
  const entry2 = userEntries.find((e) => e.id === m2.id);
  assert.equal(entry2?.defaultPermissionPolicy, 'auto-read');
  assert.equal(entry2?.userPermissionPolicy, 'auto-read');
  assert.equal(entry2?.maxPermissionPolicy, 'auto-read');

  deleteAgent(ag.id);
  deleteProvider(pid);
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
});

test('Non-destructive message branching preserves prompt versions, attachments, and downstream history', () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const u1 = createUser({
    username: `br1_${suffix}`,
    email: `br1_${suffix}@example.com`,
    passwordHash: hashPassword('secret1234'),
    role: 'user',
  });
  const u2 = createUser({
    username: `br2_${suffix}`,
    email: `br2_${suffix}@example.com`,
    passwordHash: hashPassword('secret1234'),
    role: 'user',
  });
  const conv = createConversation({
    id: `conv_br_${suffix}`,
    userId: u1.id,
    title: 'Branching Chat',
  });

  const att1 = {
    id: 'att_1',
    name: 'shot1.png',
    workspacePath: 'uploads/shot1.png',
    mimeType: 'image/png',
    size: 120,
    category: 'image',
    attachedToContext: true,
  };
  const att2 = {
    id: 'att_2',
    name: 'notes.txt',
    workspacePath: 'uploads/notes.txt',
    mimeType: 'text/plain',
    size: 42,
    category: 'text',
    attachedToContext: true,
  };

  // Seed a legacy linear conversation (no parent_id links yet)
  const base = Date.now();
  const u1m1 = saveMessage({
    id: `u1_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'user',
    content: 'First prompt v1',
    attachments: [att1],
    createdAt: base,
  });
  const a1m1 = saveMessage({
    id: `a1_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'assistant',
    content: 'First answer v1',
    createdAt: base + 1,
  });
  const u2m1 = saveMessage({
    id: `u2_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'user',
    content: 'Second prompt v1',
    attachments: [att1, att2],
    createdAt: base + 2,
  });
  const a2m1 = saveMessage({
    id: `a2_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'assistant',
    content: 'Second answer v1',
    createdAt: base + 3,
  });

  const legacy = listUserMessages(conv.id, u1.id);
  assert.deepEqual(legacy.map((m) => m.id), [u1m1.id, a1m1.id, u2m1.id, a2m1.id]);
  assert.equal(legacy[0].versionCount, 1);

  // Edit root message U1 -> backfill legacy chain, clear active view to null, create U1b + A1b
  ensureConversationBranchLinks(conv.id, u1.id);
  assert.equal(getUserMessage(conv.id, u2.id, u1m1.id), null, 'tenant isolation on getUserMessage');
  assert.equal(switchConversationMessageBranch(conv.id, u2.id, u1m1.id), null, 'tenant isolation on switch');

  setConversationActiveLeaf(conv.id, u1.id, null);
  assert.equal(listUserMessages(conv.id, u1.id).length, 0, 'history cleared while on empty root branch');
  assert.equal(getActiveLeafIdForNewTurn(conv.id, u1.id), null);

  const u1m2 = saveMessage({
    id: `u1b_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'user',
    content: 'First prompt v2',
    attachments: [att2],
    parentId: null,
    createdAt: base + 10,
  });
  setConversationActiveLeaf(conv.id, u1.id, u1m2.id);
  const u1m2Meta = attachMessageBranchMeta(conv.id, u1.id, u1m2);
  assert.equal(u1m2Meta.versionIndex, 1);
  assert.equal(u1m2Meta.versionCount, 2);
  assert.deepEqual(u1m2Meta.siblingIds, [u1m1.id, u1m2.id]);

  const a1m2 = saveMessage({
    id: `a1b_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'assistant',
    content: 'First answer v2',
    parentId: u1m2.id,
    createdAt: base + 11,
  });
  setConversationActiveLeaf(conv.id, u1.id, a1m2.id);
  const branch2 = listUserMessages(conv.id, u1.id);
  assert.deepEqual(branch2.map((m) => m.id), [u1m2.id, a1m2.id]);
  assert.deepEqual(branch2[0].attachments, [att2]);

  // Switch back to U1 v1 -> full original history U1 -> A1 -> U2 -> A2 and attachments return!
  const restored = switchConversationMessageBranch(conv.id, u1.id, u1m1.id);
  assert.ok(restored);
  assert.deepEqual(restored.map((m) => m.id), [u1m1.id, a1m1.id, u2m1.id, a2m1.id]);
  assert.equal(restored[0].versionIndex, 0);
  assert.equal(restored[0].versionCount, 2);
  assert.deepEqual(restored[0].attachments, [att1]);

  // Edit older/inner message U2 -> U2b (dropping att2)
  setConversationActiveLeaf(conv.id, u1.id, a1m1.id);
  assert.deepEqual(
    listUserMessages(conv.id, u1.id).map((m) => m.id),
    [u1m1.id, a1m1.id]
  );
  const u2m2 = saveMessage({
    id: `u2b_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'user',
    content: 'Second prompt v2',
    attachments: [att1],
    parentId: a1m1.id,
    createdAt: base + 20,
  });
  const a2m2 = saveMessage({
    id: `a2b_${suffix}`,
    conversationId: conv.id,
    userId: u1.id,
    role: 'assistant',
    content: 'Second answer v2',
    parentId: u2m2.id,
    createdAt: base + 21,
  });
  setConversationActiveLeaf(conv.id, u1.id, a2m2.id);

  // Switch U1 -> U1b -> U1 and verify selectedChildId remembers U2b branch
  assert.deepEqual(
    switchConversationMessageBranch(conv.id, u1.id, u1m2.id)?.map((m) => m.id),
    [u1m2.id, a1m2.id]
  );
  const backToU1 = switchConversationMessageBranch(conv.id, u1.id, u1m1.id);
  assert.deepEqual(backToU1?.map((m) => m.id), [u1m1.id, a1m1.id, u2m2.id, a2m2.id]);
  assert.equal(backToU1?.[2].versionIndex, 1);
  assert.equal(backToU1?.[2].versionCount, 2);
  assert.deepEqual(backToU1?.[2].attachments, [att1]);

  // Switch U2b -> U2 restores original U2 -> A2 with both attachments
  const backToU2v1 = switchConversationMessageBranch(conv.id, u1.id, u2m1.id);
  assert.deepEqual(backToU2v1?.map((m) => m.id), [u1m1.id, a1m1.id, u2m1.id, a2m1.id]);
  assert.deepEqual(backToU2v1?.[2].attachments, [att1, att2]);

  deleteUserConversation(conv.id, u1.id);
  db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(u1.id, u2.id);
});
