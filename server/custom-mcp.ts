import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Request, Response } from 'express';
import type { McpOAuthFlowState, McpToolSummary, UserRole } from '../shared/types.js';
import { verifyMcpSessionToken } from './auth.js';
import {
  canUserAccessMcpServer,
  getMcpServer,
  getSiteSettings,
  getUserById,
  getUserConversation,
  getUserMcpCredential,
  getUserWorkspaceDir,
  isUserMcpInstalled,
  listAllMcpServers,
  listUserInstalledMcpServerIds,
  listUserPersonalMcpServers,
  resolveModelOrAgentForUser,
  updateMcpServerProbeStatus,
  upsertMcpServer,
  upsertUserMcpCredential,
  type DecryptedMcpOAuthConfig,
  type StoredUserMcpCreds,
} from './db.js';
import { buildSafeBaseProcessEnv } from './acp-auth.js';
import { recordMcpToolExecution } from './mcp-tool-history.js';

interface StdioRpcPending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveStdioMcpProcess {
  key: string;
  conversationId: string;
  serverId: string;
  proc: ChildProcessWithoutNullStreams;
  initialized: boolean;
  serverInfo?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  pending: Map<number, StdioRpcPending>;
  nextId: number;
  buffer: string;
  stderr: string;
  initPromise?: Promise<void>;
}

interface InternalOAuthFlow extends McpOAuthFlowState {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
}

interface SseRpcPending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveSseMcpClient {
  key: string;
  conversationId: string;
  messageEndpoint: string;
  abortController: AbortController;
  pending: Map<string, SseRpcPending>;
}

const activeStdioProcs = new Map<string, ActiveStdioMcpProcess>();
const httpMcpSessionIds = new Map<string, string>(); // key: `${convId}:${serverId}` -> upstream Mcp-Session-Id
const initializedHttpSessions = new Set<string>(); // key: `${convId}:${serverId}`
const activeSseClients = new Map<string, ActiveSseMcpClient>();
const sseConnectPromises = new Map<string, Promise<ActiveSseMcpClient>>();
const oauthFlows = new Map<string, InternalOAuthFlow>();
const oauthFlowsByState = new Map<string, InternalOAuthFlow>();

class LegacySseNotSupportedError extends Error {
  constructor() {
    super('Endpoint rejected GET SSE stream (405); falling back to Streamable HTTP');
  }
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function isSafeOutboundUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === '169.254.169.254' || host === 'metadata.google.internal') return false;
    // Prevent self-looping MCP requests back into Ensemble's own listening port
    const selfPort = String(process.env.PORT || '3001');
    const targetPort = u.port || (u.protocol === 'https:' ? '443' : '80');
    if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && targetPort === selfPort) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolveMcpFetchUrls(rawUrl: string): string[] {
  const candidates = [rawUrl];
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (existsSync('/.dockerenv') && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) {
      const alt = new URL(u.toString());
      alt.hostname = 'host.docker.internal';
      candidates.push(alt.toString());
    }
  } catch {
    // ignore invalid URL
  }
  return candidates;
}

async function fetchWithInternalFallback(
  rawUrl: string,
  init: RequestInit
): Promise<{ res: globalThis.Response; resolvedUrl: string }> {
  const candidates = resolveMcpFetchUrls(rawUrl);
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    try {
      const res = await fetch(candidate, init);
      return { res, resolvedUrl: candidate };
    } catch (err) {
      lastErr = err;
      if (i === candidates.length - 1) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to connect to MCP server');
}

export function isSafeUserMcpUrl(rawUrl: string): boolean {
  if (!isSafeOutboundUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      !host.includes('.') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
      if (a === 127 || a === 10 || a === 0) return false;
      if (a === 169 && b === 254) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
    }
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolveStdioCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) throw new Error('MCP stdio command is required');
  return trimmed;
}

async function resolveMcpAuthMaterial(
  serverId: string,
  userId: string | null,
  forceRefresh = false
): Promise<{
  headers: Record<string, string>;
  env: Record<string, string>;
}> {
  const server = getMcpServer(serverId, true);
  if (!server) throw new Error(`Custom MCP server "${serverId}" not found.`);

  const headers: Record<string, string> = { ...(server.headers ?? {}) };
  const env: Record<string, string> = { ...(server.env ?? {}) };

  if (server.authMode === 'none') {
    return { headers, env };
  }

  if (server.authMode === 'pre_authenticated') {
    const shared = server._decryptedSharedSecret;
    if (shared?.bearerToken) {
      headers.Authorization = `Bearer ${shared.bearerToken}`;
    }
    if (shared?.apiKey) {
      const hName = (shared.headerName || 'X-API-Key').trim();
      headers[hName] = shared.apiKey;
    }
    if (shared?.headers) {
      Object.assign(headers, shared.headers);
    }
    if (shared?.env) {
      Object.assign(env, shared.env);
    }
    return { headers, env };
  }

  if (!userId) {
    throw new Error(`MCP server "${server.name}" requires user authentication.`);
  }

  const userCredRow = getUserMcpCredential(userId, serverId);
  const creds = userCredRow?.creds;

  if (server.authMode === 'user_credentials') {
    if (!creds || !creds.values) {
      throw new Error(
        `MCP server "${server.name}" requires your credentials. Open Settings → MCP Servers to configure it.`
      );
    }
    const fields =
      server.credentialFields && server.credentialFields.length > 0
        ? server.credentialFields
        : [
            {
              key: 'bearerToken',
              label: 'API Key / Token',
              target: 'bearer' as const,
            },
          ];

    for (const field of fields) {
      const val = creds.values[field.key];
      if (!val) continue;
      if (field.target === 'bearer') {
        headers.Authorization = `Bearer ${val}`;
      } else if (field.target === 'header' && field.headerName) {
        headers[field.headerName] = val;
      } else if (field.target === 'env' && field.envName) {
        env[field.envName] = val;
      }
    }
    // Also support arbitrary fallback keys if saved directly
    if (creds.values.bearerToken && !headers.Authorization) {
      headers.Authorization = `Bearer ${creds.values.bearerToken}`;
    }
    return { headers, env };
  }

  if (server.authMode === 'user_oauth') {
    if (!creds || !creds.accessToken) {
      throw new Error(
        `MCP server "${server.name}" requires OAuth sign-in. Open Settings → MCP Servers to sign in.`
      );
    }

    const needsRefresh =
      forceRefresh ||
      (typeof creds.expiresAt === 'number' && creds.expiresAt > 0 && Date.now() >= creds.expiresAt - 60_000);

    if (needsRefresh && creds.refreshToken) {
      const refreshed = await refreshUserOAuthToken(serverId, userId, server._decryptedOAuthConfig, creds);
      if (refreshed?.accessToken) {
        headers.Authorization = `${refreshed.tokenType || 'Bearer'} ${refreshed.accessToken}`;
        return { headers, env };
      }
    }

    if (userCredRow?.status === 'expired' && !creds.refreshToken) {
      throw new Error(
        `Your OAuth session for "${server.name}" has expired. Please sign in again in Settings → MCP Servers.`
      );
    }

    headers.Authorization = `${creds.tokenType || 'Bearer'} ${creds.accessToken}`;
    return { headers, env };
  }

  return { headers, env };
}

async function refreshUserOAuthToken(
  serverId: string,
  userId: string,
  oauthCfg: DecryptedMcpOAuthConfig | null | undefined,
  currentCreds: StoredUserMcpCreds
): Promise<StoredUserMcpCreds | null> {
  const tokenUrl = oauthCfg?.tokenUrl?.trim();
  const refreshToken = currentCreds.refreshToken?.trim();
  if (!tokenUrl || !refreshToken || !isSafeOutboundUrl(tokenUrl)) {
    upsertUserMcpCredential({ userId, serverId, status: 'expired' });
    return null;
  }

  try {
    const form = new URLSearchParams();
    form.set('grant_type', 'refresh_token');
    form.set('refresh_token', refreshToken);
    if (oauthCfg?.clientId) form.set('client_id', oauthCfg.clientId);
    if (oauthCfg?.clientSecret) form.set('client_secret', oauthCfg.clientSecret);

    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      upsertUserMcpCredential({ userId, serverId, status: 'expired' });
      return null;
    }

    const tokenJson = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      token_type?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!tokenJson.access_token) {
      upsertUserMcpCredential({ userId, serverId, status: 'expired' });
      return null;
    }

    const updated: StoredUserMcpCreds = {
      ...currentCreds,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || currentCreds.refreshToken,
      tokenType: tokenJson.token_type || currentCreds.tokenType || 'Bearer',
      expiresAt:
        typeof tokenJson.expires_in === 'number'
          ? Date.now() + tokenJson.expires_in * 1000
          : currentCreds.expiresAt,
      scope: tokenJson.scope || currentCreds.scope,
    };
    upsertUserMcpCredential({
      userId,
      serverId,
      creds: updated,
      status: 'connected',
    });
    return updated;
  } catch {
    upsertUserMcpCredential({ userId, serverId, status: 'expired' });
    return null;
  }
}

async function parseMcpHttpResponse(
  res: globalThis.Response,
  requestId: unknown
): Promise<Record<string, unknown>> {
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!text.trim()) {
    return jsonRpcResult(requestId, {});
  }
  if (ctype.includes('text/event-stream') || text.includes('\ndata:') || text.startsWith('data:') || text.startsWith('event:')) {
    // Parse SSE data lines and pick the response matching requestId (or the last JSON-RPC object)
    const messages: Array<Record<string, unknown>> = [];
    for (const chunk of text.split(/\r?\n\r?\n/)) {
      const dataLines = chunk
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      if (dataLines.length === 0) continue;
      const joined = dataLines.join('\n');
      try {
        messages.push(JSON.parse(joined) as Record<string, unknown>);
      } catch {
        // ignore partial non-JSON events
      }
    }
    const exact = messages.find((m) => m.id === requestId);
    if (exact) return exact;
    if (messages.length > 0) return messages[messages.length - 1];
    throw new Error(`Unable to parse SSE MCP response: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

function getOrSpawnStdioProcess(
  conversationId: string,
  serverId: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
  cwd: string
): ActiveStdioMcpProcess {
  const key = `${conversationId}:${serverId}`;
  const existing = activeStdioProcs.get(key);
  if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
    return existing;
  }

  const safeEnv: NodeJS.ProcessEnv = {
    ...buildSafeBaseProcessEnv(),
    ...envVars,
  };
  const proc = spawn(resolveStdioCommand(command), args, {
    cwd,
    env: safeEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const entry: ActiveStdioMcpProcess = {
    key,
    conversationId,
    serverId,
    proc,
    initialized: false,
    pending: new Map(),
    nextId: 1,
    buffer: '',
    stderr: '',
  };

  proc.stdout.on('data', (chunk: Buffer) => {
    entry.buffer += chunk.toString('utf8');
    const lines = entry.buffer.split('\n');
    entry.buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      let parsed: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        parsed = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
      } catch {
        continue;
      }
      if (typeof parsed.id === 'number') {
        const waiter = entry.pending.get(parsed.id);
        if (waiter) {
          entry.pending.delete(parsed.id);
          clearTimeout(waiter.timer);
          if (parsed.error) {
            waiter.reject(new Error(parsed.error.message || 'MCP stdio error'));
          } else {
            waiter.resolve(parsed.result ?? {});
          }
        }
      }
    }
  });

  proc.stderr.on('data', (chunk: Buffer) => {
    entry.stderr = (entry.stderr + chunk.toString('utf8')).slice(-2000);
  });

  proc.on('error', (err) => {
    for (const [, waiter] of entry.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    entry.pending.clear();
    if (activeStdioProcs.get(key) === entry) {
      activeStdioProcs.delete(key);
    }
  });

  proc.on('exit', (code) => {
    const exitErr = new Error(
      `MCP stdio process exited (${code ?? 'signal'})${entry.stderr ? `: ${entry.stderr.slice(-240)}` : ''}`
    );
    for (const [, waiter] of entry.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(exitErr);
    }
    entry.pending.clear();
    if (activeStdioProcs.get(key) === entry) {
      activeStdioProcs.delete(key);
    }
  });

  proc.stdin.on('error', () => {
    // ignore broken pipe
  });

  activeStdioProcs.set(key, entry);
  return entry;
}

function sendStdioRpc(
  entry: ActiveStdioMcpProcess,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 25_000
): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    if (entry.proc.killed || entry.proc.exitCode !== null) {
      reject(new Error('MCP stdio process is not running.'));
      return;
    }
    const id = entry.nextId++;
    const timer = setTimeout(() => {
      entry.pending.delete(id);
      reject(new Error(`MCP stdio timeout (${method})`));
    }, timeoutMs);
    timer.unref();
    entry.pending.set(id, { resolve: resolvePromise, reject, timer });
    entry.proc.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    );
  });
}

async function ensureStdioInitialized(entry: ActiveStdioMcpProcess): Promise<void> {
  if (entry.initialized) return;
  if (entry.initPromise) return entry.initPromise;
  entry.initPromise = (async () => {
    const res = (await sendStdioRpc(entry, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'ensemble-mcp-gateway', version: '1.0.0' },
    })) as { serverInfo?: Record<string, unknown>; capabilities?: Record<string, unknown> };
    entry.serverInfo = res?.serverInfo;
    entry.capabilities = res?.capabilities;
    entry.initialized = true;
    entry.proc.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n'
    );
  })();
  try {
    await entry.initPromise;
  } finally {
    entry.initPromise = undefined;
  }
}

export function closeConversationMcpTransports(conversationId: string): void {
  for (const [key, entry] of activeStdioProcs.entries()) {
    if (entry.conversationId === conversationId) {
      activeStdioProcs.delete(key);
      try {
        entry.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
  const prefix = `${conversationId}:`;
  for (const key of httpMcpSessionIds.keys()) {
    if (key.startsWith(prefix)) {
      httpMcpSessionIds.delete(key);
    }
  }
  for (const key of initializedHttpSessions.keys()) {
    if (key.startsWith(prefix)) {
      initializedHttpSessions.delete(key);
    }
  }
  for (const [key, sseClient] of activeSseClients.entries()) {
    if (sseClient.conversationId === conversationId) {
      activeSseClients.delete(key);
      try {
        sseClient.abortController.abort();
      } catch {
        // ignore
      }
      for (const pending of sseClient.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('MCP SSE session closed'));
      }
      sseClient.pending.clear();
    }
  }
}

async function getOrOpenSseMcpClient(params: {
  sessionKey: string;
  conversationId: string;
  url: string;
  headers: Record<string, string>;
}): Promise<ActiveSseMcpClient> {
  const existing = activeSseClients.get(params.sessionKey);
  if (existing && !existing.abortController.signal.aborted) {
    return existing;
  }
  const inflight = sseConnectPromises.get(params.sessionKey);
  if (inflight) return inflight;

  const connectPromise = (async () => {
    const abortController = new AbortController();
    const { res, resolvedUrl } = await fetchWithInternalFallback(params.url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...params.headers,
      },
      signal: abortController.signal,
    });

    if (res.status === 405) {
      abortController.abort();
      throw new LegacySseNotSupportedError();
    }
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      abortController.abort();
      throw new Error(
        `MCP SSE upstream HTTP ${res.status}${errText ? `: ${errText.slice(0, 220)}` : ''}`
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const client: ActiveSseMcpClient = {
      key: params.sessionKey,
      conversationId: params.conversationId,
      messageEndpoint: '',
      abortController,
      pending: new Map(),
    };

    let resolveEndpoint!: (c: ActiveSseMcpClient) => void;
    let rejectEndpoint!: (e: Error) => void;
    const readyPromise = new Promise<ActiveSseMcpClient>((resolve, reject) => {
      resolveEndpoint = resolve;
      rejectEndpoint = reject;
    });
    const endpointTimer = setTimeout(() => {
      abortController.abort();
      rejectEndpoint(new Error('Timed out waiting for MCP SSE endpoint event'));
    }, 10_000);
    endpointTimer.unref();

    let settledReady = false;
    const processChunk = (rawBlock: string) => {
      let eventType = 'message';
      const dataLines: string[] = [];
      for (const line of rawBlock.split(/\r?\n/)) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      const data = dataLines.join('\n');
      if (!data) return;

      if (eventType === 'endpoint') {
        try {
          const endpointUrl = new URL(data, resolvedUrl);
          if (!isSafeOutboundUrl(endpointUrl.toString())) {
            throw new Error('Disallowed MCP SSE endpoint URL');
          }
          client.messageEndpoint = endpointUrl.toString();
          activeSseClients.set(params.sessionKey, client);
          if (!settledReady) {
            settledReady = true;
            clearTimeout(endpointTimer);
            resolveEndpoint(client);
          }
        } catch (err) {
          if (!settledReady) {
            settledReady = true;
            clearTimeout(endpointTimer);
            abortController.abort();
            rejectEndpoint(err instanceof Error ? err : new Error('Invalid MCP SSE endpoint'));
          }
        }
        return;
      }

      try {
        const msg = JSON.parse(data) as Record<string, unknown>;
        if (msg.id !== undefined && msg.id !== null) {
          const pending = client.pending.get(String(msg.id));
          if (pending) {
            client.pending.delete(String(msg.id));
            clearTimeout(pending.timer);
            pending.resolve(msg);
          }
        }
      } catch {
        // ignore non-JSON SSE keepalives/events
      }
    };

    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.search(/\r?\n\r?\n/);
          while (idx !== -1) {
            const sepMatch = buffer.slice(idx).match(/^\r?\n\r?\n/);
            const sepLen = sepMatch ? sepMatch[0].length : 2;
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + sepLen);
            if (block.trim()) processChunk(block);
            idx = buffer.search(/\r?\n\r?\n/);
          }
        }
      } catch (err) {
        if (!settledReady) {
          settledReady = true;
          clearTimeout(endpointTimer);
          rejectEndpoint(err instanceof Error ? err : new Error('MCP SSE stream failed'));
        }
      } finally {
        if (!settledReady) {
          settledReady = true;
          clearTimeout(endpointTimer);
          rejectEndpoint(new Error('MCP SSE stream closed before endpoint event'));
        }
        if (activeSseClients.get(params.sessionKey) === client) {
          activeSseClients.delete(params.sessionKey);
        }
        for (const pending of client.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error('MCP SSE stream closed'));
        }
        client.pending.clear();
      }
    })();

    return readyPromise;
  })();

  sseConnectPromises.set(params.sessionKey, connectPromise);
  try {
    return await connectPromise;
  } finally {
    if (sseConnectPromises.get(params.sessionKey) === connectPromise) {
      sseConnectPromises.delete(params.sessionKey);
    }
  }
}

async function sendLegacySseRpc(params: {
  sessionKey: string;
  conversationId: string;
  url: string;
  headers: Record<string, string>;
  rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
}): Promise<Record<string, unknown> | null> {
  const client = await getOrOpenSseMcpClient({
    sessionKey: params.sessionKey,
    conversationId: params.conversationId,
    url: params.url,
    headers: params.headers,
  });

  const isNotification =
    params.rpc.id === undefined || params.rpc.id === null || params.rpc.method?.startsWith('notifications/');
  const rpcKey = !isNotification ? String(params.rpc.id) : null;

  let waitPromise: Promise<Record<string, unknown>> | null = null;
  if (rpcKey !== null) {
    waitPromise = new Promise<Record<string, unknown>>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        client.pending.delete(rpcKey);
        reject(new Error(`MCP SSE timeout (${params.rpc.method || 'rpc'})`));
      }, 45_000);
      timer.unref();
      client.pending.set(rpcKey, { resolve: resolvePromise, reject, timer });
    });
  }

  const res = await fetch(client.messageEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...params.headers,
    },
    body: JSON.stringify(params.rpc),
    signal: AbortSignal.timeout(45_000),
  });

  if (!res.ok) {
    if (rpcKey !== null) {
      const pending = client.pending.get(rpcKey);
      if (pending) {
        clearTimeout(pending.timer);
        client.pending.delete(rpcKey);
      }
    }
    const errText = await res.text().catch(() => '');
    throw new Error(`MCP SSE POST HTTP ${res.status}${errText ? `: ${errText.slice(0, 220)}` : ''}`);
  }

  if (isNotification || rpcKey === null) {
    return null;
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status !== 202 && (ctype.includes('application/json') || ctype.includes('text/event-stream'))) {
    const bodyText = await res.text();
    if (bodyText.trim()) {
      const pending = client.pending.get(rpcKey);
      if (pending) {
        clearTimeout(pending.timer);
        client.pending.delete(rpcKey);
      }
      return parseMcpHttpResponse(new Response(bodyText, { headers: res.headers }), params.rpc.id);
    }
  }

  return waitPromise;
}

export async function forwardCustomMcpRpc(params: {
  serverId: string;
  conversationId: string;
  userId: string | null;
  cwd: string;
  rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
}): Promise<Record<string, unknown> | null> {
  const responsePayload = await forwardCustomMcpRpcInternal(params);
  if (params.rpc.method === 'tools/call' && responsePayload) {
    const callParams = params.rpc.params ?? {};
    const toolName = typeof callParams.name === 'string' ? callParams.name : '';
    const args =
      callParams.arguments && typeof callParams.arguments === 'object'
        ? (callParams.arguments as Record<string, unknown>)
        : {};
    if (toolName) {
      recordMcpToolExecution({
        conversationId: params.conversationId,
        serverName: params.serverId,
        toolName,
        args,
        ...(responsePayload.error !== undefined
          ? { error: responsePayload.error }
          : { result: responsePayload.result }),
      });
    }
  }
  return responsePayload;
}

async function forwardCustomMcpRpcInternal(params: {
  serverId: string;
  conversationId: string;
  userId: string | null;
  cwd: string;
  rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
}): Promise<Record<string, unknown> | null> {
  const { serverId, conversationId, userId, cwd, rpc } = params;
  const server = getMcpServer(serverId, true);
  if (!server) {
    return jsonRpcError(rpc.id ?? null, -32004, `Unknown MCP server "${serverId}"`);
  }

  const { headers: authHeaders, env: authEnv } = await resolveMcpAuthMaterial(serverId, userId);

  if (server.transport === 'stdio') {
    if (!server.command) {
      return jsonRpcError(rpc.id ?? null, -32602, 'Stdio MCP server has no command configured.');
    }
    const entry = getOrSpawnStdioProcess(
      conversationId,
      server.id,
      server.command,
      server.args ?? [],
      authEnv,
      cwd
    );

    if (rpc.id === undefined || rpc.method?.startsWith('notifications/')) {
      return null;
    }

    if (rpc.method === 'initialize') {
      await ensureStdioInitialized(entry);
      return jsonRpcResult(rpc.id ?? null, {
        protocolVersion: '2025-03-26',
        capabilities: entry.capabilities ?? { tools: {} },
        serverInfo: entry.serverInfo ?? { name: server.name, version: '1.0.0' },
      });
    }

    await ensureStdioInitialized(entry);
    const result = await sendStdioRpc(entry, rpc.method || '', rpc.params ?? {});
    return jsonRpcResult(rpc.id ?? null, result);
  }

  // HTTP / SSE MCP upstream proxy
  const url = server.url?.trim() || '';
  if (!url || !isSafeOutboundUrl(url)) {
    return jsonRpcError(rpc.id ?? null, -32602, 'MCP server has an invalid or disallowed URL.');
  }

  const sessionKey = `${conversationId}:${server.id}`;

  const sendStreamableHttp = async (
    payload: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> },
    extraHeaders: Record<string, string>
  ): Promise<globalThis.Response> => {
    const outHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...extraHeaders,
    };
    const upstreamSid = httpMcpSessionIds.get(sessionKey);
    if (upstreamSid) {
      outHeaders['Mcp-Session-Id'] = upstreamSid;
    }
    const { res } = await fetchWithInternalFallback(url, {
      method: 'POST',
      headers: outHeaders,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
    });
    const nextSid = res.headers.get('mcp-session-id');
    if (nextSid) {
      httpMcpSessionIds.set(sessionKey, nextSid);
    }
    return res;
  };

  const ensureHttpInitialized = async (extraHeaders: Record<string, string>) => {
    if (initializedHttpSessions.has(sessionKey)) return;
    const initRes = await sendStreamableHttp(
      {
        jsonrpc: '2.0',
        id: 'ensemble-auto-init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'ensemble-mcp-gateway', version: '1.0.0' },
        },
      },
      extraHeaders
    );
    if (initRes.ok) {
      await initRes.text().catch(() => '');
      initializedHttpSessions.add(sessionKey);
      await sendStreamableHttp(
        { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
        extraHeaders
      ).catch(() => null);
    }
  };

  if (server.transport === 'sse') {
    try {
      return await sendLegacySseRpc({
        sessionKey,
        conversationId,
        url,
        headers: authHeaders,
        rpc,
      });
    } catch (err) {
      if (!(err instanceof LegacySseNotSupportedError)) {
        const msg = err instanceof Error ? err.message : String(err);
        if (rpc.id === undefined || rpc.id === null) return null;
        return jsonRpcError(rpc.id ?? null, -32000, msg);
      }
      // Server uses Streamable HTTP rather than legacy HTTP+SSE; continue to Streamable HTTP below
    }
  }

  let headersToUse = authHeaders;
  if (rpc.method !== 'initialize' && !rpc.method?.startsWith('notifications/')) {
    await ensureHttpInitialized(headersToUse).catch(() => {});
  }

  let res = await sendStreamableHttp(rpc, headersToUse);

  if (rpc.method === 'initialize' && res.ok) {
    initializedHttpSessions.add(sessionKey);
  }

  // Retry once on 401 by forcing OAuth token refresh if applicable
  if (res.status === 401 && server.authMode === 'user_oauth' && userId) {
    const refreshed = await resolveMcpAuthMaterial(serverId, userId, true);
    headersToUse = refreshed.headers;
    res = await sendStreamableHttp(rpc, headersToUse);
  }

  // Recover transparently if an HTTP session expired or wasn't initialized yet
  if (
    (res.status === 400 || res.status === 404 || res.status === 409) &&
    rpc.method !== 'initialize' &&
    !rpc.method?.startsWith('notifications/')
  ) {
    await res.text().catch(() => '');
    httpMcpSessionIds.delete(sessionKey);
    initializedHttpSessions.delete(sessionKey);
    await ensureHttpInitialized(headersToUse).catch(() => {});
    res = await sendStreamableHttp(rpc, headersToUse);
  }

  if (rpc.id === undefined || rpc.id === null || res.status === 202) {
    return null;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 && userId && server.authMode === 'user_oauth') {
      upsertUserMcpCredential({ userId, serverId, status: 'expired' });
    }
    return jsonRpcError(
      rpc.id ?? null,
      -32000,
      `MCP upstream HTTP ${res.status}${errText ? `: ${errText.slice(0, 220)}` : ''}`
    );
  }

  return parseMcpHttpResponse(res, rpc.id ?? null);
}

/** Express / Internal IPC handler mounted at `/api/mcp/custom/:serverId`. */
export async function handleCustomMcpHttp(req: Request, res: Response): Promise<void> {
  if (req.method === 'GET') {
    res.status(405).json({ error: 'Use POST JSON-RPC for Ensemble Custom MCP gateway' });
    return;
  }
  if (req.method === 'DELETE') {
    res.status(200).json({ ok: true });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const scoped = verifyMcpSessionToken(token);
  if (!scoped) {
    res.status(401).json(jsonRpcError(null, -32001, 'Unauthorized MCP session token'));
    return;
  }

  const socketConvId = (req as Request & { ensembleSocketConvId?: string }).ensembleSocketConvId;
  if (socketConvId && socketConvId !== scoped.conversationId) {
    res.status(403).json(jsonRpcError(null, -32003, 'MCP token does not match container scope'));
    return;
  }

  const settings = getSiteSettings();
  if (!settings.customMcpEnabled) {
    res.status(403).json(jsonRpcError(null, -32003, 'Custom MCP servers are disabled by administrator'));
    return;
  }

  const conv = getUserConversation(scoped.conversationId, scoped.userId);
  if (!conv) {
    res.status(404).json(jsonRpcError(null, -32004, 'Conversation not found'));
    return;
  }

  const user = getUserById(scoped.userId);
  const serverId = String(req.params.serverId || '');
  const server = getMcpServer(serverId, false);
  const isPersonal = Boolean(server?.ownerUserId && server.ownerUserId === scoped.userId);
  const isInstalledMarketplace = Boolean(
    server &&
      !server.ownerUserId &&
      settings.mcpMarketplaceEnabled &&
      isUserMcpInstalled(scoped.userId, server.id)
  );
  if (
    !canUserAccessMcpServer(user?.role ?? 'user', server, scoped.userId) ||
    (!isPersonal && !isInstalledMarketplace)
  ) {
    res.status(403).json(jsonRpcError(null, -32003, 'MCP server is unavailable for this account'));
    return;
  }

  // Enforce agent MCP allowlist (if set) and per-chat override or user Settings default
  const resolved = resolveModelOrAgentForUser(conv.modelEntryId, scoped.userId, user?.role ?? 'user');
  if (resolved?.agent?.enabledTools.mcpServerIds) {
    if (!resolved.agent.enabledTools.mcpServerIds.includes(serverId)) {
      res.status(403).json(jsonRpcError(null, -32003, 'MCP server is disabled for this agent'));
      return;
    }
  }
  if (Array.isArray(conv.mcpServerIds)) {
    if (!conv.mcpServerIds.includes(serverId)) {
      res.status(403).json(jsonRpcError(null, -32003, 'MCP server is disabled for this chat'));
      return;
    }
  } else if (!resolved?.agent?.enabledTools.mcpServerIds) {
    const userCred = getUserMcpCredential(scoped.userId, serverId);
    const disabledByUser = userCred ? userCred.disabled : !server!.defaultEnabled;
    if (disabledByUser) {
      res.status(403).json(jsonRpcError(null, -32003, 'MCP server is disabled by user settings'));
      return;
    }
  }

  const cwd = getUserWorkspaceDir(scoped.userId, scoped.conversationId);

  if (Array.isArray(req.body)) {
    const items = req.body as Array<{
      jsonrpc?: string;
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
    }>;
    const responses: Array<Record<string, unknown>> = [];
    for (const item of items) {
      try {
        const resp = await forwardCustomMcpRpc({
          serverId,
          conversationId: scoped.conversationId,
          userId: scoped.userId,
          cwd,
          rpc: item ?? {},
        });
        if (resp) responses.push(resp);
      } catch (err) {
        if (item?.id !== undefined && item?.id !== null) {
          responses.push(
            jsonRpcError(item.id, -32000, err instanceof Error ? err.message : 'Custom MCP call failed')
          );
        }
      }
    }
    if (responses.length === 0) {
      res.status(202).end();
      return;
    }
    res.json(responses);
    return;
  }

  const rpc = (req.body ?? {}) as {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: Record<string, unknown>;
  };

  try {
    const responsePayload = await forwardCustomMcpRpc({
      serverId,
      conversationId: scoped.conversationId,
      userId: scoped.userId,
      cwd,
      rpc,
    });
    if (!responsePayload) {
      res.status(202).end();
      return;
    }
    res.json(responsePayload);
  } catch (err) {
    res.json(
      jsonRpcError(rpc.id ?? null, -32000, err instanceof Error ? err.message : 'Custom MCP call failed')
    );
  }
}

export async function probeMcpServer(
  serverId: string,
  userId?: string | null
): Promise<{ ok: boolean; tools: McpToolSummary[]; error?: string }> {
  const probeConvId = `probe_${serverId}_${randomBytes(3).toString('hex')}`;
  try {
    await forwardCustomMcpRpc({
      serverId,
      conversationId: probeConvId,
      userId: userId ?? null,
      cwd: process.cwd(),
      rpc: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'ensemble-probe', version: '1.0.0' },
        },
      },
    });
    await forwardCustomMcpRpc({
      serverId,
      conversationId: probeConvId,
      userId: userId ?? null,
      cwd: process.cwd(),
      rpc: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    }).catch(() => null);
    const toolsRes = await forwardCustomMcpRpc({
      serverId,
      conversationId: probeConvId,
      userId: userId ?? null,
      cwd: process.cwd(),
      rpc: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    if (toolsRes?.error && typeof toolsRes.error === 'object') {
      const msg = String((toolsRes.error as { message?: string }).message || 'MCP tools/list failed');
      updateMcpServerProbeStatus(serverId, 'error', [], msg);
      return { ok: false, tools: [], error: msg };
    }
    const rawTools =
      toolsRes?.result && typeof toolsRes.result === 'object'
        ? ((toolsRes.result as { tools?: Array<{ name?: string; description?: string }> }).tools ?? [])
        : [];
    const tools: McpToolSummary[] = rawTools
      .filter((t) => typeof t?.name === 'string')
      .map((t) => ({ name: String(t.name), description: t.description ? String(t.description) : undefined }));
    updateMcpServerProbeStatus(serverId, 'connected', tools, null);
    return { ok: true, tools };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateMcpServerProbeStatus(serverId, 'error', [], msg);
    return { ok: false, tools: [], error: msg };
  } finally {
    closeConversationMcpTransports(probeConvId);
  }
}

/** Returns custom MCP server IDs active for a specific chat turn / user / optional agent allowlist. */
export function resolveActiveCustomMcpServerIds(params: {
  userId: string;
  userRole: UserRole;
  explicitAgentServerIds?: string[] | null;
  explicitConversationServerIds?: string[] | null;
}): string[] {
  const settings = getSiteSettings();
  if (!settings.customMcpEnabled) return [];
  const installedIds = listUserInstalledMcpServerIds(params.userId);
  const marketplaceServers = settings.mcpMarketplaceEnabled
    ? listAllMcpServers(false).filter(
        (s) => installedIds.has(s.id) && canUserAccessMcpServer(params.userRole, s, params.userId)
      )
    : [];
  const personalServers =
    settings.userCustomMcpEnabled || params.userRole === 'admin'
      ? listUserPersonalMcpServers(params.userId, false).filter((s) =>
          canUserAccessMcpServer(params.userRole, s, params.userId)
        )
      : [];
  const servers = [...personalServers, ...marketplaceServers];
  const allowedByRole = new Set(servers.map((s) => s.id));
  const agentAllowedSet = Array.isArray(params.explicitAgentServerIds)
    ? new Set(params.explicitAgentServerIds)
    : null;

  const isCredentialReady = (serverId: string): boolean => {
    const srv = servers.find((s) => s.id === serverId);
    if (!srv) return false;
    if (srv.authMode === 'user_credentials' || srv.authMode === 'user_oauth') {
      const cred = getUserMcpCredential(params.userId, srv.id);
      return Boolean(cred?.creds);
    }
    return true;
  };

  if (Array.isArray(params.explicitConversationServerIds)) {
    return Array.from(new Set(params.explicitConversationServerIds)).filter((id) => {
      if (!allowedByRole.has(id)) return false;
      if (agentAllowedSet && !agentAllowedSet.has(id)) return false;
      return isCredentialReady(id);
    });
  }

  if (Array.isArray(params.explicitAgentServerIds)) {
    return params.explicitAgentServerIds.filter((id) => allowedByRole.has(id) && isCredentialReady(id));
  }

  return servers
    .filter((s) => {
      const cred = getUserMcpCredential(params.userId, s.id);
      const userEnabled = cred ? !cred.disabled : s.defaultEnabled;
      if (!userEnabled) return false;
      return isCredentialReady(s.id);
    })
    .map((s) => s.id);
}

/** Direct host-side tool discovery across active custom MCP servers (for Direct API runner). */
export async function listCustomMcpToolsForDirectApi(params: {
  conversationId: string;
  userId: string;
  serverIds: string[];
}): Promise<
  Array<{
    serverId: string;
    toolName: string;
    fullName: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>
> {
  const out: Array<{
    serverId: string;
    toolName: string;
    fullName: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }> = [];
  const cwd = getUserWorkspaceDir(params.userId, params.conversationId);

  for (const serverId of params.serverIds) {
    try {
      await forwardCustomMcpRpc({
        serverId,
        conversationId: params.conversationId,
        userId: params.userId,
        cwd,
        rpc: {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'ensemble-api', version: '1.0.0' },
          },
        },
      }).catch(() => {});
      await forwardCustomMcpRpc({
        serverId,
        conversationId: params.conversationId,
        userId: params.userId,
        cwd,
        rpc: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      }).catch(() => null);
      const listRes = await forwardCustomMcpRpc({
        serverId,
        conversationId: params.conversationId,
        userId: params.userId,
        cwd,
        rpc: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      });
      const rawTools =
        listRes?.result && typeof listRes.result === 'object'
          ? ((listRes.result as {
              tools?: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }>;
            }).tools ?? [])
          : [];
      for (const t of rawTools) {
        if (!t?.name) continue;
        out.push({
          serverId,
          toolName: t.name,
          fullName: `mcp_${serverId}_${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_'),
          description: t.description || `[MCP ${serverId}] ${t.name}`,
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        });
      }
    } catch {
      // ignore unavailable server
    }
  }
  return out;
}

export async function callCustomMcpToolDirect(params: {
  serverId: string;
  conversationId: string;
  userId: string;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{ text: string; isError?: boolean }> {
  const cwd = getUserWorkspaceDir(params.userId, params.conversationId);
  const res = await forwardCustomMcpRpc({
    serverId: params.serverId,
    conversationId: params.conversationId,
    userId: params.userId,
    cwd,
    rpc: {
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: params.toolName, arguments: params.args },
    },
  });
  if (res?.error && typeof res.error === 'object') {
    return {
      isError: true,
      text: String((res.error as { message?: string }).message || 'MCP tool call failed'),
    };
  }
  const resultObj =
    res?.result && typeof res.result === 'object'
      ? (res.result as { isError?: boolean; content?: Array<{ type?: string; text?: string }> })
      : null;
  const text = (resultObj?.content ?? [])
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
  return {
    text: text || JSON.stringify(resultObj ?? {}),
    isError: resultObj?.isError,
  };
}

// ---- User OAuth 2.0 + PKCE + RFC 9728 / RFC 8414 / RFC 7591 ----
async function discoverMcpOAuthEndpoints(
  mcpUrl: string,
  oauthCfg: DecryptedMcpOAuthConfig | null | undefined,
  redirectUri: string,
  serverId: string
): Promise<{
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
}> {
  let authorizationUrl = oauthCfg?.authorizationUrl?.trim() || '';
  let tokenUrl = oauthCfg?.tokenUrl?.trim() || '';
  let clientId = oauthCfg?.clientId?.trim() || '';
  const clientSecret = oauthCfg?.clientSecret?.trim() || undefined;
  let scopes = oauthCfg?.scopes?.trim() || '';
  let registrationEndpoint = '';

  if ((!authorizationUrl || !tokenUrl || !clientId) && oauthCfg?.autoDiscover !== false && mcpUrl) {
    const parsedMcp = new URL(mcpUrl);
    const origin = parsedMcp.origin;
    let resourceMetadataUrl = '';

    // 1. Probe MCP endpoint for WWW-Authenticate resource_metadata
    try {
      const probeRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        signal: AbortSignal.timeout(8000),
      });
      const wwwAuth = probeRes.headers.get('www-authenticate') || '';
      const rmMatch = /resource_metadata="([^"]+)"/i.exec(wwwAuth);
      if (rmMatch?.[1] && isSafeOutboundUrl(rmMatch[1])) {
        resourceMetadataUrl = rmMatch[1];
      }
      const scopeMatch = /scope="([^"]+)"/i.exec(wwwAuth);
      if (scopeMatch?.[1] && !scopes) {
        scopes = scopeMatch[1];
      }
    } catch {
      // continue to well-known probes
    }

    // 2. Fetch RFC 9728 protected-resource metadata
    let authServerOrigin = origin;
    const prCandidates = [
      resourceMetadataUrl,
      `${origin}/.well-known/oauth-protected-resource${parsedMcp.pathname === '/' ? '' : parsedMcp.pathname}`,
      `${origin}/.well-known/oauth-protected-resource`,
    ].filter(Boolean);

    for (const prUrl of prCandidates) {
      if (!isSafeOutboundUrl(prUrl)) continue;
      try {
        const prRes = await fetch(prUrl, { signal: AbortSignal.timeout(6000) });
        if (!prRes.ok) continue;
        const prJson = (await prRes.json()) as {
          authorization_servers?: string[];
          scopes_supported?: string[];
        };
        if (Array.isArray(prJson.authorization_servers) && prJson.authorization_servers[0]) {
          authServerOrigin = prJson.authorization_servers[0].replace(/\/+$/, '');
        }
        if (!scopes && Array.isArray(prJson.scopes_supported) && prJson.scopes_supported.length > 0) {
          scopes = prJson.scopes_supported.join(' ');
        }
        break;
      } catch {
        // continue
      }
    }

    // 3. Fetch RFC 8414 / OIDC authorization-server metadata
    const asCandidates = [
      `${authServerOrigin}/.well-known/oauth-authorization-server`,
      `${authServerOrigin}/.well-known/openid-configuration`,
    ];
    for (const asUrl of asCandidates) {
      if (!isSafeOutboundUrl(asUrl)) continue;
      try {
        const asRes = await fetch(asUrl, { signal: AbortSignal.timeout(6000) });
        if (!asRes.ok) continue;
        const asJson = (await asRes.json()) as {
          authorization_endpoint?: string;
          token_endpoint?: string;
          registration_endpoint?: string;
          scopes_supported?: string[];
        };
        if (!authorizationUrl && asJson.authorization_endpoint) {
          authorizationUrl = asJson.authorization_endpoint;
        }
        if (!tokenUrl && asJson.token_endpoint) {
          tokenUrl = asJson.token_endpoint;
        }
        if (asJson.registration_endpoint) {
          registrationEndpoint = asJson.registration_endpoint;
        }
        if (!scopes && Array.isArray(asJson.scopes_supported) && asJson.scopes_supported.length > 0) {
          scopes = asJson.scopes_supported.slice(0, 6).join(' ');
        }
        if (authorizationUrl && tokenUrl) break;
      } catch {
        // continue
      }
    }

    // 4. Dynamic Client Registration (RFC 7591) when clientId wasn't manually provided
    if (!clientId && registrationEndpoint && isSafeOutboundUrl(registrationEndpoint)) {
      try {
        const regRes = await fetch(registrationEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            client_name: 'Ensemble',
            redirect_uris: [redirectUri],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (regRes.ok) {
          const regJson = (await regRes.json()) as { client_id?: string; client_secret?: string };
          if (regJson.client_id) {
            clientId = regJson.client_id;
            const currentSrv = getMcpServer(serverId, true);
            if (currentSrv) {
              upsertMcpServer({
                ...currentSrv,
                oauthConfig: {
                  ...currentSrv._decryptedOAuthConfig,
                  authorizationUrl,
                  tokenUrl,
                  clientId,
                  clientSecret: regJson.client_secret || currentSrv._decryptedOAuthConfig?.clientSecret,
                  scopes,
                },
              });
            }
          }
        }
      } catch {
        // fall through with descriptive validation error below
      }
    }
  }

  if (!authorizationUrl || !tokenUrl || !clientId) {
    throw new Error(
      'Missing OAuth configuration (authorizationUrl, tokenUrl, or clientId). Set them in Admin Panel → MCP Servers or enable OAuth auto-discovery.'
    );
  }
  if (!isSafeOutboundUrl(authorizationUrl) || !isSafeOutboundUrl(tokenUrl)) {
    throw new Error('OAuth endpoint URLs must use http:// or https://.');
  }

  return { authorizationUrl, tokenUrl, clientId, clientSecret, scopes };
}

export async function startMcpOAuthFlow(params: {
  serverId: string;
  userId: string;
  userRole: UserRole;
  publicOrigin: string;
}): Promise<McpOAuthFlowState> {
  const server = getMcpServer(params.serverId, true);
  if (!canUserAccessMcpServer(params.userRole, server, params.userId)) {
    throw new Error('MCP server is unavailable for your account.');
  }
  if (!server!.ownerUserId && !isUserMcpInstalled(params.userId, server!.id)) {
    throw new Error('Install this MCP server from the Marketplace first.');
  }
  if (server!.authMode !== 'user_oauth') {
    throw new Error('This MCP server is not configured for OAuth sign-in.');
  }

  const cleanOrigin = params.publicOrigin.replace(/\/+$/, '');
  const redirectUri = `${cleanOrigin}/api/mcp/oauth/callback`;
  const endpoints = await discoverMcpOAuthEndpoints(
    server!.url || '',
    server!._decryptedOAuthConfig,
    redirectUri,
    server!.id
  );

  const flowId = `mcpoauth_${randomBytes(8).toString('hex')}`;
  const state = randomBytes(24).toString('hex');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

  const authUrl = new URL(endpoints.authorizationUrl);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', endpoints.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', state);
  if (endpoints.scopes) {
    authUrl.searchParams.set('scope', endpoints.scopes);
  }
  if (server!._decryptedOAuthConfig?.usePkce !== false) {
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
  }

  const flow: InternalOAuthFlow = {
    flowId,
    serverId: server!.id,
    serverName: server!.name,
    userId: params.userId,
    phase: 'waiting_user',
    authorizationUrl: authUrl.toString(),
    message: `Authorize "${server!.name}" in the opened window or paste the redirect callback URL below.`,
    error: null,
    expiresAt: Date.now() + 10 * 60_000,
    state,
    codeVerifier,
    redirectUri,
    tokenUrl: endpoints.tokenUrl,
    clientId: endpoints.clientId,
    clientSecret: endpoints.clientSecret,
  };

  oauthFlows.set(flowId, flow);
  oauthFlowsByState.set(state, flow);
  return {
    flowId: flow.flowId,
    serverId: flow.serverId,
    serverName: flow.serverName,
    userId: flow.userId,
    phase: flow.phase,
    authorizationUrl: flow.authorizationUrl,
    message: flow.message,
    error: flow.error,
    expiresAt: flow.expiresAt,
  };
}

export function getMcpOAuthFlowForUser(flowId: string, userId: string): McpOAuthFlowState | null {
  const flow = oauthFlows.get(flowId);
  if (!flow || flow.userId !== userId) return null;
  if (Date.now() > flow.expiresAt && flow.phase === 'waiting_user') {
    flow.phase = 'failed';
    flow.error = 'OAuth sign-in timed out.';
  }
  return {
    flowId: flow.flowId,
    serverId: flow.serverId,
    serverName: flow.serverName,
    userId: flow.userId,
    phase: flow.phase,
    authorizationUrl: flow.authorizationUrl,
    message: flow.message,
    error: flow.error,
    expiresAt: flow.expiresAt,
  };
}

export async function completeMcpOAuthFlow(params: {
  flowId?: string;
  state?: string;
  code?: string;
  callbackUrl?: string;
  errorParam?: string;
  expectedUserId?: string;
}): Promise<McpOAuthFlowState> {
  let code = params.code?.trim() || '';
  let state = params.state?.trim() || '';
  let errParam = params.errorParam?.trim() || '';

  if (params.callbackUrl) {
    try {
      const parsed = new URL(params.callbackUrl.trim());
      if (!code) code = parsed.searchParams.get('code') || '';
      if (!state) state = parsed.searchParams.get('state') || '';
      if (!errParam) errParam = parsed.searchParams.get('error') || '';
    } catch {
      // Allow user pasting bare authorization code directly into callback input when flowId is passed
      if (!code && !params.callbackUrl.includes('://')) {
        code = params.callbackUrl.trim();
      }
    }
  }

  const flow = params.flowId
    ? oauthFlows.get(params.flowId)
    : state
      ? oauthFlowsByState.get(state)
      : undefined;

  if (!flow) {
    throw new Error('OAuth session not found or expired.');
  }
  if (params.expectedUserId && flow.userId !== params.expectedUserId) {
    throw new Error('OAuth session does not belong to the signed-in user.');
  }
  if (state && flow.state !== state) {
    throw new Error('OAuth state mismatch.');
  }
  if (errParam) {
    flow.phase = 'failed';
    flow.error = `Authorization denied: ${errParam}`;
    throw new Error(flow.error);
  }
  if (!code) {
    throw new Error('Authorization code is required.');
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', flow.redirectUri);
  form.set('client_id', flow.clientId);
  form.set('code_verifier', flow.codeVerifier);
  if (flow.clientSecret) {
    form.set('client_secret', flow.clientSecret);
  }

  const res = await fetch(flow.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    flow.phase = 'failed';
    flow.error = `Token exchange failed (HTTP ${res.status}): ${errText.slice(0, 180)}`;
    throw new Error(flow.error);
  }

  const tokenJson = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenJson.access_token) {
    flow.phase = 'failed';
    flow.error = tokenJson.error_description || tokenJson.error || 'No access_token returned.';
    throw new Error(flow.error);
  }

  upsertUserMcpCredential({
    userId: flow.userId,
    serverId: flow.serverId,
    creds: {
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      tokenType: tokenJson.token_type || 'Bearer',
      expiresAt:
        typeof tokenJson.expires_in === 'number'
          ? Date.now() + tokenJson.expires_in * 1000
          : undefined,
      scope: tokenJson.scope,
      accountLabel: 'OAuth Connected',
    },
    status: 'connected',
    accountLabel: 'OAuth Connected',
    disabled: false,
  });

  flow.phase = 'completed';
  flow.error = null;
  flow.message = `Connected "${flow.serverName}" to your account.`;
  return {
    flowId: flow.flowId,
    serverId: flow.serverId,
    serverName: flow.serverName,
    userId: flow.userId,
    phase: flow.phase,
    authorizationUrl: flow.authorizationUrl,
    message: flow.message,
    error: flow.error,
    expiresAt: flow.expiresAt,
  };
}
