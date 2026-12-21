import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-mcp-read-chat-test-'));
process.env.ENSEMBLE_DATA_DIR = dataDir;

const { createConversation, createUser, saveMessage } = await import('../dist/server/db.js');
const { executeEnsembleReadChatTool } = await import('../dist/server/ensemble-mcp.js');

test.after(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

test('read_chat truncates long messages, includes tool calls, supports untruncation, and enforces user isolation', () => {
  const userA = createUser({
    username: 'alice',
    email: 'alice@example.com',
    passwordHash: 'hashA',
    role: 'user',
  });
  const userB = createUser({
    username: 'bob',
    email: 'bob@example.com',
    passwordHash: 'hashB',
    role: 'user',
  });

  const conv = createConversation({
    id: 'conv_alice_1',
    userId: userA.id,
    title: 'Long Debugging Session',
    modelEntryId: 'model_test',
    permissionPolicy: 'ask',
  });

  const longText = 'A'.repeat(3000) + 'TAIL_MARKER';
  const longToolOut = 'OUT_HEAD_' + 'B'.repeat(2000) + '_OUT_TAIL';

  saveMessage({
    id: 'msg_1',
    conversationId: conv.id,
    userId: userA.id,
    role: 'user',
    content: 'Please inspect the server logs.',
    createdAt: Date.now() - 2000,
  });

  saveMessage({
    id: 'msg_2',
    conversationId: conv.id,
    userId: userA.id,
    role: 'assistant',
    content: longText,
    toolCalls: [
      {
        toolCallId: 'tc_logs_1',
        name: 'read_logs',
        title: 'Read Server Logs',
        kind: 'execute',
        status: 'completed',
        rawInput: { path: '/workspace/app.log', lines: 500 },
        content: [{ type: 'text', text: longToolOut }],
        locations: [{ path: '/workspace/app.log', line: 12 }],
      },
    ],
    createdAt: Date.now() - 1000,
  });

  // 1. Default list mode truncates long message & tool call and emits untruncation hints.
  const listRes = executeEnsembleReadChatTool({
    userId: userA.id,
    args: { conversationId: conv.id },
  });
  assert.equal(listRes.messages.length, 2);
  const assistantSummary = listRes.messages[1];
  assert.equal(assistantSummary.contentTruncated, true);
  assert.equal(assistantSummary.totalChars, longText.length);
  assert.match(assistantSummary.untruncateHint, /untruncate=true/);
  assert.doesNotMatch(assistantSummary.content, /TAIL_MARKER/);
  assert.equal(assistantSummary.toolCallCount, 1);
  assert.equal(assistantSummary.toolCalls[0].toolCallId, 'tc_logs_1');
  assert.equal(assistantSummary.toolCalls[0].name, 'read_logs');
  assert.equal(assistantSummary.toolCalls[0].outputTruncated, true);
  assert.doesNotMatch(assistantSummary.toolCalls[0].output, /_OUT_TAIL/);

  // 2. Untruncate single message by messageId returns full content.
  const fullMsg = executeEnsembleReadChatTool({
    userId: userA.id,
    args: { conversationId: conv.id, messageId: 'msg_2', untruncate: true },
  });
  assert.equal(fullMsg.message.contentTruncated, false);
  assert.equal(fullMsg.message.content, longText);
  assert.equal(fullMsg.message.toolCalls[0].outputTruncated, false);
  assert.match(fullMsg.message.toolCalls[0].output, /_OUT_TAIL$/);

  // 3. Paging single message via charOffset/charLength reads past truncation.
  const tailSlice = executeEnsembleReadChatTool({
    userId: userA.id,
    args: { conversationId: conv.id, messageId: 'msg_2', charOffset: 2995, charLength: 200 },
  });
  assert.equal(tailSlice.message.contentTruncated, false);
  assert.match(tailSlice.message.content, /TAIL_MARKER$/);

  // 4. Inspect single tool call by toolCallId returns full untruncated input/output.
  const fullTool = executeEnsembleReadChatTool({
    userId: userA.id,
    args: { conversationId: conv.id, toolCallId: 'tc_logs_1', untruncate: true },
  });
  assert.equal(fullTool.toolCall.toolCallId, 'tc_logs_1');
  assert.equal(fullTool.toolCall.outputTruncated, false);
  assert.match(fullTool.toolCall.output, /_OUT_TAIL$/);
  assert.match(fullTool.toolCall.input, /\/workspace\/app\.log/);

  // 5. includeToolCalls: false omits tool calls.
  const noTools = executeEnsembleReadChatTool({
    userId: userA.id,
    args: { conversationId: conv.id, includeToolCalls: false },
  });
  assert.equal(noTools.messages[1].toolCalls, undefined);

  // 6. Strict tenant isolation: Bob cannot read Alice's chat.
  assert.throws(() => {
    executeEnsembleReadChatTool({
      userId: userB.id,
      args: { conversationId: conv.id },
    });
  }, /not found/i);
});
