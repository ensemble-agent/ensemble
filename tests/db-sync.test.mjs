import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-sync-test-'));
process.env.ENSEMBLE_DATA_DIR = tmpDir;
process.env.ENSEMBLE_DISABLE_DOCKER = '1';

const {
  createConversation,
  createTurnMessages,
  createUser,
  getActiveLeafIdForNewTurn,
  listUserMessages,
} = await import('../dist/server/db.js');

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('createTurnMessages chains concurrent turns atomically with monotonic timestamps', () => {
  const user = createUser({
    username: 'sync_tester',
    email: 'sync_tester@example.com',
    passwordHash: 'hash',
    role: 'user',
  });
  const conv = createConversation({
    id: 'conv_sync_1',
    userId: user.id,
    title: 'Sync test',
    modelEntryId: 'model_1',
    permissionPolicy: 'ask',
  });

  // Device A writes turn 1 at timestamp 1000.
  const t1 = createTurnMessages(conv.id, user.id, {
    id: 'u1',
    conversationId: conv.id,
    userId: user.id,
    role: 'user',
    content: 'First from Device A',
    createdAt: 1000,
  }, {
    id: 'a1',
    conversationId: conv.id,
    userId: user.id,
    role: 'assistant',
    content: 'Reply 1',
    createdAt: 1001,
  });

  // Device B writes turn 2 with a STALE clock timestamp (900) and NO explicit parentId.
  // Because createTurnMessages re-reads active_leaf_id inside BEGIN IMMEDIATE and enforces
  // monotonic created_at, turn 2 must cleanly append after a1 instead of colliding with u1/a1.
  const t2 = createTurnMessages(conv.id, user.id, {
    id: 'u2',
    conversationId: conv.id,
    userId: user.id,
    role: 'user',
    content: 'Second from stale Device B',
    createdAt: 900,
  }, {
    id: 'a2',
    conversationId: conv.id,
    userId: user.id,
    role: 'assistant',
    content: 'Reply 2',
    createdAt: 901,
  });

  assert.equal(t1.userMsg.parentId, null);
  assert.equal(t1.assistantMsg.parentId, 'u1');
  assert.equal(t2.userMsg.parentId, 'a1');
  assert.equal(t2.assistantMsg.parentId, 'u2');
  assert.ok(t2.userMsg.createdAt > t1.assistantMsg.createdAt);
  assert.ok(t2.assistantMsg.createdAt > t2.userMsg.createdAt);
  assert.equal(getActiveLeafIdForNewTurn(conv.id, user.id), 'a2');

  const pathMsgs = listUserMessages(conv.id, user.id);
  assert.deepEqual(pathMsgs.map((m) => m.id), ['u1', 'a1', 'u2', 'a2']);
});
