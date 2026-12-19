import type { ChatAttachment, PermissionPolicy, QueuedPromptItem, ThinkingLevel } from '../shared/types.js';

export interface QueuedPromptRequest extends QueuedPromptItem {
  userId: string;
  parentMessageId?: string | null;
}

interface ConversationQueueState {
  active: {
    promise: Promise<void>;
    cancelPromise: Promise<void> | null;
  } | null;
  steeringQueue: QueuedPromptRequest[];
  queue: QueuedPromptRequest[];
  userStopped: boolean;
}

/**
 * Coordinates per-conversation prompt steering (default when a turn is active)
 * and FIFO prompt queuing (Ctrl+Send / queue mode), serializing execution so
 * turns never overlap or race.
 */
export class PromptQueueCoordinator {
  private readonly states = new Map<string, ConversationQueueState>();
  private readonly steerTimeoutMs: number;

  constructor(
    private readonly deps: {
      runTurn: (item: QueuedPromptRequest) => Promise<void>;
      cancelActiveTurn: (conversationId: string, forceReset: boolean) => Promise<void>;
      onQueueUpdated: (conversationId: string, queue: QueuedPromptItem[]) => void;
      steerTimeoutMs?: number;
    }
  ) {
    this.steerTimeoutMs = deps.steerTimeoutMs ?? 3500;
  }

  private getOrCreate(conversationId: string): ConversationQueueState {
    let state = this.states.get(conversationId);
    if (!state) {
      state = {
        active: null,
        steeringQueue: [],
        queue: [],
        userStopped: false,
      };
      this.states.set(conversationId, state);
    }
    return state;
  }

  private toPublicQueue(queue: QueuedPromptRequest[]): QueuedPromptItem[] {
    return queue.map(({ userId: _userId, ...publicItem }) => publicItem);
  }

  getQueue(conversationId: string): QueuedPromptItem[] {
    const state = this.states.get(conversationId);
    return state ? this.toPublicQueue(state.queue) : [];
  }

  isRunning(conversationId: string): boolean {
    return Boolean(this.states.get(conversationId)?.active);
  }

  async submit(
    params: {
      conversationId: string;
      userId: string;
      content: string;
      attachments?: ChatAttachment[];
      modelEntryId: string;
      permissionPolicy?: PermissionPolicy;
      thinkingLevel?: ThinkingLevel | null;
      parentMessageId?: string | null;
    },
    deliveryMode: 'steer' | 'queue' = 'steer'
  ): Promise<{ action: 'started' | 'steered' | 'queued'; item: QueuedPromptItem }> {
    const state = this.getOrCreate(params.conversationId);
    const now = Date.now();
    const item: QueuedPromptRequest = {
      id: `qp_${now}_${Math.random().toString(36).slice(2, 7)}`,
      conversationId: params.conversationId,
      userId: params.userId,
      content: params.content,
      attachments: params.attachments,
      modelEntryId: params.modelEntryId,
      permissionPolicy: params.permissionPolicy,
      thinkingLevel: params.thinkingLevel,
      parentMessageId: params.parentMessageId,
      createdAt: now,
    };

    if (!state.active) {
      state.userStopped = false;
      this.startTurn(params.conversationId, state, item);
      const { userId: _u, ...publicItem } = item;
      return { action: 'started', item: publicItem };
    }

    if (deliveryMode === 'queue') {
      state.userStopped = false;
      state.queue.push(item);
      this.deps.onQueueUpdated(params.conversationId, this.toPublicQueue(state.queue));
      const { userId: _u, ...publicItem } = item;
      return { action: 'queued', item: publicItem };
    }

    // Steering is the default while a turn is active: interrupt current turn and run immediately next.
    state.userStopped = false;
    state.steeringQueue.push(item);
    void this.cancelAndEnsureSettled(params.conversationId, state);
    const { userId: _u, ...publicItem } = item;
    return { action: 'steered', item: publicItem };
  }

  async stop(conversationId: string): Promise<void> {
    const state = this.states.get(conversationId);
    if (!state || !state.active) {
      await this.deps.cancelActiveTurn(conversationId, false);
      return;
    }
    state.userStopped = true;
    state.steeringQueue = [];
    await this.cancelAndEnsureSettled(conversationId, state);
  }

  cancelQueued(conversationId: string, queueId: string): QueuedPromptItem[] {
    const state = this.states.get(conversationId);
    if (!state) return [];
    const next = state.queue.filter((q) => q.id !== queueId);
    if (next.length !== state.queue.length) {
      state.queue = next;
      const publicQueue = this.toPublicQueue(state.queue);
      this.deps.onQueueUpdated(conversationId, publicQueue);
      return publicQueue;
    }
    return this.toPublicQueue(state.queue);
  }

  async runQueuedNow(
    conversationId: string,
    queueId: string,
    deliveryMode: 'steer' | 'run' = 'steer'
  ): Promise<boolean> {
    const state = this.states.get(conversationId);
    if (!state) return false;
    const idx = state.queue.findIndex((q) => q.id === queueId);
    if (idx === -1) return false;
    const [item] = state.queue.splice(idx, 1);
    this.deps.onQueueUpdated(conversationId, this.toPublicQueue(state.queue));
    state.userStopped = false;

    if (!state.active) {
      this.startTurn(conversationId, state, item);
      return true;
    }

    if (deliveryMode === 'steer') {
      state.steeringQueue.push(item);
      void this.cancelAndEnsureSettled(conversationId, state);
      return true;
    }

    state.queue.unshift(item);
    this.deps.onQueueUpdated(conversationId, this.toPublicQueue(state.queue));
    return true;
  }

  clearConversation(conversationId: string): void {
    const state = this.states.get(conversationId);
    if (!state) return;
    state.steeringQueue = [];
    if (state.queue.length > 0) {
      state.queue = [];
      this.deps.onQueueUpdated(conversationId, []);
    }
    state.userStopped = true;
  }

  private async cancelAndEnsureSettled(
    conversationId: string,
    state: ConversationQueueState
  ): Promise<void> {
    const active = state.active;
    if (!active) return;
    if (active.cancelPromise) return active.cancelPromise;

    active.cancelPromise = (async () => {
      await this.deps.cancelActiveTurn(conversationId, false);
      const settled = await Promise.race([
        active.promise.then(() => true),
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), this.steerTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (!settled && state.active === active) {
        await this.deps.cancelActiveTurn(conversationId, true);
      }
    })();

    return active.cancelPromise;
  }

  private startTurn(
    conversationId: string,
    state: ConversationQueueState,
    item: QueuedPromptRequest
  ): void {
    const activeEntry: { promise: Promise<void>; cancelPromise: Promise<void> | null } = {
      promise: Promise.resolve(),
      cancelPromise: null,
    };
    state.active = activeEntry;

    activeEntry.promise = (async () => {
      try {
        await this.deps.runTurn(item);
      } finally {
        if (state.active === activeEntry) {
          state.active = null;
        }
        this.drainNext(conversationId, state);
      }
    })();
  }

  private drainNext(conversationId: string, state: ConversationQueueState): void {
    if (state.active) return;

    if (state.steeringQueue.length > 0) {
      const nextSteer = state.steeringQueue.shift()!;
      state.userStopped = false;
      this.startTurn(conversationId, state, nextSteer);
      return;
    }

    if (!state.userStopped && state.queue.length > 0) {
      const nextQueued = state.queue.shift()!;
      this.deps.onQueueUpdated(conversationId, this.toPublicQueue(state.queue));
      this.startTurn(conversationId, state, nextQueued);
    }
  }
}
