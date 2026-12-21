import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_REFERENCED_CHATS,
  buildReferencedChatsContext,
  prependReferencedChatsToPrompt,
  sanitizeReferencedChatIds,
  stripReferencedChatsBlock,
} from '../shared/chat-references.ts';

test('sanitizeReferencedChatIds deduplicates, excludes current chat, and caps count', () => {
  const input = ['c1', ' c2 ', 'c1', 'self', '', null, 42, 'c3', 'c4', 'c5', 'c6'];
  const out = sanitizeReferencedChatIds(input, 'self');
  assert.deepEqual(out, ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(out.length, MAX_REFERENCED_CHATS);
  assert.deepEqual(sanitizeReferencedChatIds(null), []);
});

test('buildReferencedChatsContext emits lightweight chat links without embedding message bodies', () => {
  const block = buildReferencedChatsContext([
    {
      id: 'conv_abc',
      title: 'API "Auth" <Design>',
      modelDisplayName: 'Ensemble Pro',
      totalMessages: 25,
      messages: [
        { role: 'user', content: 'SECRET_SHOULD_NOT_BE_INLINE' },
        {
          role: 'assistant',
          content: 'ALSO_SHOULD_NOT_BE_INLINE',
          attachmentNames: ['auth-spec.md'],
        },
      ],
    },
  ]);

  assert.match(block, /^<referenced_chats>/);
  assert.match(block, /<\/referenced_chats>$/);
  assert.match(block, /<chat id="conv_abc" title="API &quot;Auth&quot; &lt;Design&gt;" totalMessages="25" model="Ensemble Pro" \/>/);
  assert.match(block, /read_chat/);
  assert.match(block, /untruncate=true/);
  assert.doesNotMatch(block, /SECRET_SHOULD_NOT_BE_INLINE/);
  assert.doesNotMatch(block, /ALSO_SHOULD_NOT_BE_INLINE/);
});

test('prependReferencedChatsToPrompt and stripReferencedChatsBlock round-trip cleanly', () => {
  assert.equal(prependReferencedChatsToPrompt('Hello', []), 'Hello');
  const combined = prependReferencedChatsToPrompt('Summarize that chat', [
    {
      id: 'c1',
      title: 'Notes',
      totalMessages: 3,
    },
  ]);
  assert.match(combined, /^<referenced_chats>[\s\S]*<\/referenced_chats>\n\nSummarize that chat$/);
  assert.equal(stripReferencedChatsBlock(combined), 'Summarize that chat');
});
