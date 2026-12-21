import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-batch-fixes-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const {
  clearRuntimeContextUsage,
  computeConversationContextUsage,
  recordRuntimeContextUsage,
} = await import('../dist/server/context-manager.js');
const {
  createConversation,
  createUser,
  listInactiveConversations,
  saveMessage,
  touchConversationAccessed,
  updateConversation,
} = await import('../dist/server/db.js');

test.after(() => {
  rmSync(tempDataDir, { recursive: true, force: true });
});

function makeTestUser(suffix) {
  return createUser({
    username: `test_batch_${suffix}_${Date.now()}`,
    email: `test_batch_${suffix}_${Date.now()}@example.test`,
    passwordHash: 'hashed-unused',
    role: 'user',
  });
}

test('context usage trusts authoritative harness count for matching model and ignores stale count after model switch', () => {
  const user = makeTestUser('ctx');
  const conv = createConversation({
    id: `conv_ctx_${Date.now()}`,
    userId: user.id,
    title: 'Context Test',
    modelEntryId: 'model-ensemble-sandbox-pro',
  });
  saveMessage({
    id: `msg_u_${Date.now()}`,
    conversationId: conv.id,
    userId: user.id,
    role: 'user',
    content: 'a'.repeat(4000),
    createdAt: Date.now(),
  });

  // Authoritative smaller harness reading should not jump back up to naive char/4 estimate.
  recordRuntimeContextUsage(conv.id, {
    usedTokens: 420,
    modelEntryId: 'model-ensemble-sandbox-pro',
    source: 'usage_update',
  });
  // A partial prompt_result right after a fresh usage_update must not downgrade it.
  recordRuntimeContextUsage(conv.id, {
    usedTokens: 120,
    modelEntryId: 'model-ensemble-sandbox-pro',
    source: 'prompt_result',
  });
  const matched = computeConversationContextUsage({
    conversationId: conv.id,
    userId: user.id,
    userRole: 'user',
    modelEntryId: 'model-ensemble-sandbox-pro',
  });
  assert.equal(matched.usedTokens, 420);
  assert.equal(matched.source, 'harness');

  // Switching to a different model must ignore the previous model's runtime reading.
  const switched = computeConversationContextUsage({
    conversationId: conv.id,
    userId: user.id,
    userRole: 'user',
    modelEntryId: 'model-ensemble-sandbox-fast',
  });
  assert.equal(switched.source, 'estimated');
  assert.ok(switched.usedTokens > 420);

  clearRuntimeContextUsage(conv.id);
});

test('listInactiveConversations respects last_accessed_at and skips pinned/active chats', () => {
  const user = makeTestUser('inact');
  const now = Date.now();
  const oldTime = now - 10 * 86_400_000;
  const cutoff = now - 5 * 86_400_000;

  const stale = createConversation({
    id: `conv_stale_${now}`,
    userId: user.id,
    title: 'Stale',
  });
  touchConversationAccessed(stale.id, user.id, oldTime);

  const pinned = createConversation({
    id: `conv_pinned_${now}`,
    userId: user.id,
    title: 'Pinned Old',
  });
  updateConversation(pinned.id, user.id, { pinned: true });
  touchConversationAccessed(pinned.id, user.id, oldTime);

  const fresh = createConversation({
    id: `conv_fresh_${now}`,
    userId: user.id,
    title: 'Fresh',
  });
  touchConversationAccessed(fresh.id, user.id, now);

  const inactiveAll = listInactiveConversations(cutoff).map((c) => c.id);
  assert.ok(inactiveAll.includes(stale.id));
  assert.ok(inactiveAll.includes(pinned.id));
  assert.ok(!inactiveAll.includes(fresh.id));

  const inactiveUnpinned = listInactiveConversations(cutoff, { skipPinned: true }).map((c) => c.id);
  assert.ok(inactiveUnpinned.includes(stale.id));
  assert.ok(!inactiveUnpinned.includes(pinned.id));
});
