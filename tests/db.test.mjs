import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createConversation,
  db,
  defaultProjectRoot,
  deleteConversation,
  deleteHarness,
  deleteMessagesFrom,
  getConversation,
  getHarness,
  listHarnesses,
  listMessages,
  saveMessage,
  updateConversation,
  upsertHarness,
} from '../dist/server/db.js';

after(() => {
  db.close();
});

test('SQLite DB seeds built-in harnesses and supports custom harness CRUD', () => {
  const harnesses = listHarnesses();
  assert.ok(harnesses.some((h) => h.id === 'ensemble-sandbox'));
  assert.ok(harnesses.some((h) => h.id === 'claude-code-acp'));
  assert.ok(harnesses.some((h) => h.id === 'antigravity-acp'));

  const customId = `custom_test_${Date.now()}`;
  const created = upsertHarness({
    id: customId,
    name: 'Test Custom ACP',
    kind: 'acp',
    description: 'Unit test harness',
    command: 'echo',
    args: ['hello'],
    containerMode: 'docker',
    containerImage: 'ensemble-acp-session:latest',
  });

  assert.equal(created.id, customId);
  assert.equal(getHarness(customId)?.name, 'Test Custom ACP');
  assert.equal(deleteHarness(customId), true);
  assert.equal(getHarness(customId), null);
});

test('Conversation & message lifecycle including truncation works', () => {
  const convId = `conv_db_test_${Date.now()}`;
  const conv = createConversation({
    id: convId,
    title: 'Initial Title',
    harnessId: 'ensemble-sandbox',
    cwd: defaultProjectRoot,
    permissionPolicy: 'ask',
  });
  assert.equal(conv.title, 'Initial Title');

  const updated = updateConversation(convId, { title: 'Updated Title', pinned: true });
  assert.equal(updated?.title, 'Updated Title');
  assert.equal(updated?.pinned, true);

  const t1 = Date.now();
  saveMessage({
    id: `m1_${t1}`,
    conversationId: convId,
    role: 'user',
    content: 'First message',
    createdAt: t1,
  });
  saveMessage({
    id: `m2_${t1}`,
    conversationId: convId,
    role: 'assistant',
    content: 'Second message',
    createdAt: t1 + 10,
  });

  assert.equal(listMessages(convId).length, 2);
  deleteMessagesFrom(convId, t1 + 10);
  const afterTruncate = listMessages(convId);
  assert.equal(afterTruncate.length, 1);
  assert.equal(afterTruncate[0].content, 'First message');

  assert.equal(deleteConversation(convId), true);
  assert.equal(getConversation(convId), null);
});
