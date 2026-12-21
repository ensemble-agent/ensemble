import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMarkdownAutoFenceOnChange,
  applyMarkdownEnterContinuation,
  isCursorInsideCodeFence,
} from '../src/lib/markdownComposer.ts';

test('auto-expands triple backticks into a balanced code block with cursor inside', () => {
  const res = applyMarkdownAutoFenceOnChange('``', '```', 3);
  assert.deepEqual(res, {
    value: '```\n\n```',
    cursor: 4,
  });

  // Does not trigger on multi-char paste.
  assert.equal(applyMarkdownAutoFenceOnChange('', '```', 3), null);

  // Does not trigger when closing an already-open code block.
  const closing = applyMarkdownAutoFenceOnChange('```js\nconst x = 1;\n``', '```js\nconst x = 1;\n```', 22);
  assert.equal(closing, null);

  // Does not duplicate when a closing fence already exists right below.
  const alreadyClosed = applyMarkdownAutoFenceOnChange('``\n```', '```\n```', 3);
  assert.equal(alreadyClosed, null);

  // Preserves indentation.
  const indented = applyMarkdownAutoFenceOnChange('  ``', '  ```', 5);
  assert.deepEqual(indented, {
    value: '  ```\n  \n  ```',
    cursor: 8,
  });
});

test('continues ordered lists, bullets, tasks, and blockquotes and exits on empty item', () => {
  // Ordered list
  const ordered = applyMarkdownEnterContinuation('1. First item', 13, 13);
  assert.deepEqual(ordered, {
    value: '1. First item\n2. ',
    cursor: 17,
  });

  // Exit empty ordered item
  const orderedExit = applyMarkdownEnterContinuation('1. First\n2. ', 12, 12);
  assert.deepEqual(orderedExit, {
    value: '1. First\n',
    cursor: 9,
  });

  // Bullet list with indent
  const bullet = applyMarkdownEnterContinuation('  - Item A', 10, 10);
  assert.deepEqual(bullet, {
    value: '  - Item A\n  - ',
    cursor: 15,
  });

  // Exit empty bullet item
  const bulletExit = applyMarkdownEnterContinuation('- ', 2, 2);
  assert.deepEqual(bulletExit, {
    value: '',
    cursor: 0,
  });

  // Task checklist always inserts unchecked item
  const task = applyMarkdownEnterContinuation('- [x] Done', 10, 10);
  assert.deepEqual(task, {
    value: '- [x] Done\n- [ ] ',
    cursor: 17,
  });

  // Blockquote
  const quote = applyMarkdownEnterContinuation('> quoted line', 13, 13);
  assert.deepEqual(quote, {
    value: '> quoted line\n> ',
    cursor: 16,
  });

  // Exit empty blockquote
  const quoteExit = applyMarkdownEnterContinuation('> ', 2, 2);
  assert.deepEqual(quoteExit, {
    value: '',
    cursor: 0,
  });
});

test('handles code fence with language and suppresses list formatting inside code blocks', () => {
  const withLang = applyMarkdownEnterContinuation('```ts', 5, 5);
  assert.deepEqual(withLang, {
    value: '```ts\n\n```',
    cursor: 6,
  });

  const insideValue = '```ts\n1. keep literal\n```';
  assert.equal(isCursorInsideCodeFence(insideValue, 21), true);
  assert.equal(isCursorInsideCodeFence(insideValue, insideValue.length), false);

  const insideEnter = applyMarkdownEnterContinuation(insideValue, 21, 21);
  assert.deepEqual(insideEnter, {
    value: '```ts\n1. keep literal\n\n```',
    cursor: 22,
  });

  // Language line when closing fence already exists below just adds newline.
  const existingClose = applyMarkdownEnterContinuation('```py\n\n```', 5, 5);
  assert.deepEqual(existingClose, {
    value: '```py\n\n\n```',
    cursor: 6,
  });
});
