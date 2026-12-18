export interface StoredNewChatDraft {
  text: string;
  projectId: string | null;
  updatedAt: number;
}

export interface StoredDraftsMap {
  byConversation: Record<string, { text: string; updatedAt: number }>;
  newChat: StoredNewChatDraft | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface InFlightSendState {
  fromNewChat: boolean;
  targetConvId: string;
  sentText: string;
}

export function createEmptyDraftsMap(): StoredDraftsMap {
  return { byConversation: {}, newChat: null };
}

export function draftsStorageKey(userId: string): string {
  return `ensemble.drafts.${userId}`;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredDrafts(
  userId: string,
  storage: StorageLike | null = getDefaultStorage()
): StoredDraftsMap {
  if (!storage || !userId) return createEmptyDraftsMap();
  try {
    const raw = storage.getItem(draftsStorageKey(userId));
    if (!raw) return createEmptyDraftsMap();
    const parsed = JSON.parse(raw) as Partial<StoredDraftsMap>;
    const byConversation: Record<string, { text: string; updatedAt: number }> = {};
    if (parsed.byConversation && typeof parsed.byConversation === 'object') {
      for (const [id, entry] of Object.entries(parsed.byConversation)) {
        if (entry && typeof entry.text === 'string' && entry.text.trim().length > 0) {
          byConversation[id] = {
            text: entry.text,
            updatedAt: Number(entry.updatedAt || Date.now()),
          };
        }
      }
    }
    return {
      byConversation,
      newChat:
        parsed.newChat &&
        typeof parsed.newChat.text === 'string' &&
        parsed.newChat.text.trim().length > 0
          ? {
              text: parsed.newChat.text,
              projectId: parsed.newChat.projectId ?? null,
              updatedAt: Number(parsed.newChat.updatedAt || Date.now()),
            }
          : null,
    };
  } catch {
    return createEmptyDraftsMap();
  }
}

export function writeStoredDrafts(
  userId: string,
  data: StoredDraftsMap,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !userId) return;
  try {
    const hasConversations = Object.keys(data.byConversation).length > 0;
    if (!hasConversations && !data.newChat) {
      storage.removeItem(draftsStorageKey(userId));
      return;
    }
    storage.setItem(draftsStorageKey(userId), JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

export function updateStoredDraft(
  current: StoredDraftsMap,
  convId: string,
  nextText: string,
  projectId: string | null,
  now: number = Date.now()
): StoredDraftsMap {
  const hasText = nextText.trim().length > 0;
  if (convId) {
    const existing = current.byConversation[convId];
    if (!hasText) {
      if (!existing) return current;
      const nextByConv = { ...current.byConversation };
      delete nextByConv[convId];
      return { byConversation: nextByConv, newChat: current.newChat };
    }
    return {
      byConversation: {
        ...current.byConversation,
        [convId]: { text: nextText, updatedAt: now },
      },
      newChat: current.newChat,
    };
  }

  if (!hasText) {
    if (!current.newChat) return current;
    return { byConversation: current.byConversation, newChat: null };
  }
  return {
    byConversation: current.byConversation,
    newChat: { text: nextText, projectId, updatedAt: now },
  };
}

/**
 * Clears any stored draft associated with a send target.
 * Always removes `newChat` when sending from a new chat (or when targetConvId is empty).
 * If `sentTextToMatch` is provided and the stored draft for `targetConvId` differs
 * from the sent text (e.g. the user started typing a brand-new follow-up during an async
 * createConversation/upload), that newer draft is preserved.
 */
export function clearDraftsAfterSend(
  current: StoredDraftsMap,
  targetConvId: string,
  fromNewChat: boolean,
  sentTextToMatch?: string
): StoredDraftsMap {
  let changed = false;
  let nextNewChat = current.newChat;
  if ((fromNewChat || !targetConvId) && current.newChat !== null) {
    nextNewChat = null;
    changed = true;
  }

  let nextByConv = current.byConversation;
  if (targetConvId && Object.prototype.hasOwnProperty.call(current.byConversation, targetConvId)) {
    const existing = current.byConversation[targetConvId];
    const shouldDelete =
      sentTextToMatch === undefined ||
      existing.text.trim() === sentTextToMatch.trim();
    if (shouldDelete) {
      nextByConv = { ...current.byConversation };
      delete nextByConv[targetConvId];
      changed = true;
    }
  }

  if (!changed) return current;
  return { byConversation: nextByConv, newChat: nextNewChat };
}

/**
 * Returns true if a draft write should be ignored because it would resurrect text
 * from an in-flight send (for example during the new-chat -> conversation-id transition).
 */
export function shouldSuppressDraftWriteDuringSend(
  inFlight: InFlightSendState | null,
  convId: string,
  nextText: string
): boolean {
  if (!inFlight) return false;
  const trimmedNext = nextText.trim();
  if (!trimmedNext) return false;

  // Never re-create the temporary new-chat draft while a new-chat send is in flight.
  if (inFlight.fromNewChat && !convId) {
    return true;
  }

  // Never save the just-submitted text under the newly created or active target conversation.
  if (
    inFlight.targetConvId &&
    convId === inFlight.targetConvId &&
    trimmedNext === inFlight.sentText.trim()
  ) {
    return true;
  }

  return false;
}

export interface CreatedConversationAttachState {
  startOpenSeq: number;
  currentOpenSeq: number;
  currentActiveId: string;
}

/**
 * Returns true only if the user is still on the exact new-chat view that initiated
 * `createConversation`, so late responses never hijack focus or copy another chat's
 * draft into the newly created conversation.
 */
export function shouldAttachCreatedConversation(state: CreatedConversationAttachState): boolean {
  return state.currentOpenSeq === state.startOpenSeq && state.currentActiveId === '';
}

export interface SendLock {
  isLocked(): boolean;
  tryAcquire(): boolean;
  release(): void;
}

export function createSendLock(): SendLock {
  let locked = false;
  return {
    isLocked: () => locked,
    tryAcquire: () => {
      if (locked) return false;
      locked = true;
      return true;
    },
    release: () => {
      locked = false;
    },
  };
}
