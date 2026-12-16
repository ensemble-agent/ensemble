import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpManager } from '../dist/server/acp-manager.js';
import { createConversation, db, defaultProjectRoot, deleteConversation, getHarness } from '../dist/server/db.js';

after(() => {
  db.close();
});

test('AcpManager probes and runs a real ACP turn with plan, fs read, and permission resolution', async () => {
  const harness = getHarness('ensemble-sandbox');
  assert.ok(harness, 'ensemble-sandbox harness should be seeded');

  const events = [];
  const manager = new AcpManager((_convId, msg) => {
    events.push(msg);
    if (msg.type === 'permission_request') {
      manager.resolvePermission(msg.conversationId, msg.permission.requestId, 'allow_once', false);
    }
  });

  const probe = await manager.probeHarness(harness, defaultProjectRoot);
  assert.equal(probe.ok, true, `Probe failed: ${probe.error}`);
  assert.equal(probe.agentInfo?.name, 'ensemble-sandbox-acp');

  const convId = `conv_test_${Date.now()}`;
  createConversation({
    id: convId,
    title: 'ACP Test',
    harnessId: harness.id,
    cwd: defaultProjectRoot,
    permissionPolicy: 'ask',
  });

  const assistantMsg = {
    id: `msg_test_${Date.now()}`,
    conversationId: convId,
    role: 'assistant',
    content: '',
    thought: '',
    toolCalls: [],
    plan: [],
    permissions: [],
    trace: [],
    harnessId: harness.id,
    isStreaming: true,
    createdAt: Date.now(),
  };

  try {
    await manager.runPrompt({
      conversationId: convId,
      harness,
      cwd: defaultProjectRoot,
      permissionPolicy: 'ask',
      promptText: '/plan /inspect /permission Verify full ACP lifecycle',
      assistantMessage: assistantMsg,
    });

    assert.equal(assistantMsg.stopReason, 'end_turn');
    assert.ok(assistantMsg.thought && assistantMsg.thought.length > 0, 'Expected thought chunks');
    assert.ok(assistantMsg.plan && assistantMsg.plan.length === 3, 'Expected 3 plan entries');
    assert.ok(
      assistantMsg.toolCalls?.some((t) => t.name === 'fs/read_text_file' && t.status === 'completed'),
      'Expected completed fs/read_text_file tool call'
    );
    assert.ok(
      assistantMsg.permissions?.some((p) => p.status === 'resolved' && p.selectedOptionId === 'allow_once'),
      'Expected resolved permission request'
    );
    assert.ok(assistantMsg.content.includes('Ensemble ACP Sandbox'), 'Expected streamed markdown response');
    assert.ok(events.some((e) => e.type === 'turn_complete'), 'Expected turn_complete event');
  } finally {
    await manager.closeAll();
    deleteConversation(convId);
  }
});
