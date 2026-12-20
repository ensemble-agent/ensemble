import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractClipboardFiles } from '../src/lib/clipboard.ts';
import {
  cycleConversationId,
  isEditableElement,
  matchGlobalShortcut,
} from '../src/lib/shortcuts.ts';

function makeFile(name, content = 'hello', type = 'image/png', lastModified = 1000) {
  return new File([content], name, { type, lastModified });
}

test('extractClipboardFiles reads clipboard items, deduplicates files, and renames generic images', () => {
  const genericPng = makeFile('image.png', 'pngbytes', 'image/png', 123456);
  const namedDoc = makeFile('notes.pdf', 'pdfbytes', 'application/pdf', 123457);
  const now = Date.UTC(2026, 11, 20, 14, 35, 11);

  const data = {
    items: [
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => genericPng },
      { kind: 'file', getAsFile: () => namedDoc },
    ],
    // Same File instances duplicated in clipboardData.files should be deduplicated
    files: [genericPng, namedDoc],
  };

  const result = extractClipboardFiles(data, now);
  assert.equal(result.length, 2);
  assert.match(result[0].name, /^pasted-image-\d{8}-\d{6}\.png$/);
  assert.equal(result[0].type, 'image/png');
  assert.equal(result[1].name, 'notes.pdf');
  assert.equal(result[1].type, 'application/pdf');
});

test('extractClipboardFiles falls back to clipboardData.files when items is empty', () => {
  const doc = makeFile('report.txt', 'abc', 'text/plain', 5000);
  const result = extractClipboardFiles({ items: [], files: [doc] }, 5000);
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'report.txt');
});

test('extractClipboardFiles assigns unique names for multiple generic pasted images', () => {
  const a = makeFile('image.png', 'a', 'image/png', 100);
  const b = makeFile('image.png', 'bb', 'image/png', 200);
  const now = Date.UTC(2026, 11, 20, 14, 35, 11);
  const result = extractClipboardFiles({ items: [], files: [a, b] }, now);
  assert.equal(result.length, 2);
  assert.notEqual(result[0].name, result[1].name);
  assert.match(result[0].name, /^pasted-image-\d{8}-\d{6}\.png$/);
  assert.match(result[1].name, /^pasted-image-\d{8}-\d{6}-2\.png$/);
});

test('extractClipboardFiles ignores text-only clipboards safely', () => {
  const result = extractClipboardFiles(
    { items: [{ kind: 'string', getAsFile: () => null }], files: [] },
    1000
  );
  assert.deepEqual(result, []);
  assert.deepEqual(extractClipboardFiles(null), []);
});

test('matchGlobalShortcut maps navigation shortcuts and respects modals/editables', () => {
  const base = {
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
  };

  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, shiftKey: true, key: 'O' }, { inEditable: true, hasModalOpen: false }),
    'new_chat'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, metaKey: true, key: 'k' }, { inEditable: true, hasModalOpen: false }),
    'focus_search'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, key: 'b' }, { inEditable: false, hasModalOpen: false }),
    'toggle_sidebar'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, altKey: true, key: 'ArrowUp' }, { inEditable: true, hasModalOpen: false }),
    'prev_chat'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, altKey: true, key: 'ArrowDown' }, { inEditable: true, hasModalOpen: false }),
    'next_chat'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, shiftKey: true, key: '[' }, { inEditable: false, hasModalOpen: false }),
    'prev_chat'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, shiftKey: true, key: 'E' }, { inEditable: true, hasModalOpen: false }),
    'edit_last_prompt'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, metaKey: true, key: ',' }, { inEditable: true, hasModalOpen: false }),
    'open_settings'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, key: '/' }, { inEditable: true, hasModalOpen: false }),
    'open_shortcuts'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, key: '?' }, { inEditable: false, hasModalOpen: false }),
    'open_shortcuts'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, key: '?' }, { inEditable: true, hasModalOpen: false }),
    null
  );
  assert.equal(
    matchGlobalShortcut({ ...base, shiftKey: true, key: 'Escape' }, { inEditable: true, hasModalOpen: false }),
    'focus_composer'
  );
  // Single '/' only triggers outside editable inputs
  assert.equal(
    matchGlobalShortcut({ ...base, key: '/' }, { inEditable: false, hasModalOpen: false }),
    'focus_composer'
  );
  assert.equal(
    matchGlobalShortcut({ ...base, key: '/' }, { inEditable: true, hasModalOpen: false }),
    null
  );
  // Any modal open suppresses global shortcuts
  assert.equal(
    matchGlobalShortcut({ ...base, ctrlKey: true, key: 'k' }, { inEditable: false, hasModalOpen: true }),
    null
  );
});

test('isEditableElement detects inputs, textareas, contentEditable, and xterm', () => {
  assert.equal(isEditableElement({ tagName: 'INPUT' }), true);
  assert.equal(isEditableElement({ tagName: 'textarea' }), true);
  assert.equal(isEditableElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(
    isEditableElement({
      tagName: 'DIV',
      closest: (sel) => (sel.includes('.xterm') ? {} : null),
    }),
    true
  );
  assert.equal(
    isEditableElement({ tagName: 'BUTTON', closest: () => null }),
    false
  );
  assert.equal(isEditableElement(null), false);
});

test('cycleConversationId follows pinned-first recency order and wraps cleanly', () => {
  const convs = [
    { id: 'old', pinned: false, updatedAt: 10 },
    { id: 'newest', pinned: false, updatedAt: 30 },
    { id: 'pin1', pinned: true, updatedAt: 5 },
    { id: 'mid', pinned: false, updatedAt: 20 },
  ];
  // Expected order: pin1, newest, mid, old
  assert.equal(cycleConversationId(convs, 'pin1', 1), 'newest');
  assert.equal(cycleConversationId(convs, 'pin1', -1), 'old');
  assert.equal(cycleConversationId(convs, 'old', 1), 'pin1');
  assert.equal(cycleConversationId(convs, '', 1), 'pin1');
  assert.equal(cycleConversationId(convs, '', -1), 'old');
  assert.equal(cycleConversationId([], '', 1), null);
});
