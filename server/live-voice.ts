import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { clampPermissionPolicy } from '../shared/permissions.js';
import { extractSpeakableMessageText, sanitizeSpeechText } from '../shared/speech-text.js';
import type {
  ChatMessage,
  LiveVoicePreset,
  PermissionPolicy,
  PermissionRequestItem,
  ThinkingLevel,
  UserPublic,
  WsServerMessage,
} from '../shared/types.js';
import { isSafeOutboundUrl } from './custom-mcp.js';
import {
  createConversation,
  getSiteSettings,
  getSpeechSecretsInternal,
  getUserConversation,
  listUserMessages,
  listUserModels,
  listUserPortForwards,
  resolveModelOrAgentForUser,
  saveMessage,
  updateConversation,
} from './db.js';
import { resolvePublicBaseUrl, setConversationOrigin } from './public-url.js';

export const LIVE_VOICE_PRESET_DEFAULTS: Record<
  LiveVoicePreset,
  { baseUrl: string; model: string; voice: string }
> = {
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/alpha/realtime',
    model: 'google/gemini-live-1',
    voice: 'alloy',
  },
  openai: {
    baseUrl: 'wss://api.openai.com/v1/realtime',
    model: 'gpt-realtime',
    voice: 'alloy',
  },
  custom: {
    baseUrl: 'wss://api.openai.com/v1/realtime',
    model: 'gpt-realtime',
    voice: 'alloy',
  },
};

export interface LiveVoiceDeps {
  broadcast: (conversationId: string, msg: WsServerMessage) => void;
  submitPrompt: (input: {
    conversationId: string;
    userId: string;
    content: string;
    modelEntryId: string;
    permissionPolicy: PermissionPolicy;
    thinkingLevel?: ThinkingLevel | null;
  }) => Promise<unknown>;
  stopPrompt: (conversationId: string) => unknown;
  resolvePermission: (
    conversationId: string,
    requestId: string,
    optionId?: string,
    cancelled?: boolean
  ) => void;
  isRunning?: (conversationId: string) => boolean;
}

interface AssistantTurnEntry {
  messageId: string;
  text: string;
  createdAt: number;
  saved: boolean;
}

interface ActiveLiveVoiceSession {
  conversationId: string;
  userId: string;
  modelDisplayName: string;
  liveModel: string;
  cameraAllowed: boolean;
  lastImageSentAt: number;
  clientWs: WebSocket;
  upstreamWs: WebSocket | null;
  upstreamReady: boolean;
  upstreamResponseInProgress: boolean;
  pendingAgentUpdates: string[];
  closed: boolean;
  hasDelegationInFlight: boolean;
  pendingPermissions: Map<string, PermissionRequestItem>;
  announcedPermissionIds: Set<string>;
  assistantTranscriptBuf: string;
  currentResponseId: string;
  currentAssistantItemId: string;
  assistantAudioActive: boolean;
  lastAssistantAudioAt: number;
  assistantTurnStates: Map<string, AssistantTurnEntry>;
  savedUserItemIds: Set<string>;
  deps: LiveVoiceDeps;
}

const activeSessions = new Map<string, ActiveLiveVoiceSession>();

/** Build and validate the upstream Realtime WebSocket URL (`ws://` / `wss://`). */
export function buildRealtimeWsUrl(
  rawBaseUrl: string,
  preset: LiveVoicePreset,
  rawModel: string
): string | null {
  const defaults = LIVE_VOICE_PRESET_DEFAULTS[preset] ?? LIVE_VOICE_PRESET_DEFAULTS.openrouter;
  const trimmed = (rawBaseUrl || defaults.baseUrl).trim().replace(/\/+$/, '');
  let httpCandidate = trimmed;
  if (/^wss:\/\//i.test(httpCandidate)) {
    httpCandidate = `https://${httpCandidate.slice(6)}`;
  } else if (/^ws:\/\//i.test(httpCandidate)) {
    httpCandidate = `http://${httpCandidate.slice(5)}`;
  }
  if (!isSafeOutboundUrl(httpCandidate)) {
    return null;
  }

  let u: URL;
  try {
    u = new URL(httpCandidate);
  } catch {
    return null;
  }
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';

  if (
    existsSync('/.dockerenv') &&
    (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1')
  ) {
    u.hostname = 'host.docker.internal';
  }

  const cleanPath = u.pathname.replace(/\/+$/, '');
  if (/\/(?:v1|api\/alpha)$/i.test(cleanPath)) {
    u.pathname = `${cleanPath}/realtime`;
  }
  const model = rawModel.trim() || defaults.model;
  if (model && !u.searchParams.has('model')) {
    u.searchParams.set('model', model);
  }
  return u.toString();
}

function sendClientEvent(clientWs: WebSocket, payload: Record<string, unknown>): void {
  if (clientWs.readyState === WebSocket.OPEN) {
    clientWs.send(JSON.stringify(payload));
  }
}

function sendUpstreamEvent(session: ActiveLiveVoiceSession, payload: Record<string, unknown>): void {
  if (session.upstreamWs && session.upstreamWs.readyState === WebSocket.OPEN) {
    session.upstreamWs.send(JSON.stringify(payload));
  }
}

function buildLiveSessionInstructions(params: {
  conversationId: string;
  userId: string;
  underlyingModelName: string;
  cameraAllowed: boolean;
}): string {
  const history = listUserMessages(params.conversationId, params.userId)
    .slice(-10)
    .map((m) => {
      const clean = sanitizeSpeechText(m.content).slice(0, 300);
      return clean ? `${m.role === 'user' ? 'User' : 'Assistant'}: ${clean}` : '';
    })
    .filter(Boolean)
    .join('\n');

  const lines = [
    `You are the real-time voice interface inside Ensemble for a chat backed by "${params.underlyingModelName}".`,
    'Speak concisely, naturally, and conversationally. Never read raw code blocks or long URLs out loud.',
    `When the user asks you to inspect files, edit code, run commands, browse the web, check workspace artifacts, or perform deep multi-step analysis, call the delegate_to_agent tool immediately with a clear task prompt and briefly let the user know you started "${params.underlyingModelName}" on it.`,
    `If the user asks whether "${params.underlyingModelName}" has finished or asks for progress, call get_agent_status to check the latest result and active exposed URLs.`,
    'When you receive an [Agent update] message after delegating, summarize the outcome concisely by voice. If a [Permission required] message arrives, read what tool needs approval and call resolve_permission once the user answers.',
  ];

  if (params.cameraAllowed) {
    lines.push(
      'When the user enables their camera, periodic camera frames are supplied as user image inputs. Use the latest camera frame naturally when answering visual questions without announcing every incoming frame.'
    );
  }

  if (history) {
    lines.push('', 'Recent conversation context:', history);
  }
  return lines.join('\n');
}

function extractRealtimeTranscriptText(msg: Record<string, unknown>): string | null {
  if (typeof msg.delta === 'string') return msg.delta;
  if (typeof msg.transcript === 'string') return msg.transcript;
  if (typeof msg.text === 'string') return msg.text;
  return null;
}

function pickPermissionOptionId(
  perm: PermissionRequestItem,
  decision: 'allow' | 'deny'
): { optionId?: string; cancelled?: boolean } {
  const options = perm.options ?? [];
  if (decision === 'allow') {
    const preferred =
      options.find((o) => o.kind === 'allow_once' || /allow/i.test(o.optionId)) ??
      options.find((o) => o.kind === 'allow_always');
    return preferred ? { optionId: preferred.optionId, cancelled: false } : { cancelled: false };
  }
  const reject =
    options.find((o) => o.kind === 'reject_once' || /reject|deny/i.test(o.optionId)) ??
    options.find((o) => o.kind === 'reject_always');
  return reject ? { optionId: reject.optionId, cancelled: false } : { cancelled: true };
}

function saveVoiceTurnMessage(params: {
  session: ActiveLiveVoiceSession;
  role: 'user' | 'assistant';
  content: string;
  messageId?: string;
  createdAt?: number;
  isUpdate?: boolean;
}): ChatMessage | null {
  const trimmed = params.content.trim();
  if (!trimmed) return null;
  const now = params.createdAt ?? Date.now();
  const msg: ChatMessage = {
    id:
      params.messageId ||
      `msg_lv_${params.role === 'user' ? 'u' : 'a'}_${now}_${Math.random().toString(36).slice(2, 6)}`,
    conversationId: params.session.conversationId,
    userId: params.session.userId,
    role: params.role,
    content: trimmed,
    modelDisplayName:
      params.role === 'assistant' ? `${params.session.liveModel} (Live)` : undefined,
    createdAt: now,
  };
  saveMessage(msg);
  if (params.isUpdate) {
    params.session.deps.broadcast(params.session.conversationId, {
      type: 'message_snapshot',
      message: msg,
      replace: true,
    });
  } else {
    params.session.deps.broadcast(params.session.conversationId, {
      type: 'message_created',
      message: msg,
    });
  }
  return msg;
}

function closeSession(conversationId: string): void {
  const existing = activeSessions.get(conversationId);
  if (!existing || existing.closed) return;
  existing.closed = true;
  activeSessions.delete(conversationId);
  try {
    existing.upstreamWs?.close();
  } catch {
    // ignore
  }
  try {
    if (
      existing.clientWs.readyState === WebSocket.OPEN ||
      existing.clientWs.readyState === WebSocket.CONNECTING
    ) {
      existing.clientWs.close();
    }
  } catch {
    // ignore
  }
}

function dispatchOrQueueAgentUpdate(session: ActiveLiveVoiceSession, text: string): void {
  if (!text.trim() || session.closed || !session.upstreamReady) return;
  if (session.upstreamResponseInProgress) {
    session.pendingAgentUpdates.push(text);
    return;
  }
  session.upstreamResponseInProgress = true;
  sendUpstreamEvent(session, {
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text }],
    },
  });
  sendUpstreamEvent(session, { type: 'response.create' });
}

function flushNextQueuedAgentUpdate(session: ActiveLiveVoiceSession): void {
  if (session.closed || !session.upstreamReady || session.upstreamResponseInProgress) return;
  const next = session.pendingAgentUpdates.shift();
  if (!next) return;
  dispatchOrQueueAgentUpdate(session, next);
}

/**
 * Notify an active Live Voice session about background agent progress or permission prompts
 * occurring on the same conversation.
 */
export function notifyLiveVoiceBroadcast(conversationId: string, msg: WsServerMessage): void {
  const session = activeSessions.get(conversationId);
  if (!session || session.closed || !session.upstreamReady) return;

  const handlePermissionItem = (p: PermissionRequestItem) => {
    if (p.status === 'pending') {
      session.pendingPermissions.set(p.requestId, p);
      if (!session.announcedPermissionIds.has(p.requestId)) {
        session.announcedPermissionIds.add(p.requestId);
        const title = p.toolCall.title || p.toolCall.name || 'Tool action';
        dispatchOrQueueAgentUpdate(
          session,
          `[Permission required] "${session.modelDisplayName}" needs approval to run: "${title}" (requestId: "${p.requestId}"). Ask the user out loud whether to allow or deny, then call resolve_permission.`
        );
      }
    } else {
      session.pendingPermissions.delete(p.requestId);
    }
  };

  if (msg.type === 'permission_request') {
    handlePermissionItem(msg.permission);
    return;
  }

  if (msg.type === 'permission_resolved') {
    session.pendingPermissions.delete(msg.requestId);
    return;
  }

  if (msg.type === 'message_created') {
    for (const p of msg.message.permissions ?? []) {
      handlePermissionItem(p);
    }
    return;
  }

  if (msg.type === 'turn_complete') {
    const isNonLiveAssistantTurn = Boolean(msg.messageId && !msg.messageId.startsWith('msg_lv_'));
    if (!session.hasDelegationInFlight && (!isNonLiveAssistantTurn || msg.stopReason === 'cancelled')) {
      return;
    }

    // If a steered prompt cancelled an earlier turn and the coordinator still has the next turn running,
    // wait for that steered turn's turn_complete instead of clearing delegation early.
    if (
      session.hasDelegationInFlight &&
      msg.stopReason === 'cancelled' &&
      session.deps.isRunning?.(conversationId)
    ) {
      return;
    }

    session.hasDelegationInFlight = false;
    sendClientEvent(session.clientWs, { type: 'agent_status', status: 'idle' });

    let summaryText = '';
    if (msg.error) {
      summaryText = `The task hit an error: ${msg.error}`;
    } else if (msg.stopReason === 'cancelled') {
      summaryText = 'The task was cancelled.';
    } else if (msg.messageId) {
      const msgs = listUserMessages(conversationId, session.userId);
      const target = msgs.find((m) => m.id === msg.messageId);
      if (target) {
        const clean = extractSpeakableMessageText(target).slice(0, 1400);
        const toolCount = target.toolCalls?.length ?? 0;
        summaryText =
          clean ||
          (toolCount > 0
            ? `Completed after running ${toolCount} tool step${toolCount === 1 ? '' : 's'}.`
            : 'Completed.');
      }
    }

    const activeForwards = listUserPortForwards(session.userId, conversationId).filter(
      (f) => f.status === 'active'
    );
    if (activeForwards.length > 0) {
      const baseUrl = resolvePublicBaseUrl(conversationId);
      const links = activeForwards
        .map((f) => `${f.label}: ${baseUrl}${f.publicAccess ? `/p/${f.id}/` : `/p/${f.id}/?token=${f.shareToken}`}`)
        .join(', ');
      summaryText = summaryText
        ? `${summaryText}\nActive exposed websites: ${links}`
        : `Active exposed websites: ${links}`;
    }

    if (summaryText) {
      dispatchOrQueueAgentUpdate(
        session,
        `[Agent update from ${session.modelDisplayName}]: ${summaryText}\nSummarize this concisely by voice for the user.`
      );
    }
  }
}

/** Verify the configured Live Voice WebSocket endpoint and credentials from Admin Panel. */
export async function testLiveVoiceConnection(): Promise<{
  ok: boolean;
  endpoint: string;
  model: string;
}> {
  const settings = getSiteSettings();
  const preset = settings.liveVoicePreset;
  const model = settings.liveVoiceModel.trim() || LIVE_VOICE_PRESET_DEFAULTS[preset].model;
  const targetUrl = buildRealtimeWsUrl(settings.liveVoiceBaseUrl, preset, model);
  if (!targetUrl) {
    throw new Error('Invalid Live Voice WebSocket URL.');
  }

  const { liveVoiceApiKey } = getSpeechSecretsInternal();
  const isOpenRouter = preset === 'openrouter' || /openrouter\.ai/i.test(targetUrl);
  const headers: Record<string, string> = {};
  if (liveVoiceApiKey) headers.Authorization = `Bearer ${liveVoiceApiKey}`;
  if (isOpenRouter) headers['X-Title'] = 'Ensemble';
  else headers['OpenAI-Beta'] = 'realtime=v1';

  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(targetUrl, { headers });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error('Live Voice connection timed out waiting for session handshake.'));
    }, 10_000);

    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve({ ok: true, endpoint: targetUrl, model });
    };

    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(msg));
    };

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as {
          type?: string;
          error?: { message?: string };
        };
        if (parsed.type === 'session.created' || parsed.type === 'session.updated') {
          finishOk();
        } else if (parsed.type === 'error') {
          finishErr(parsed.error?.message || 'Realtime provider returned an error');
        }
      } catch {
        // ignore malformed preview frame
      }
    });

    ws.on('open', () => {
      // Wait briefly for session.created; some custom endpoints only emit after session.update
      setTimeout(() => {
        if (!settled && ws.readyState === WebSocket.OPEN) {
          finishOk();
        }
      }, 1500);
    });

    ws.on('unexpected-response', (_req, res) => {
      finishErr(`Upstream HTTP ${res.statusCode ?? 502}: ${res.statusMessage || 'Handshake rejected'}`);
    });

    ws.on('error', (err) => {
      finishErr(err.message || 'Live Voice WebSocket error');
    });
  });
}

/** Handle an authenticated browser WebSocket session on `/ws/realtime`. */
export async function handleLiveVoiceWs(
  req: IncomingMessage,
  clientWs: WebSocket,
  user: UserPublic,
  origin: string | null,
  deps: LiveVoiceDeps
): Promise<void> {
  const settings = getSiteSettings();
  if (!settings.liveVoiceEnabled) {
    sendClientEvent(clientWs, {
      type: 'error',
      error: 'Live Voice mode is disabled by the administrator.',
    });
    clientWs.close();
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '/ws/realtime', 'http://localhost');
  } catch {
    clientWs.close();
    return;
  }

  const reqConversationId = (parsedUrl.searchParams.get('conversationId') || '').trim();
  const reqModelEntryId = (parsedUrl.searchParams.get('modelEntryId') || '').trim();

  const accessibleModels = listUserModels(user.role);
  const fallbackModelId = accessibleModels[0]?.id ?? '';
  const targetModelEntryId = reqModelEntryId || fallbackModelId;
  const resolved = targetModelEntryId
    ? resolveModelOrAgentForUser(targetModelEntryId, user.id, user.role)
    : null;
  if (!resolved) {
    sendClientEvent(clientWs, {
      type: 'error',
      error: 'Selected chat model is unavailable or restricted for your account.',
    });
    clientWs.close();
    return;
  }

  const { modelEntry, agent } = resolved;
  const effectiveModelId = agent ? agent.id : modelEntry.id;

  const autoApprovePolicy = settings.liveVoiceAutoApprovePermissions
    ? clampPermissionPolicy('auto-all', resolved.maxPermissionPolicy)
    : clampPermissionPolicy(resolved.defaultPermissionPolicy, resolved.maxPermissionPolicy);

  let conv = reqConversationId ? getUserConversation(reqConversationId, user.id) : null;
  if (!conv) {
    conv = createConversation({
      id: reqConversationId || randomUUID(),
      userId: user.id,
      modelEntryId: effectiveModelId,
      permissionPolicy: autoApprovePolicy,
    });
    deps.broadcast(conv.id, { type: 'conversation_updated', conversation: conv });
  } else if (settings.liveVoiceAutoApprovePermissions && conv.permissionPolicy !== autoApprovePolicy) {
    const updatedConv = updateConversation(conv.id, user.id, {
      permissionPolicy: autoApprovePolicy,
    });
    if (updatedConv) {
      conv = updatedConv;
      deps.broadcast(conv.id, { type: 'conversation_updated', conversation: conv });
    }
  }
  if (origin) {
    setConversationOrigin(conv.id, origin);
  }

  const preset = settings.liveVoicePreset;
  const liveModel = settings.liveVoiceModel.trim() || LIVE_VOICE_PRESET_DEFAULTS[preset].model;
  const voice = settings.liveVoiceVoice.trim() || LIVE_VOICE_PRESET_DEFAULTS[preset].voice;
  const targetUrl = buildRealtimeWsUrl(settings.liveVoiceBaseUrl, preset, liveModel);
  if (!targetUrl) {
    sendClientEvent(clientWs, {
      type: 'error',
      error: 'Live Voice provider URL is invalid or blocked.',
    });
    clientWs.close();
    return;
  }

  // Replace any prior session for this conversation cleanly
  closeSession(conv.id);

  const session: ActiveLiveVoiceSession = {
    conversationId: conv.id,
    userId: user.id,
    modelDisplayName: modelEntry.displayName,
    liveModel,
    cameraAllowed: settings.liveVoiceCameraEnabled,
    lastImageSentAt: 0,
    clientWs,
    upstreamWs: null,
    upstreamReady: false,
    upstreamResponseInProgress: false,
    pendingAgentUpdates: [],
    closed: false,
    hasDelegationInFlight: false,
    pendingPermissions: new Map(),
    announcedPermissionIds: new Set(),
    assistantTranscriptBuf: '',
    currentResponseId: '',
    currentAssistantItemId: '',
    assistantAudioActive: false,
    lastAssistantAudioAt: 0,
    assistantTurnStates: new Map(),
    savedUserItemIds: new Set(),
    deps,
  };
  activeSessions.set(conv.id, session);

  const { liveVoiceApiKey } = getSpeechSecretsInternal();
  const isOpenRouter = preset === 'openrouter' || /openrouter\.ai/i.test(targetUrl);
  const headers: Record<string, string> = {};
  if (liveVoiceApiKey) headers.Authorization = `Bearer ${liveVoiceApiKey}`;
  if (isOpenRouter) headers['X-Title'] = 'Ensemble';
  else headers['OpenAI-Beta'] = 'realtime=v1';

  const upstreamWs = new WebSocket(targetUrl, { headers });
  session.upstreamWs = upstreamWs;

  const getAssistantTurnKey = (explicitItemId?: string): string =>
    explicitItemId || session.currentAssistantItemId || session.currentResponseId || 'active_turn';

  const ensureAssistantTurnEntry = (explicitItemId?: string): AssistantTurnEntry => {
    if (explicitItemId && session.currentResponseId && explicitItemId !== session.currentResponseId) {
      const respEntry = session.assistantTurnStates.get(session.currentResponseId);
      if (respEntry && !session.assistantTurnStates.has(explicitItemId)) {
        session.assistantTurnStates.delete(session.currentResponseId);
        session.assistantTurnStates.set(explicitItemId, respEntry);
      }
    }
    const key = getAssistantTurnKey(explicitItemId);
    let entry = session.assistantTurnStates.get(key);
    if (!entry) {
      const now = Date.now();
      entry = {
        messageId: `msg_lv_a_${now}_${Math.random().toString(36).slice(2, 6)}`,
        text: '',
        createdAt: now,
        saved: false,
      };
      session.assistantTurnStates.set(key, entry);
    }
    return entry;
  };

  const persistAssistantTurn = (
    explicitItemId?: string,
    explicitFullText?: string,
    finalize = false
  ) => {
    const key = getAssistantTurnKey(explicitItemId);
    let entry = session.assistantTurnStates.get(key);
    if (explicitFullText !== undefined && explicitFullText.trim()) {
      const nextTrimmed = explicitFullText.trim();
      if (!entry) {
        entry = ensureAssistantTurnEntry(explicitItemId);
      }
      if (nextTrimmed.length >= entry.text.trim().length) {
        entry.text = nextTrimmed;
      }
    } else if (!entry && session.assistantTranscriptBuf.trim()) {
      entry = ensureAssistantTurnEntry(explicitItemId);
      entry.text = session.assistantTranscriptBuf;
    }

    if (!entry) {
      if (finalize) session.assistantTranscriptBuf = '';
      return;
    }

    const trimmed = entry.text.trim();
    if (trimmed) {
      sendClientEvent(clientWs, {
        type: 'assistant_transcript',
        text: trimmed,
        itemId: key,
      });
      saveVoiceTurnMessage({
        session,
        role: 'assistant',
        content: trimmed,
        messageId: entry.messageId,
        createdAt: entry.createdAt,
        isUpdate: entry.saved,
      });
      entry.saved = true;
    }

    if (finalize) {
      session.assistantTurnStates.delete(key);
      session.assistantTranscriptBuf = '';
    }
  };

  let retriedWithoutInputTranscription = false;

  const configureUpstreamSession = (includeInputTranscription = true) => {
    const instructions = buildLiveSessionInstructions({
      conversationId: conv.id,
      userId: user.id,
      underlyingModelName: modelEntry.displayName,
      cameraAllowed: settings.liveVoiceCameraEnabled,
    });
    const sessionConfig: Record<string, unknown> = {
      modalities: ['text', 'audio'],
      instructions,
      voice,
      input_audio_format: 'pcm16',
      output_audio_format: 'pcm16',
      ...(includeInputTranscription ? { input_audio_transcription: { model: 'whisper-1' } } : {}),
      turn_detection: {
        type: 'server_vad',
        threshold: 0.6,
        prefix_padding_ms: 450,
        silence_duration_ms: 800,
        create_response: true,
        interrupt_response: true,
      },
      tools: [
        {
          type: 'function',
          name: 'delegate_to_agent',
          description: `Send a request to the chat's underlying model (${modelEntry.displayName}) to inspect files, edit code, run terminal commands, use MCP tools, search the web, or do complex reasoning.`,
          parameters: {
            type: 'object',
            properties: {
              prompt: {
                type: 'string',
                description: 'Clear, complete instruction describing what the agent should do.',
              },
            },
            required: ['prompt'],
          },
        },
        {
          type: 'function',
          name: 'get_agent_status',
          description: `Check whether the chat's underlying model (${modelEntry.displayName}) is still running a task, or retrieve its latest completed response and any exposed website URLs.`,
          parameters: { type: 'object', properties: {} },
        },
        {
          type: 'function',
          name: 'stop_agent_task',
          description: 'ONLY call this if the user explicitly asks to cancel or stop the currently running background agent task.',
          parameters: { type: 'object', properties: {} },
        },
        {
          type: 'function',
          name: 'resolve_permission',
          description: 'Approve or deny a pending tool permission request after asking the user.',
          parameters: {
            type: 'object',
            properties: {
              requestId: { type: 'string' },
              decision: { type: 'string', enum: ['allow', 'deny'] },
            },
            required: ['decision'],
          },
        },
      ],
    };
    sendUpstreamEvent(session, {
      type: 'session.update',
      session: sessionConfig,
    });
  };

  upstreamWs.on('open', () => {
    if (session.closed) return;
    configureUpstreamSession();
    session.upstreamReady = true;
    sendClientEvent(clientWs, {
      type: 'ready',
      conversationId: conv.id,
      model: modelEntry.displayName,
      liveModel,
      cameraAllowed: session.cameraAllowed,
      permissionPolicy: conv.permissionPolicy,
    });
  });

  upstreamWs.on('message', async (raw) => {
    if (session.closed) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');

    if (type === 'response.created') {
      const resp = msg.response as { id?: unknown } | undefined;
      session.upstreamResponseInProgress = true;
      session.currentResponseId = typeof resp?.id === 'string' ? resp.id : '';
      session.currentAssistantItemId = '';
      session.assistantTranscriptBuf = '';
      return;
    }

    if (type === 'response.output_audio.delta' || type === 'response.audio.delta') {
      session.assistantAudioActive = true;
      session.lastAssistantAudioAt = Date.now();
      if (typeof msg.item_id === 'string' && msg.item_id) {
        session.currentAssistantItemId = msg.item_id;
      }
      if (typeof msg.delta === 'string' && msg.delta) {
        sendClientEvent(clientWs, { type: 'audio', data: msg.delta });
      }
      return;
    }

    if (type === 'response.output_audio.done' || type === 'response.audio.done') {
      session.assistantAudioActive = false;
      session.lastAssistantAudioAt = Date.now();
      return;
    }

    if (type === 'input_audio_buffer.speech_started') {
      // Snapshot any spoken portion so far without blocking remaining deltas for the same response
      persistAssistantTurn(undefined, undefined, false);
      session.assistantAudioActive = false;
      sendClientEvent(clientWs, { type: 'speech_started' });
      return;
    }

    if (type === 'input_audio_buffer.speech_stopped') {
      sendClientEvent(clientWs, { type: 'speech_stopped' });
      return;
    }

    if (type === 'conversation.item.input_audio_transcription.delta') {
      if (typeof msg.stash === 'string' && msg.stash.trim()) {
        sendClientEvent(clientWs, { type: 'user_transcript', text: msg.stash.trim() });
        return;
      }
      const delta = extractRealtimeTranscriptText(msg);
      if (delta) sendClientEvent(clientWs, { type: 'user_transcript', delta });
      return;
    }

    if (type === 'conversation.item.input_audio_transcription.completed') {
      const transcript = extractRealtimeTranscriptText(msg) ?? '';
      const itemId = typeof msg.item_id === 'string' ? msg.item_id : '';
      if (transcript.trim()) {
        sendClientEvent(clientWs, { type: 'user_transcript', text: transcript.trim(), itemId });
        if (!itemId || !session.savedUserItemIds.has(itemId)) {
          if (itemId) session.savedUserItemIds.add(itemId);
          saveVoiceTurnMessage({ session, role: 'user', content: transcript });
        }
      }
      return;
    }

    if (
      type === 'response.output_audio_transcript.delta' ||
      type === 'response.audio_transcript.delta' ||
      type === 'response.output_text.delta' ||
      type === 'response.text.delta'
    ) {
      const itemId = typeof msg.item_id === 'string' && msg.item_id ? msg.item_id : '';
      if (itemId) {
        session.currentAssistantItemId = itemId;
      }
      const delta = extractRealtimeTranscriptText(msg);
      if (delta) {
        const entry = ensureAssistantTurnEntry(itemId || undefined);
        entry.text += delta;
        session.assistantTranscriptBuf = entry.text;
        sendClientEvent(clientWs, { type: 'assistant_transcript', delta });
      }
      return;
    }

    if (
      type === 'response.output_audio_transcript.done' ||
      type === 'response.audio_transcript.done' ||
      type === 'response.output_text.done' ||
      type === 'response.text.done'
    ) {
      const full = extractRealtimeTranscriptText(msg) ?? undefined;
      const itemId = typeof msg.item_id === 'string' ? msg.item_id : '';
      persistAssistantTurn(itemId || undefined, full, false);
      return;
    }

    if (type === 'response.done') {
      session.assistantAudioActive = false;
      session.upstreamResponseInProgress = false;
      const resp = msg.response as { id?: unknown; output?: Array<Record<string, unknown>> } | undefined;
      const audioItem = Array.isArray(resp?.output)
        ? resp.output.find((o) => o.type === 'message')
        : undefined;
      const itemId =
        typeof audioItem?.id === 'string'
          ? audioItem.id
          : typeof resp?.id === 'string'
            ? resp.id
            : '';
      persistAssistantTurn(itemId || undefined, undefined, true);
      session.currentResponseId = '';
      session.currentAssistantItemId = '';
      sendClientEvent(clientWs, { type: 'response_done' });
      flushNextQueuedAgentUpdate(session);
      return;
    }

    if (type === 'response.function_call_arguments.done') {
      const callId = String(msg.call_id || '');
      const fnName = String(msg.name || '');
      let args: Record<string, unknown> = {};
      try {
        if (typeof msg.arguments === 'string' && msg.arguments.trim()) {
          args = JSON.parse(msg.arguments) as Record<string, unknown>;
        }
      } catch {
        // ignore invalid json args
      }

      let toolOutput: Record<string, unknown> = { ok: true };

      if (fnName === 'delegate_to_agent') {
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        if (!prompt) {
          toolOutput = { ok: false, error: 'prompt is required' };
        } else {
          const freshConv = getUserConversation(conv.id, user.id);
          const freshResolved = resolveModelOrAgentForUser(effectiveModelId, user.id, user.role);
          if (!freshConv || !freshResolved) {
            toolOutput = { ok: false, error: 'Conversation or underlying model unavailable' };
          } else {
            const liveSettings = getSiteSettings();
            const effectivePolicy = clampPermissionPolicy(
              liveSettings.liveVoiceAutoApprovePermissions
                ? 'auto-all'
                : (freshConv.permissionPolicy ?? freshResolved.defaultPermissionPolicy),
              freshResolved.maxPermissionPolicy
            );
            session.hasDelegationInFlight = true;
            sendClientEvent(clientWs, {
              type: 'agent_status',
              status: 'delegating',
              prompt,
            });
            await deps.submitPrompt({
              conversationId: conv.id,
              userId: user.id,
              content: prompt,
              modelEntryId: freshResolved.agent
                ? freshResolved.agent.id
                : freshResolved.modelEntry.id,
              permissionPolicy: effectivePolicy,
              thinkingLevel:
                freshConv.thinkingLevel ?? freshResolved.modelEntry.defaultThinkingLevel ?? null,
            });
            toolOutput = {
              ok: true,
              status: 'started',
              model: freshResolved.modelEntry.displayName,
              note: 'Task is running now. You will receive an [Agent update] when it finishes.',
            };
          }
        }
      } else if (fnName === 'get_agent_status') {
        const running = session.deps.isRunning?.(conv.id) ?? session.hasDelegationInFlight;
        const msgs = listUserMessages(conv.id, user.id);
        const latestAssistant = [...msgs]
          .reverse()
          .find((m) => m.role === 'assistant' && !m.id.startsWith('msg_lv_'));
        const activeForwards = listUserPortForwards(user.id, conv.id)
          .filter((f) => f.status === 'active')
          .map((f) => ({
            label: f.label,
            port: f.containerPort,
            url: `${resolvePublicBaseUrl(conv.id)}${f.publicAccess ? `/p/${f.id}/` : `/p/${f.id}/?token=${f.shareToken}`}`,
          }));
        const summary = latestAssistant
          ? extractSpeakableMessageText(latestAssistant).slice(0, 1200) ||
            (latestAssistant.error ? `Error: ${latestAssistant.error}` : '')
          : '';
        toolOutput = {
          ok: true,
          running,
          status: running ? 'running' : latestAssistant?.isStreaming ? 'streaming' : 'completed',
          stopReason: latestAssistant?.stopReason ?? null,
          error: latestAssistant?.error ?? null,
          toolCallCount: latestAssistant?.toolCalls?.length ?? 0,
          summary,
          exposedWebsites: activeForwards,
        };
      } else if (fnName === 'stop_agent_task') {
        await deps.stopPrompt(conv.id);
        session.hasDelegationInFlight = false;
        sendClientEvent(clientWs, { type: 'agent_status', status: 'idle' });
        toolOutput = { ok: true, status: 'stopped' };
      } else if (fnName === 'resolve_permission') {
        const decision = args.decision === 'deny' ? 'deny' : 'allow';
        const reqIdArg = typeof args.requestId === 'string' ? args.requestId : '';
        const targetPerm =
          (reqIdArg && session.pendingPermissions.get(reqIdArg)) ||
          Array.from(session.pendingPermissions.values())[0];
        if (!targetPerm) {
          toolOutput = { ok: false, error: 'No pending permission request found.' };
        } else {
          const picked = pickPermissionOptionId(targetPerm, decision);
          deps.resolvePermission(
            conv.id,
            targetPerm.requestId,
            picked.optionId,
            picked.cancelled
          );
          session.pendingPermissions.delete(targetPerm.requestId);
          toolOutput = {
            ok: true,
            requestId: targetPerm.requestId,
            decision,
          };
        }
      } else {
        toolOutput = { ok: false, error: `Unknown tool: ${fnName}` };
      }

      if (callId) {
        sendUpstreamEvent(session, {
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: callId,
            output: JSON.stringify(toolOutput),
          },
        });
        sendUpstreamEvent(session, { type: 'response.create' });
      }
      return;
    }

    if (type === 'error') {
      session.upstreamResponseInProgress = false;
      const errObj = msg.error as { message?: string; code?: string } | undefined;
      const errMsg = errObj?.message || 'Realtime provider error';
      if (/input_audio_transcription/i.test(errMsg) && !retriedWithoutInputTranscription) {
        retriedWithoutInputTranscription = true;
        configureUpstreamSession(false);
        return;
      }
      const isNonFatalWarning =
        /session is still open|not active|no active response/i.test(errMsg) ||
        errObj?.code === 'response_cancel_not_active';
      sendClientEvent(clientWs, {
        type: 'error',
        fatal: !isNonFatalWarning,
        error: errMsg,
      });
      flushNextQueuedAgentUpdate(session);
    }
  });

  upstreamWs.on('unexpected-response', (_req, res) => {
    if (session.closed) return;
    sendClientEvent(clientWs, {
      type: 'error',
      error: `Live Voice upstream HTTP ${res.statusCode ?? 502}: ${res.statusMessage || 'Rejected'}`,
    });
    closeSession(conv.id);
  });

  upstreamWs.on('error', (err) => {
    if (session.closed) return;
    sendClientEvent(clientWs, {
      type: 'error',
      error: err.message || 'Live Voice upstream connection failed',
    });
    closeSession(conv.id);
  });

  upstreamWs.on('close', () => {
    closeSession(conv.id);
  });

  clientWs.on('message', (raw) => {
    if (session.closed || !session.upstreamReady) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type || '');
    if (type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
      sendUpstreamEvent(session, { type: 'input_audio_buffer.append', audio: msg.data });
    } else if (type === 'commit') {
      sendUpstreamEvent(session, { type: 'input_audio_buffer.commit' });
      sendUpstreamEvent(session, { type: 'response.create' });
    } else if (type === 'interrupt') {
      sendUpstreamEvent(session, { type: 'response.cancel' });
    } else if (type === 'image' && typeof msg.dataUrl === 'string') {
      if (!session.cameraAllowed || !getSiteSettings().liveVoiceCameraEnabled) {
        return;
      }
      const dataUrl = msg.dataUrl.trim();
      if (
        dataUrl.length > 700_000 ||
        !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)
      ) {
        return;
      }
      const now = Date.now();
      if (now - session.lastImageSentAt < 750) {
        return;
      }
      session.lastImageSentAt = now;
      sendUpstreamEvent(session, {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_image', image_url: dataUrl }],
        },
      });
    } else if (type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
      const text = msg.text.trim();
      saveVoiceTurnMessage({ session, role: 'user', content: text });
      sendUpstreamEvent(session, {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text }],
        },
      });
      sendUpstreamEvent(session, { type: 'response.create' });
    }
  });

  clientWs.on('close', () => {
    closeSession(conv.id);
  });
  clientWs.on('error', () => {
    closeSession(conv.id);
  });
}
