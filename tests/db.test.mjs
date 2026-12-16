import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-db-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const {
  createConversation,
  createPortForward,
  createUser,
  db,
  deletePortForward,
  deleteProvider,
  deleteProviderAccount,
  deleteUserConversation,
  deleteUserMessagesFrom,
  getSiteSettings,
  getUserConversation,
  listUserConversations,
  listUserMessages,
  saveMessage,
  updateConversation,
  upsertModelEntry,
  upsertProvider,
  upsertProviderAccount,
} = await import('../dist/server/db.js');
const { hashPassword, verifyPassword } = await import('../dist/server/auth.js');
const { formatModelDisplayName, inferModelIcon } = await import('../dist/server/model-utils.js');
const { handleRateLimitAndRotate, refreshExpiredRateLimits, selectActiveAccount } = await import('../dist/server/account-rotator.js');

after(() => {
  db.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('Model formatting and icon inference transform raw IDs cleanly', () => {
  assert.equal(formatModelDisplayName('gemini-4-hydrogen'), 'Gemini 4 Hydrogen');
  assert.equal(formatModelDisplayName('claude-sonnet-4-5'), 'Claude Sonnet 4.5');
  assert.equal(formatModelDisplayName('gpt-4o-mini'), 'GPT-4o Mini');
  assert.equal(inferModelIcon('gemini-4-hydrogen'), 'gemini');
  assert.equal(inferModelIcon('claude-sonnet-4-5'), 'claude');
  assert.equal(inferModelIcon('gpt-4o-mini'), 'openai');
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

  deleteProviderAccount(acc1.id);
  deleteProviderAccount(acc2.id);
  deleteProvider(pid);
});
