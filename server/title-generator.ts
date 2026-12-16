import { spawn } from 'node:child_process';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';
import type { ModelEntry, ProviderAccount, ProviderConfig, WsServerMessage } from '../shared/types.js';
import {
  getModelEntry,
  getProvider,
  getSiteSettings,
  getUserConversation,
  updateConversation,
} from './db.js';
import { selectActiveAccount, selectActiveAccountForModel } from './account-rotator.js';
import {
  buildIsolatedAccountEnv,
  resolveAccountHomeDir,
  resolveProviderCommandForHost,
} from './acp-auth.js';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;

export function sanitizeGeneratedTitle(raw: string, fallback: string): string {
  let s = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^(title|chat title|subject)\s*:\s*/i, '')
    .replace(/[*_`#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/^["'“”‘’]+|["'“”‘’.!?:;]+$/g, '').trim();
  if (s.length < 2) {
    const cleanFallback = fallback.replace(/\s+/g, ' ').trim();
    return cleanFallback.slice(0, 56) || 'New chat';
  }
  if (s.length > 56) {
    const cut = s.slice(0, 56);
    const lastSpace = cut.lastIndexOf(' ');
    s = (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim();
  }
  return s;
}

export function buildTitleGenerationPrompt(userText: string, assistantText: string): string {
  const u = userText.trim().slice(0, 500);
  const a = assistantText.trim().slice(0, 500);
  return [
    'Summarize this conversation into a concise, descriptive 3 to 6 word chat title.',
    'Return ONLY the plain title text. Do not include quotes, markdown, numbering, or trailing punctuation.',
    '',
    `User: ${u}`,
    a ? `Assistant: ${a}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function callHttpTitle(
  provider: ProviderConfig,
  account: ProviderAccount | null,
  rawModelId: string,
  prompt: string
): Promise<string | null> {
  const fmt = account?.apiFormat || (provider.kind === 'anthropic' ? 'anthropic' : 'openai-compatible');
  const rawBase = (account?.baseUrl || provider.baseUrl || '').trim().replace(/\/$/, '');
  const apiKey = account?.apiKey || '';
  const isOpenCodeEndpoint = /^https:\/\/([^/]+\.)?opencode\.ai(\/|$)/i.test(rawBase);

  if (fmt === 'anthropic') {
    const base = rawBase || 'https://api.anthropic.com';
    const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    };
    if (isOpenCodeEndpoint) headers['x-opencode-session'] = `title-${Date.now()}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: rawModelId,
        max_tokens: 40,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    return json.content?.map((c) => c.text || '').join('') || null;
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
        generationConfig: { maxOutputTokens: 40, temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || null;
  }

  const base = rawBase || 'https://api.openai.com/v1';
  const endpoint = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (isOpenCodeEndpoint) headers['x-opencode-session'] = `title-${Date.now()}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: rawModelId,
      max_tokens: 40,
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return json.choices?.[0]?.message?.content || null;
}

async function callAcpTitle(
  provider: ProviderConfig,
  modelId: string,
  account: ProviderAccount | null,
  prompt: string
): Promise<string | null> {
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
    const app = client({ name: 'Ensemble Title Generator' })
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
        clientInfo: { name: 'ensemble', title: 'Ensemble Title Generator', version: '0.3.0' },
        clientCapabilities: {},
      });

      const sess = await ctx.request(AGENT_METHODS.session_new, {
        cwd,
        mcpServers: [],
      });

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
      return text;
    });

    return await Promise.race([
      spawnErr,
      run,
      new Promise<null>((res) => setTimeout(() => res(null), 15_000)),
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

export async function maybeGenerateConversationTitle(params: {
  conversationId: string;
  userId: string;
  expectedProvisionalTitle: string;
  chatProvider: ProviderConfig;
  chatModelEntry: ModelEntry;
  userText: string;
  assistantText: string;
  broadcast: BroadcastFn;
}): Promise<string | null> {
  const settings = getSiteSettings();
  if (!settings.titleGenerationEnabled) return null;
  if (!params.assistantText.trim()) return null;

  const existing = getUserConversation(params.conversationId, params.userId);
  if (!existing) return null;
  if (existing.title !== params.expectedProvisionalTitle && existing.title !== 'New chat') {
    return null;
  }

  let targetModel = params.chatModelEntry;
  let targetProvider = params.chatProvider;
  if (settings.titleGenerationModelId) {
    const chosenModel = getModelEntry(settings.titleGenerationModelId);
    const chosenProvider = chosenModel ? getProvider(chosenModel.providerId) : null;
    if (chosenModel && chosenProvider && chosenModel.enabled && chosenProvider.enabled) {
      targetModel = chosenModel;
      targetProvider = chosenProvider;
    }
  }

  const prompt = buildTitleGenerationPrompt(params.userText, params.assistantText);
  let generatedRaw: string | null = null;

  try {
    if (targetProvider.id === 'ensemble-sandbox') {
      const account = selectActiveAccountForModel(targetProvider.id, targetModel);
      if (account && (account.baseUrl || account.hasApiKey)) {
        generatedRaw = await callHttpTitle(targetProvider, account, targetModel.rawModelId, prompt);
      }
    } else if (targetProvider.kind !== 'acp') {
      const account = selectActiveAccount(targetProvider.id);
      generatedRaw = await callHttpTitle(targetProvider, account, targetModel.rawModelId, prompt);
    } else {
      const account = selectActiveAccount(targetProvider.id);
      generatedRaw = await callAcpTitle(targetProvider, targetModel.rawModelId, account, prompt);
    }
  } catch {
    generatedRaw = null;
  }

  if (!generatedRaw) return null;

  const cleanTitle = sanitizeGeneratedTitle(generatedRaw, params.expectedProvisionalTitle);
  const latest = getUserConversation(params.conversationId, params.userId);
  if (!latest || (latest.title !== params.expectedProvisionalTitle && latest.title !== 'New chat')) {
    return null;
  }
  if (cleanTitle === latest.title) return null;

  const updated = updateConversation(params.conversationId, params.userId, { title: cleanTitle });
  if (updated) {
    params.broadcast(params.conversationId, {
      type: 'conversation_updated',
      conversation: updated,
    });
    return updated.title;
  }
  return null;
}
