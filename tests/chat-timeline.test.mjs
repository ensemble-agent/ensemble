import { test } from 'node:test';
import assert from 'node:assert/strict';

const { buildChatTimeline } = await import('../dist/shared/chat-timeline.js');

test('buildChatTimeline groups reasoning and tool calls into Work sections split by text', () => {
  const message = {
    isStreaming: false,
    blocks: [
      { id: 't1', type: 'thought', text: 'Inspecting files' },
      { id: 'tc1', type: 'tool_call', toolCallId: 'call_1' },
      { id: 'tc2', type: 'tool_call', toolCallId: 'call_2' },
      { id: 'x1', type: 'text', text: 'First update' },
      { id: 'tc3', type: 'tool_call', toolCallId: 'call_3' },
      { id: 't2', type: 'thought', text: 'Checking the result' },
      { id: 'x2', type: 'text', text: 'Final answer' },
    ],
  };

  const timeline = buildChatTimeline(message);
  assert.deepEqual(
    timeline.map((s) => s.type),
    ['work', 'text', 'work', 'text']
  );
  assert.equal(timeline[0].items.length, 3);
  assert.equal(timeline[0].items[0].type, 'thought');
  assert.equal(timeline[0].items[1].type, 'tool_call');
  assert.equal(timeline[1].text, 'First update');
  assert.equal(timeline[2].items.length, 2);
  assert.equal(timeline[2].items[0].toolCallId, 'call_3');
  assert.equal(timeline[2].items[1].type, 'thought');
  assert.equal(timeline[3].text, 'Final answer');
});

test('buildChatTimeline skips empty thoughts and splits work around artifacts', () => {
  const message = {
    isStreaming: false,
    blocks: [
      { id: 't1', type: 'thought', text: '   ' },
      { id: 'tc1', type: 'tool_call', toolCallId: 'call_1' },
      { id: 'a1', type: 'artifact', artifactId: 'artifact_1' },
      { id: 'tc2', type: 'tool_call', toolCallId: 'call_2' },
    ],
  };

  const timeline = buildChatTimeline(message);
  assert.deepEqual(
    timeline.map((s) => s.type),
    ['work', 'artifact', 'work']
  );
  assert.equal(timeline[0].items.length, 1);
  assert.equal(timeline[1].artifactId, 'artifact_1');
  assert.equal(timeline[2].items.length, 1);
});

test('buildChatTimeline supports legacy messages without blocks and marks streaming work live', () => {
  const legacy = buildChatTimeline({
    isStreaming: false,
    thought: 'Planning the edit',
    content: 'Done.',
    toolCalls: [
      { toolCallId: 'call_a' },
      { toolCallId: 'call_b' },
    ],
  });
  assert.deepEqual(
    legacy.map((s) => s.type),
    ['work', 'text']
  );
  assert.equal(legacy[0].items.length, 3);
  assert.equal(legacy[0].items[0].type, 'thought');
  assert.equal(legacy[0].items[1].toolCallId, 'call_a');
  assert.equal(legacy[1].text, 'Done.');

  const streaming = buildChatTimeline({
    isStreaming: true,
    blocks: [
      { id: 'tc1', type: 'tool_call', toolCallId: 'call_1' },
      { id: 't1', type: 'thought', text: 'Working on it' },
    ],
  });
  assert.equal(streaming.length, 1);
  assert.equal(streaming[0].type, 'work');
  assert.equal(streaming[0].isLive, true);
  assert.equal(streaming[0].items[1].isStreaming, true);
});
