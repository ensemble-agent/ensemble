import { spawn } from 'node:child_process';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';
import type {
  ChatMessage,
  ContextBreakdownSegment,
  Conversation,
  ConversationContextUsage,
  ModelEntry,
  ProviderAccount,
  ProviderConfig,
  UserRole,
  WsServerMessage,
} from '../shared/types.js';
import {
  buildIsolatedAccountEnv,
  resolveAccountHomeDir,
  resolveProviderCommandForHost,
} from './acp-auth.js';
import { selectActiveAccount, selectActiveAccountForModel } from './account-rotator.js';
import {
  buildAgentContextAddon,
  buildProjectContextAddon,
  buildSkillsContextAddon,
} from './agent-runtime.js';
import { estimateAttachmentTokens } from './attachments.js';
import { resolveActiveCustomMcpServerIds } from './custom-mcp.js';
import {
  getMcpServer,
  getSiteSettings,
  getUserConversation,
  listUserMessages,
  resolveModelOrAgentForUser,
  updateConversation,
} from './db.js';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;

interface RuntimeUsageRecord {
  usedTokens: number;
  contextWindowTokens?: number | null;
  modelEntryId?: string | null;
  source?: 'usage_update' | 'prompt_result';
  updatedAt: number;
}

const runtimeUsageByConv = new Map<string, RuntimeUsageRecord>();
const compactingConversations = new Set<string>();

export function estimateTokensFromText(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function isConversationCompacting(conversationId: string): boolean {
  return compactingConversations.has(conversationId);
}

export function recordRuntimeContextUsage(
  conversationId: string,
  usage: {
    usedTokens?: number | null;
    contextWindowTokens?: number | null;
    modelEntryId?: string | null;
    source?: 'usage_update' | 'prompt_result';
  }
): void {
  const used =
    typeof usage.usedTokens === 'number' && Number.isFinite(usage.usedTokens) && usage.usedTokens >= 0
      ? Math.round(usage.usedTokens)
      : null;
  const win =
    typeof usage.contextWindowTokens === 'number' &&
    Number.isFinite(usage.contextWindowTokens) &&
    usage.contextWindowTokens > 0
      ? Math.round(usage.contextWindowTokens)
      : null;
  if (used === null && win === null) return;
  const prev = runtimeUsageByConv.get(conversationId);
  const now = Date.now();
  const nextModelId =
    usage.modelEntryId !== undefined ? usage.modelEntryId : prev?.modelEntryId ?? null;
  const modelChanged = Boolean(
    usage.modelEntryId && prev?.modelEntryId && prev.modelEntryId !== usage.modelEntryId
  );
  // If we just received a live usage_update from ACP for the same model within the last 10s,
  // avoid letting a partial prompt_result usage snapshot downgrade/jump the counter.
  const keepFreshUsageUpdate =
    !modelChanged &&
    usage.source === 'prompt_result' &&
    prev?.source === 'usage_update' &&
    now - prev.updatedAt < 10_000 &&
    prev.usedTokens > 0;
  runtimeUsageByConv.set(conversationId, {
    usedTokens: keepFreshUsageUpdate
      ? prev!.usedTokens
      : used ?? (modelChanged ? 0 : prev?.usedTokens ?? 0),
    contextWindowTokens: win ?? (modelChanged ? null : prev?.contextWindowTokens ?? null),
    modelEntryId: nextModelId,
    source: keepFreshUsageUpdate ? prev!.source : usage.source ?? prev?.source,
    updatedAt: now,
  });
}

export function clearRuntimeContextUsage(conversationId: string): void {
  runtimeUsageByConv.delete(conversationId);
}

export function resolveContextWindowTokens(params: {
  modelEntry?: ModelEntry | null;
  provider?: ProviderConfig | null;
  runtimeContextWindow?: number | null;
}): number {
  if (
    params.modelEntry?.contextWindowTokens &&
    Number.isFinite(params.modelEntry.contextWindowTokens) &&
    params.modelEntry.contextWindowTokens > 0
  ) {
    return Math.round(params.modelEntry.contextWindowTokens);
  }
  if (
    params.provider?.contextWindowTokens &&
    Number.isFinite(params.provider.contextWindowTokens) &&
    params.provider.contextWindowTokens > 0
  ) {
    return Math.round(params.provider.contextWindowTokens);
  }
  if (
    params.runtimeContextWindow &&
    Number.isFinite(params.runtimeContextWindow) &&
    params.runtimeContextWindow > 0
  ) {
    return Math.round(params.runtimeContextWindow);
  }
  return getSiteSettings().defaultContextWindowTokens;
}

function estimateMcpToolsTokens(params: {
  userId: string;
  userRole: UserRole;
  explicitAgentServerIds: string[] | null;
  explicitConversationServerIds: string[] | null;
  allowBuiltInEnsembleMcp: boolean;
}): number {
  const settings = getSiteSettings();
  let tokens = 0;
  if (settings.ensembleMcpEnabled && params.allowBuiltInEnsembleMcp) {
    tokens += 320;
  }
  const serverIds = resolveActiveCustomMcpServerIds({
    userId: params.userId,
    userRole: params.userRole,
    explicitAgentServerIds: params.explicitAgentServerIds,
    explicitConversationServerIds: params.explicitConversationServerIds,
  });
  for (const id of serverIds) {
    const srv = getMcpServer(id, false);
    if (!srv) continue;
    if (srv.lastTools && srv.lastTools.length > 0) {
      tokens += Math.max(120, Math.ceil(JSON.stringify(srv.lastTools).length / 3.5));
    } else {
      tokens += 350;
    }
  }
  return tokens;
}

export function computeConversationContextUsage(params: {
  conversationId?: string | null;
  userId: string;
  userRole: UserRole;
  modelEntryId?: string | null;
  projectId?: string | null;
  mcpServerIds?: string[] | null;
  draftText?: string;
}): ConversationContextUsage {
  const settings = getSiteSettings();
  const conv = params.conversationId
    ? getUserConversation(params.conversationId, params.userId)
    : null;
  const effectiveModelId =
    params.modelEntryId?.trim() || conv?.modelEntryId || 'model-ensemble-sandbox-pro';
  const resolved = resolveModelOrAgentForUser(effectiveModelId, params.userId, params.userRole);
  const modelEntry = resolved?.modelEntry ?? null;
  const provider = resolved?.provider ?? null;
  const agent = resolved?.agent ?? null;

  const rawRuntimeRec = conv ? runtimeUsageByConv.get(conv.id) ?? null : null;
  // Ignore stale runtime usage reported for a different model/provider.
  const runtimeRec =
    rawRuntimeRec &&
    (!rawRuntimeRec.modelEntryId || rawRuntimeRec.modelEntryId === effectiveModelId)
      ? rawRuntimeRec
      : null;
  const contextWindowTokens = resolveContextWindowTokens({
    modelEntry,
    provider,
    runtimeContextWindow: runtimeRec?.contextWindowTokens ?? null,
  });

  const effectiveProjectId =
    params.projectId !== undefined ? params.projectId : conv?.projectId ?? null;
  const effectiveMcpOverride =
    params.mcpServerIds !== undefined ? params.mcpServerIds : conv?.mcpServerIds ?? null;

  const systemParts: string[] = [];
  if (modelEntry?.systemPrompt?.trim()) systemParts.push(modelEntry.systemPrompt.trim());
  if (provider?.id !== 'ensemble-sandbox') {
    systemParts.push(
      'Important workspace rule: The only files the user can access, preview, open, or see embedded in chat are inside the workspace directory (/workspace).'
    );
  }
  if (agent) {
    systemParts.push(buildAgentContextAddon({ agent, workspaceCwd: '/workspace' }));
  }
  systemParts.push(
    buildSkillsContextAddon({
      userId: params.userId,
      userRole: params.userRole,
      workspaceCwd: '/workspace',
    })
  );
  if (effectiveProjectId) {
    systemParts.push(
      buildProjectContextAddon({
        userId: params.userId,
        projectId: effectiveProjectId,
        workspaceCwd: '/workspace',
      })
    );
  }
  const systemTokens = estimateTokensFromText(systemParts.filter(Boolean).join('\n\n'));

  const allowBuiltInEnsembleMcp =
    !agent ||
    agent.enabledTools.ports ||
    agent.enabledTools.artifacts ||
    agent.enabledTools.web ||
    agent.enabledTools.browser;
  const toolsTokens = estimateMcpToolsTokens({
    userId: params.userId,
    userRole: params.userRole,
    explicitAgentServerIds: agent?.enabledTools.mcpServerIds ?? null,
    explicitConversationServerIds: effectiveMcpOverride,
    allowBuiltInEnsembleMcp,
  });

  const compactedTokens = conv?.compactionSummary
    ? estimateTokensFromText(conv.compactionSummary) + 24
    : 0;

  let messagesTokens = estimateTokensFromText(params.draftText ?? '');
  let toolOutputsTokens = 0;
  let uncompactedCompletedCount = 0;

  if (conv) {
    const compactedBefore = conv.compactedBeforeAt ?? 0;
    const allMessages = listUserMessages(conv.id, params.userId);
    for (const m of allMessages) {
      if (m.createdAt <= compactedBefore) continue;
      if (!m.isStreaming) uncompactedCompletedCount += 1;
      messagesTokens +=
        estimateTokensFromText(m.content) +
        estimateTokensFromText(m.thought) +
        estimateAttachmentTokens(m.attachments) +
        8;

      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          if (tc.rawInput !== undefined) {
            toolOutputsTokens += estimateTokensFromText(
              typeof tc.rawInput === 'string' ? tc.rawInput : JSON.stringify(tc.rawInput)
            );
          }
          if (tc.rawOutput !== undefined) {
            toolOutputsTokens += estimateTokensFromText(
              typeof tc.rawOutput === 'string' ? tc.rawOutput : JSON.stringify(tc.rawOutput)
            );
          }
          if (tc.content && tc.content.length > 0) {
            for (const part of tc.content) {
              toolOutputsTokens += estimateTokensFromText(part.text);
              toolOutputsTokens += estimateTokensFromText(part.oldText);
              toolOutputsTokens += estimateTokensFromText(part.newText);
            }
          }
        }
      }
      if (m.plan && m.plan.length > 0) {
        toolOutputsTokens += estimateTokensFromText(JSON.stringify(m.plan));
      }
    }
  }

  const draftTokens = estimateTokensFromText(params.draftText ?? '');
  const localSum =
    systemTokens + toolsTokens + compactedTokens + messagesTokens + toolOutputsTokens;
  const localWithoutDraft = Math.max(0, localSum - draftTokens);
  const hasRuntimeUsed = Boolean(runtimeRec && runtimeRec.usedTokens > 0);

  let usedTokens: number;
  let effectiveSystemTokens = systemTokens;
  let effectiveToolsTokens = toolsTokens;
  let effectiveCompactedTokens = compactedTokens;
  let effectiveMessagesTokens = messagesTokens;
  let effectiveToolOutputsTokens = toolOutputsTokens;
  let harnessTokens = 0;

  if (hasRuntimeUsed && runtimeRec) {
    // Treat the harness/ACP reading as authoritative so switching between
    // estimated and real token counts doesn't wildly jump between max(local, runtime)
    // and the true context occupancy.
    const authoritativeBase = runtimeRec.usedTokens;
    usedTokens = authoritativeBase + draftTokens;
    if (authoritativeBase >= localWithoutDraft) {
      harnessTokens = authoritativeBase - localWithoutDraft;
    } else if (localWithoutDraft > 0) {
      const scale = authoritativeBase / localWithoutDraft;
      effectiveSystemTokens = Math.round(systemTokens * scale);
      effectiveToolsTokens = Math.round(toolsTokens * scale);
      effectiveCompactedTokens = Math.round(compactedTokens * scale);
      effectiveToolOutputsTokens = Math.round(toolOutputsTokens * scale);
      effectiveMessagesTokens = Math.max(
        draftTokens,
        usedTokens -
          (effectiveSystemTokens +
            effectiveToolsTokens +
            effectiveCompactedTokens +
            effectiveToolOutputsTokens)
      );
    }
  } else {
    usedTokens = localSum;
  }

  const rawSegments: Array<{
    key: ContextBreakdownSegment['key'];
    label: string;
    tokens: number;
  }> = [
    { key: 'system', label: 'System & Instructions', tokens: effectiveSystemTokens },
    { key: 'tools', label: 'MCP & Tools', tokens: effectiveToolsTokens },
    { key: 'compacted', label: 'Compacted Summary', tokens: effectiveCompactedTokens },
    { key: 'messages', label: 'Messages', tokens: effectiveMessagesTokens },
    { key: 'tool_outputs', label: 'Tool Calls & Outputs', tokens: effectiveToolOutputsTokens },
    { key: 'harness', label: 'Harness & Session', tokens: harnessTokens },
  ];

  const segments: ContextBreakdownSegment[] = rawSegments
    .filter((s) => s.tokens > 0)
    .map((s) => ({
      ...s,
      percent: Math.round((s.tokens / contextWindowTokens) * 1000) / 10,
    }));

  const usedPercent = Math.round((usedTokens / contextWindowTokens) * 1000) / 10;

  return {
    usedTokens,
    contextWindowTokens,
    usedPercent,
    thresholdPercent: settings.autoCompactThresholdPercent,
    source: hasRuntimeUsed ? 'harness' : 'estimated',
    compactedCount: conv?.compactedCount ?? 0,
    lastCompactedAt: conv?.lastCompactedAt ?? null,
    canCompact: Boolean(conv && uncompactedCompletedCount >= 2),
    isCompacting: conv ? compactingConversations.has(conv.id) : false,
    segments,
  };
}

export function buildExtractiveCompactionSummary(
  priorSummary: string | null | undefined,
  messages: ChatMessage[]
): string {
  const sections: string[] = [];
  if (priorSummary?.trim()) {
    sections.push(`Earlier summary:\n${priorSummary.trim().slice(0, 1400)}`);
  }

  const keyPoints: string[] = [];
  const toolFiles = new Set<string>();

  for (const m of messages) {
    const cleanText = m.content.replace(/\s+/g, ' ').trim();
    if (cleanText) {
      const prefix = m.role === 'user' ? 'User' : 'Assistant';
      const limit = m.role === 'user' ? 240 : 280;
      const snippet = cleanText.length > limit ? `${cleanText.slice(0, limit)}...` : cleanText;
      keyPoints.push(`- ${prefix}: ${snippet}`);
    }
    if (m.toolCalls && m.toolCalls.length > 0) {
      for (const tc of m.toolCalls) {
        for (const loc of tc.locations ?? []) {
          if (loc.path) toolFiles.add(loc.path);
        }
      }
    }
  }

  const trimmedPoints = keyPoints.slice(-16);
  if (trimmedPoints.length > 0) {
    sections.push(`Key exchanges:\n${trimmedPoints.join('\n')}`);
  }
  if (toolFiles.size > 0) {
    sections.push(`Referenced files:\n${Array.from(toolFiles).slice(0, 20).join(', ')}`);
  }

  return sections.join('\n\n').slice(0, 3600);
}

async function callHttpCompact(
  provider: ProviderConfig,
  account: ProviderAccount | null,
  rawModelId: string,
  prompt: string
): Promise<string | null> {
  const fmt =
    account?.apiFormat || (provider.kind === 'anthropic' ? 'anthropic' : 'openai-compatible');
  const rawBase = (account?.baseUrl || provider.baseUrl || '').trim().replace(/\/$/, '');
  const apiKey = account?.apiKey || '';
  if (!rawBase && provider.id === 'ensemble-sandbox' && !apiKey) return null;

  if (fmt === 'anthropic') {
    const base = rawBase || 'https://api.anthropic.com';
    const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: rawModelId,
        max_tokens: 700,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(18_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { content?: Array<{ text?: string }> };
    return json.content?.map((c) => c.text || '').join('').trim() || null;
  }

  if (fmt === 'gemini') {
    const base = rawBase || 'https://generativelanguage.googleapis.com';
    const endpoint = base.includes('/v1beta')
      ? `${base}/models/${encodeURIComponent(rawModelId)}:generateContent`
      : `${base}/v1beta/models/${encodeURIComponent(rawModelId)}:generateContent`;
    const url = apiKey ? `${endpoint}?key=${encodeURIComponent(apiKey)}` : endpoint;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 700, temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(18_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || null;
  }

  const base = rawBase || 'https://api.openai.com/v1';
  const endpoint = base.endsWith('/v1')
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: rawModelId,
      max_tokens: 700,
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(18_000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return json.choices?.[0]?.message?.content?.trim() || null;
}

async function callAcpCompact(
  provider: ProviderConfig,
  modelId: string,
  account: ProviderAccount | null,
  prompt: string
): Promise<string | null> {
  if (provider.id === 'ensemble-sandbox') return null;
  const { command, args } = resolveProviderCommandForHost(provider);
  const env = account ? buildIsolatedAccountEnv(account) : process.env;
  const cwd = account ? resolveAccountHomeDir(account) : process.cwd();
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  const spawnErr = new Promise<never>((_res, rej) => {
    child.on('error', rej);
  });

  try {
    const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
    let text = '';
    const app = client({ name: 'Ensemble Context Compactor' })
      .onNotification(CLIENT_METHODS.session_update, async ({ params: notif }) => {
        const update = notif.update as SessionUpdate;
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          text += update.content.text;
        }
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async () => {
        return { outcome: { outcome: 'cancelled' } };
      });

    const run = app.connectWith(stream, async (ctx) => {
      await ctx.request(AGENT_METHODS.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'ensemble', title: 'Ensemble Context Compactor', version: '0.3.0' },
        clientCapabilities: {},
      });
      const sess = await ctx.request(AGENT_METHODS.session_new, { cwd, mcpServers: [] });
      const sessionId = (sess as { sessionId?: string }).sessionId;
      if (!sessionId) return null;
      await ctx
        .request(AGENT_METHODS.session_set_config_option, {
          sessionId,
          configId: 'model',
          value: modelId,
        })
        .catch(() => {});
      await ctx.request(AGENT_METHODS.session_prompt, {
        sessionId,
        prompt: [{ type: 'text', text: prompt }],
      });
      return text.trim() || null;
    });

    return await Promise.race([
      spawnErr,
      run,
      new Promise<null>((res) => setTimeout(() => res(null), 18_000)),
    ]);
  } catch {
    return null;
  } finally {
    try {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (!child.killed && child.exitCode === null) child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

async function generateCompactionSummary(params: {
  provider: ProviderConfig | null;
  modelEntry: ModelEntry | null;
  priorSummary: string | null | undefined;
  messages: ChatMessage[];
}): Promise<string> {
  const fallback = buildExtractiveCompactionSummary(params.priorSummary, params.messages);
  if (!params.provider || !params.modelEntry) return fallback;

  const transcriptLines: string[] = [];
  if (params.priorSummary?.trim()) {
    transcriptLines.push(`[Previous Summary]\n${params.priorSummary.trim().slice(0, 2500)}`);
  }
  let charBudget = 18_000;
  for (const m of params.messages) {
    const body = m.content.trim().slice(0, 2400);
    const toolNote =
      m.toolCalls && m.toolCalls.length > 0
        ? ` [Tools: ${m.toolCalls.map((t) => t.title).slice(0, 6).join(', ')}]`
        : '';
    const line = `${m.role === 'user' ? 'User' : 'Assistant'}: ${body}${toolNote}`;
    if (line.length > charBudget && transcriptLines.length > 0) break;
    charBudget -= line.length;
    transcriptLines.push(line);
  }

  const prompt = [
    'Summarize the following conversation history concisely so an AI assistant can seamlessly continue the work.',
    'Preserve: (1) user goals & constraints, (2) key decisions & solutions, (3) exact file paths, commands, APIs, and errors encountered, (4) remaining next steps.',
    'Return ONLY the structured plain-text/markdown summary (under 400 words).',
    '',
    transcriptLines.join('\n\n'),
  ].join('\n');

  try {
    let generated: string | null = null;
    if (params.provider.id === 'ensemble-sandbox') {
      const account = selectActiveAccountForModel(params.provider.id, params.modelEntry);
      if (account && (account.apiKey || account.baseUrl)) {
        generated = await callHttpCompact(
          params.provider,
          account,
          params.modelEntry.rawModelId,
          prompt
        );
      }
    } else if (params.provider.kind === 'acp') {
      const account = selectActiveAccountForModel(params.provider.id, params.modelEntry);
      generated = await callAcpCompact(
        params.provider,
        params.modelEntry.rawModelId,
        account,
        prompt
      );
    } else {
      const account = selectActiveAccount(params.provider.id);
      if (account || params.provider.baseUrl) {
        generated = await callHttpCompact(
          params.provider,
          account,
          params.modelEntry.rawModelId,
          prompt
        );
      }
    }
    if (generated && generated.length >= 20) {
      return generated.slice(0, 4000);
    }
  } catch {
    // Fall back to extractive summary
  }
  return fallback;
}

export interface CompactResult {
  compacted: boolean;
  conversation: Conversation;
  usage: ConversationContextUsage;
}

export async function compactConversationContext(params: {
  conversationId: string;
  userId: string;
  userRole: UserRole;
  resetSession: (conversationId: string, userId: string) => Promise<void>;
  broadcast: BroadcastFn;
  force?: boolean;
}): Promise<CompactResult | null> {
  const conv = getUserConversation(params.conversationId, params.userId);
  if (!conv) return null;

  if (compactingConversations.has(conv.id)) {
    const curUsage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: params.userId,
      userRole: params.userRole,
    });
    return { compacted: false, conversation: conv, usage: curUsage };
  }

  const compactedBefore = conv.compactedBeforeAt ?? 0;
  const uncompacted = listUserMessages(conv.id, params.userId).filter(
    (m) => !m.isStreaming && m.createdAt > compactedBefore
  );

  if (uncompacted.length === 0 || (!params.force && uncompacted.length < 2)) {
    const curUsage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: params.userId,
      userRole: params.userRole,
    });
    return { compacted: false, conversation: conv, usage: curUsage };
  }

  compactingConversations.add(conv.id);
  const startingUsage = computeConversationContextUsage({
    conversationId: conv.id,
    userId: params.userId,
    userRole: params.userRole,
  });
  params.broadcast(conv.id, {
    type: 'context_usage',
    conversationId: conv.id,
    usage: { ...startingUsage, isCompacting: true },
  });

  try {
    const resolved = resolveModelOrAgentForUser(conv.modelEntryId, params.userId, params.userRole);
    const summary = await generateCompactionSummary({
      provider: resolved?.provider ?? null,
      modelEntry: resolved?.modelEntry ?? null,
      priorSummary: conv.compactionSummary,
      messages: uncompacted,
    });

    const lastCompactedAt = Date.now();
    const newestMsgTs = uncompacted[uncompacted.length - 1].createdAt;
    const updated =
      updateConversation(conv.id, params.userId, {
        compactionSummary: summary,
        compactedBeforeAt: newestMsgTs,
        compactedCount: (conv.compactedCount ?? 0) + 1,
        lastCompactedAt,
        acpSessionId: null,
      }) ?? conv;

    clearRuntimeContextUsage(conv.id);
    await params.resetSession(conv.id, params.userId);
    compactingConversations.delete(conv.id);
    params.broadcast(conv.id, { type: 'conversation_updated', conversation: updated });

    const finalUsage: ConversationContextUsage = {
      ...computeConversationContextUsage({
        conversationId: conv.id,
        userId: params.userId,
        userRole: params.userRole,
      }),
      isCompacting: false,
    };
    params.broadcast(conv.id, {
      type: 'context_usage',
      conversationId: conv.id,
      usage: finalUsage,
    });

    return { compacted: true, conversation: updated, usage: finalUsage };
  } catch (err) {
    compactingConversations.delete(conv.id);
    const fallbackUsage: ConversationContextUsage = {
      ...computeConversationContextUsage({
        conversationId: conv.id,
        userId: params.userId,
        userRole: params.userRole,
      }),
      isCompacting: false,
    };
    params.broadcast(conv.id, {
      type: 'context_usage',
      conversationId: conv.id,
      usage: fallbackUsage,
    });
    throw err;
  } finally {
    compactingConversations.delete(conv.id);
  }
}

export async function maybeAutoCompactConversation(params: {
  conversationId: string;
  userId: string;
  userRole: UserRole;
  resetSession: (conversationId: string, userId: string) => Promise<void>;
  broadcast: BroadcastFn;
}): Promise<CompactResult | null> {
  const settings = getSiteSettings();
  const usage = computeConversationContextUsage({
    conversationId: params.conversationId,
    userId: params.userId,
    userRole: params.userRole,
  });
  params.broadcast(params.conversationId, {
    type: 'context_usage',
    conversationId: params.conversationId,
    usage,
  });

  if (!settings.autoCompactEnabled) return null;
  if (usage.usedPercent < settings.autoCompactThresholdPercent) return null;
  if (!usage.canCompact) return null;

  return compactConversationContext({
    conversationId: params.conversationId,
    userId: params.userId,
    userRole: params.userRole,
    resetSession: params.resetSession,
    broadcast: params.broadcast,
    force: false,
  });
}
