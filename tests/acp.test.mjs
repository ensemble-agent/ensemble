import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-acp-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const { AcpManager } = await import('../dist/server/acp-manager.js');
const {
  createConversation,
  createUser,
  db,
  deleteUserConversation,
  getModelEntry,
  getProvider,
} = await import('../dist/server/db.js');
const { hashPassword } = await import('../dist/server/auth.js');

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
