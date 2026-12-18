import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearDraftsAfterSend,
  createEmptyDraftsMap,
  createSendLock,
  draftsStorageKey,
  readStoredDrafts,
  shouldAttachCreatedConversation,
  shouldSuppressDraftWriteDuringSend,
  updateStoredDraft,
  writeStoredDrafts,
} from '../src/lib/drafts.ts';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('writeStoredDrafts removes the localStorage key when all drafts are cleared', () => {
  const storage = createMemoryStorage();
  const uid = 'user-1';
  const withDraft = updateStoredDraft(createEmptyDraftsMap(), '', 'First prompt', 'proj-1', 100);
  writeStoredDrafts(uid, withDraft, storage);

  assert.ok(storage.getItem(draftsStorageKey(uid)));
  const loaded = readStoredDrafts(uid, storage);
  assert.equal(loaded.newChat?.text, 'First prompt');
  assert.equal(loaded.newChat?.projectId, 'proj-1');

  const cleared = clearDraftsAfterSend(loaded, 'conv-1', true);
  writeStoredDrafts(uid, cleared, storage);
  assert.equal(storage.getItem(draftsStorageKey(uid)), null);
  assert.deepEqual(readStoredDrafts(uid, storage), createEmptyDraftsMap());
});

test('readStoredDrafts drops whitespace-only drafts and recovers from invalid JSON', () => {
  const storage = createMemoryStorage();
  const uid = 'user-2';
  storage.setItem(draftsStorageKey(uid), '{not valid json');
  assert.deepEqual(readStoredDrafts(uid, storage), createEmptyDraftsMap());

  storage.setItem(
    draftsStorageKey(uid),
    JSON.stringify({
      byConversation: {
        c1: { text: '   ', updatedAt: 1 },
        c2: { text: 'keep me', updatedAt: 2 },
      },
      newChat: { text: '\n\t', projectId: 'p1', updatedAt: 3 },
    })
  );
  const loaded = readStoredDrafts(uid, storage);
  assert.deepEqual(Object.keys(loaded.byConversation), ['c2']);
  assert.equal(loaded.byConversation.c2.text, 'keep me');
  assert.equal(loaded.newChat, null);
});

test('clearDraftsAfterSend clears both newChat and target conversation draft without touching others', () => {
  let state = createEmptyDraftsMap();
  state = updateStoredDraft(state, '', 'hello new chat', 'proj-a', 10);
  state = updateStoredDraft(state, 'conv-new', 'hello new chat', null, 11);
  state = updateStoredDraft(state, 'conv-other', 'unrelated draft', null, 12);

  const cleared = clearDraftsAfterSend(state, 'conv-new', true, 'hello new chat');
  assert.equal(cleared.newChat, null);
  assert.equal(cleared.byConversation['conv-new'], undefined);
  assert.equal(cleared.byConversation['conv-other']?.text, 'unrelated draft');
});

test('clearDraftsAfterSend preserves a newer different follow-up draft while clearing newChat', () => {
  let state = createEmptyDraftsMap();
  state = updateStoredDraft(state, '', 'first prompt', null, 10);
  state = updateStoredDraft(state, 'conv-new', 'second follow-up typed later', null, 20);

  const cleared = clearDraftsAfterSend(state, 'conv-new', true, 'first prompt');
  assert.equal(cleared.newChat, null);
  assert.equal(cleared.byConversation['conv-new']?.text, 'second follow-up typed later');
});

test('shouldSuppressDraftWriteDuringSend blocks stale new-chat and echoed target writes', () => {
  const beforeId = { fromNewChat: true, targetConvId: '', sentText: 'Hello world' };
  assert.equal(shouldSuppressDraftWriteDuringSend(beforeId, '', 'Hello world'), true);
  assert.equal(shouldSuppressDraftWriteDuringSend(beforeId, '', 'Anything else'), true);
  assert.equal(shouldSuppressDraftWriteDuringSend(beforeId, '', ''), false);

  const afterId = { fromNewChat: true, targetConvId: 'conv-42', sentText: 'Hello world' };
  assert.equal(shouldSuppressDraftWriteDuringSend(afterId, '', 'Hello world'), true);
  assert.equal(shouldSuppressDraftWriteDuringSend(afterId, 'conv-42', '  Hello world  '), true);
  assert.equal(shouldSuppressDraftWriteDuringSend(afterId, 'conv-42', 'Next question'), false);
  assert.equal(shouldSuppressDraftWriteDuringSend(afterId, 'conv-other', 'Hello world'), false);
});

test('first send in a new chat submits once and leaves no stale draft across transition races', async () => {
  const storage = createMemoryStorage();
  const uid = 'user-race';
  const lock = createSendLock();
  const createdCalls = [];
  const wsSent = [];
  let inFlight = null;
  let activeId = '';
  let composerText = 'Draft first prompt';
  let drafts = updateStoredDraft(createEmptyDraftsMap(), '', composerText, 'proj-1', 1);
  writeStoredDrafts(uid, drafts, storage);

  const persist = (convId, text, projectId = null) => {
    if (text.trim().length > 0 && shouldSuppressDraftWriteDuringSend(inFlight, convId, text)) {
      return;
    }
    drafts = updateStoredDraft(drafts, convId, text, projectId);
    writeStoredDrafts(uid, drafts, storage);
  };

  let resolveCreate;
  const createConversation = () =>
    new Promise((resolve) => {
      createdCalls.push(true);
      resolveCreate = resolve;
    });

  const sendFromComposer = async () => {
    const text = composerText;
    if (!text.trim()) return;
    if (!lock.tryAcquire()) return;
    const fromNewChat = !activeId;
    inFlight = { fromNewChat, targetConvId: activeId, sentText: text };
    try {
      composerText = '';
      drafts = clearDraftsAfterSend(drafts, activeId, fromNewChat);
      writeStoredDrafts(uid, drafts, storage);
      if (!activeId) {
        const created = await createConversation();
        activeId = created.id;
        inFlight.targetConvId = created.id;
        // Simulate a stale write echoing the sent prompt mid-transition.
        persist('', text, 'proj-1');
        persist(created.id, text, null);
        drafts = clearDraftsAfterSend(drafts, created.id, true, text);
        writeStoredDrafts(uid, drafts, storage);
      }
      drafts = clearDraftsAfterSend(drafts, activeId, fromNewChat, text);
      writeStoredDrafts(uid, drafts, storage);
      wsSent.push({ conversationId: activeId, content: text });
    } finally {
      inFlight = null;
      lock.release();
    }
  };

  // Fire Enter + Send button click together (and a stale closure call right after).
  const first = sendFromComposer();
  const second = sendFromComposer();
  // Simulate a stale callback persisting the old new-chat draft while creating.
  persist('', 'Draft first prompt', 'proj-1');

  assert.equal(createdCalls.length, 1);
  assert.equal(readStoredDrafts(uid, storage).newChat, null);

  resolveCreate({ id: 'conv-created-1' });
  await Promise.all([first, second]);

  assert.equal(createdCalls.length, 1);
  assert.equal(wsSent.length, 1);
  assert.deepEqual(wsSent[0], { conversationId: 'conv-created-1', content: 'Draft first prompt' });
  assert.equal(composerText, '');
  assert.equal(storage.getItem(draftsStorageKey(uid)), null);
  assert.deepEqual(readStoredDrafts(uid, storage), createEmptyDraftsMap());
});

test('editing or regenerating a message leaves the unsent composer draft intact (#56)', () => {
  const storage = createMemoryStorage();
  const uid = 'user-edit';
  const convId = 'conv_bxttryh6';
  let composerText = 'UNSENT DRAFT IN CONV';
  let drafts = updateStoredDraft(createEmptyDraftsMap(), convId, composerText, null, 10);
  writeStoredDrafts(uid, drafts, storage);

  const sendNonComposerPrompt = ({ shouldClearComposer, fromNewChat }) => {
    const inFlight = shouldClearComposer
      ? { fromNewChat, targetConvId: convId, sentText: 'Edited prompt v3' }
      : null;
    if (shouldClearComposer) {
      composerText = '';
      drafts = clearDraftsAfterSend(drafts, convId, fromNewChat);
      writeStoredDrafts(uid, drafts, storage);
    }
    // Typing the same text as an edit must not be suppressed when composer wasn't sent.
    assert.equal(shouldSuppressDraftWriteDuringSend(inFlight, convId, 'Edited prompt v3'), false);
    if (shouldClearComposer) {
      drafts = clearDraftsAfterSend(drafts, convId, fromNewChat, 'Edited prompt v3');
      writeStoredDrafts(uid, drafts, storage);
    }
  };

  sendNonComposerPrompt({ shouldClearComposer: false, fromNewChat: false });

  assert.equal(composerText, 'UNSENT DRAFT IN CONV');
  assert.equal(drafts.byConversation[convId]?.text, 'UNSENT DRAFT IN CONV');
  assert.equal(readStoredDrafts(uid, storage).byConversation[convId]?.text, 'UNSENT DRAFT IN CONV');
});

test('shouldAttachCreatedConversation only attaches when still on the originating new-chat view (#57)', () => {
  assert.equal(
    shouldAttachCreatedConversation({ startOpenSeq: 3, currentOpenSeq: 3, currentActiveId: '' }),
    true
  );
  assert.equal(
    shouldAttachCreatedConversation({ startOpenSeq: 3, currentOpenSeq: 4, currentActiveId: 'conv_B' }),
    false
  );
  assert.equal(
    shouldAttachCreatedConversation({ startOpenSeq: 3, currentOpenSeq: 4, currentActiveId: '' }),
    false
  );
});

test('switching chats during new-chat creation does not copy chat B draft into new chat A (#57)', async () => {
  const storage = createMemoryStorage();
  const uid = 'user-switch';
  const lock = createSendLock();
  let openSeq = 1;
  let activeId = '';
  let composerText = 'First prompt for A';
  let inFlight = null;
  let drafts = createEmptyDraftsMap();
  drafts = updateStoredDraft(drafts, '', composerText, null, 1);
  drafts = updateStoredDraft(drafts, 'conv_B', 'EXISTING CHAT B DRAFT', null, 2);
  writeStoredDrafts(uid, drafts, storage);

  let resolveCreate;
  const createConversation = () =>
    new Promise((resolve) => {
      resolveCreate = resolve;
    });

  const wsSent = [];
  const startNewChatSend = async () => {
    const text = composerText;
    if (!lock.tryAcquire()) return;
    const sendOpenSeq = openSeq;
    const fromNewChat = !activeId;
    let targetConvId = activeId;
    let attachedToView = true;
    inFlight = { fromNewChat, targetConvId, sentText: text };
    try {
      composerText = '';
      drafts = clearDraftsAfterSend(drafts, targetConvId, fromNewChat);
      writeStoredDrafts(uid, drafts, storage);

      const created = await createConversation();
      targetConvId = created.id;
      attachedToView = shouldAttachCreatedConversation({
        startOpenSeq: sendOpenSeq,
        currentOpenSeq: openSeq,
        currentActiveId: activeId,
      });
      if (attachedToView) {
        activeId = created.id;
        inFlight.targetConvId = created.id;
        drafts = clearDraftsAfterSend(drafts, created.id, true, text);
        if (composerText.trim().length > 0 && composerText.trim() !== text.trim()) {
          drafts = updateStoredDraft(drafts, created.id, composerText, null);
        }
        writeStoredDrafts(uid, drafts, storage);
      } else {
        inFlight = null;
      }

      if (attachedToView) {
        drafts = clearDraftsAfterSend(drafts, targetConvId, fromNewChat, text);
        writeStoredDrafts(uid, drafts, storage);
      }
      wsSent.push({ conversationId: targetConvId, content: text });
    } finally {
      inFlight = null;
      lock.release();
    }
  };

  const sendPromise = startNewChatSend();

  // Switch to conversation B while A is still creating.
  openSeq += 1;
  activeId = 'conv_B';
  composerText = drafts.byConversation.conv_B.text;

  resolveCreate({ id: 'conv_A' });
  await sendPromise;

  assert.equal(activeId, 'conv_B');
  assert.equal(composerText, 'EXISTING CHAT B DRAFT');
  assert.deepEqual(wsSent, [{ conversationId: 'conv_A', content: 'First prompt for A' }]);

  const persisted = readStoredDrafts(uid, storage);
  assert.equal(persisted.newChat, null);
  assert.equal(persisted.byConversation.conv_A, undefined);
  assert.equal(persisted.byConversation.conv_B?.text, 'EXISTING CHAT B DRAFT');
});
