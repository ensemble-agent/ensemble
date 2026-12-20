import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_REFERENCED_CHATS,
  buildReferencedChatsContext,
  prependReferencedChatsToPrompt,
  sanitizeReferencedChatIds,
} from '../shared/chat-references.ts';

test('sanitizeReferencedChatIds deduplicates, excludes current chat, and caps count', () => {
  const input = ['c1', ' c2 ', 'c1', 'self', '', null, 42, 'c3', 'c4', 'c5', 'c6'];
  const out = sanitizeReferencedChatIds(input, 'self');
  assert.deepEqual(out, ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(out.length, MAX_REFERENCED_CHATS);
  assert.deepEqual(sanitizeReferencedChatIds(null), []);
});

test('buildReferencedChatsContext formats XML blocks with safe escaping and truncation hints', () => {
  const block = buildReferencedChatsContext(
    [
      {
        id: 'conv_abc',
        title: 'API "Auth" <Design>',
        modelDisplayName: 'Ensemble Pro',
        totalMessages: 25,
        truncated: true,
        messages: [
          { role: 'user', content: 'How should tokens rotate?' },
          {
            role: 'assistant',
            content: 'Use short-lived access tokens with refresh rotation.',
            attachmentNames: ['auth-spec.md'],
          },
        ],
      },
    ],
    { maxCharsPerChat: 1000, maxMessagesPerChat: 20 }
  );

  assert.match(block, /^<referenced_chats>/);
  assert.match(block, /<\/referenced_chats>$/);
  assert.match(block, /id="conv_abc"/);
  assert.match(block, /title="API &quot;Auth&quot; &lt;Design&gt;"/);
  assert.match(block, /model="Ensemble Pro"/);
  assert.match(block, /call read_chat with conversationId="conv_abc"/);
  assert.match(block, /\[USER\]: How should tokens rotate\?/);
  assert.match(block, /\[ASSISTANT\] \(attachments: auth-spec\.md\): Use short-lived access tokens/);
});

test('prependReferencedChatsToPrompt returns original content when no references exist', () => {
  assert.equal(prependReferencedChatsToPrompt('Hello', []), 'Hello');
  const combined = prependReferencedChatsToPrompt('Summarize that chat', [
    {
      id: 'c1',
      title: 'Notes',
      totalMessages: 1,
      truncated: false,
      messages: [{ role: 'user', content: 'Bullet 1' }],
    },
  ]);
  assert.match(combined, /^<referenced_chats>[\s\S]*<\/referenced_chats>\n\nSummarize that chat$/);
});
