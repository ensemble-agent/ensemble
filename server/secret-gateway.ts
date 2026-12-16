import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { DATA_DIR } from './db.js';

export const SOCKETS_DIR = resolve(DATA_DIR, 'sockets');
export const CONTAINER_IPC_DIR = '/run/ensemble-ipc';
export const CONTAINER_GATEWAY_PORT = 18080;
export const PROXY_PLACEHOLDER_KEY = 'ensemble-gw-proxy';

export interface SessionGatewayConfig {
  conversationId: string;
  userId: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  geminiBaseUrl?: string;
}

interface GatewayEntry extends SessionGatewayConfig {
  token: string;
  createdAt: number;
}

const activeGateways = new Map<string, GatewayEntry>();
const socketServers = new Map<string, { server: Server; sockDir: string; sockPath: string }>();

export function registerSessionGateway(config: SessionGatewayConfig): string {
  revokeConversationGateways(config.conversationId);
  const token = randomBytes(32).toString('hex');
  activeGateways.set(token, {
    ...config,
    token,
    createdAt: Date.now(),
  });
  return token;
}

export function revokeConversationGateways(conversationId: string): void {
  for (const [token, entry] of activeGateways.entries()) {
    if (entry.conversationId === conversationId) {
      activeGateways.delete(token);
    }
  }
}

function readRawBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return Promise.resolve(undefined);
  const expressBody = (req as Request).body;
  if (Buffer.isBuffer(expressBody)) return Promise.resolve(expressBody);
  if (typeof expressBody === 'string') return Promise.resolve(Buffer.from(expressBody, 'utf8'));
  if (expressBody && typeof expressBody === 'object' && Object.keys(expressBody).length > 0) {
    return Promise.resolve(Buffer.from(JSON.stringify(expressBody), 'utf8'));
  }
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 32 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(chunks.length > 0 ? Buffer.concat(chunks) : undefined));
    req.on('error', reject);
  });
}

function sanitizeBaseUrl(raw: string | undefined, fallback: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallback;
    return trimmed;
  } catch {
    return fallback;
  }
}

export async function handleGatewayHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const fullUrl = new URL(req.url || '/', 'http://127.0.0.1');
  const match = /^\/api\/gateway\/([a-f0-9]{32,128})\/(anthropic|openai|gemini)(\/.*)?$/i.exec(
    fullUrl.pathname
  );
  if (!match) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unknown gateway route' }));
    return;
  }

  const [, token, upstream, rawSubPath = '/'] = match;
  const entry = activeGateways.get(token);
  if (!entry) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid or expired gateway token' }));
    return;
  }

  // If request arrived via a per-conversation Unix socket, enforce strict conversation match
  const socketConvId = (req as IncomingMessage & { ensembleSocketConvId?: string }).ensembleSocketConvId;
  if (socketConvId && socketConvId !== entry.conversationId) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Gateway token does not match container scope' }));
    return;
  }

  let baseUrl: string;
  const outHeaders = new Headers();
  const skipReqHeaders = new Set([
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'authorization',
    'x-api-key',
    'x-goog-api-key',
    'cookie',
  ]);
  for (const [k, v] of Object.entries(req.headers)) {
    if (!v || skipReqHeaders.has(k.toLowerCase())) continue;
    outHeaders.set(k, Array.isArray(v) ? v.join(', ') : v);
  }

  const targetSearch = new URLSearchParams(fullUrl.search);

  if (upstream === 'anthropic') {
    if (!entry.anthropicApiKey && !entry.anthropicBaseUrl) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Anthropic credential is not configured for this session' }));
      return;
    }
    baseUrl = sanitizeBaseUrl(entry.anthropicBaseUrl, 'https://api.anthropic.com');
    if (entry.anthropicApiKey) {
      outHeaders.set('x-api-key', entry.anthropicApiKey);
    }
  } else if (upstream === 'openai') {
    if (!entry.openaiApiKey && !entry.openaiBaseUrl) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'OpenAI credential is not configured for this session' }));
      return;
    }
    baseUrl = sanitizeBaseUrl(entry.openaiBaseUrl, 'https://api.openai.com/v1');
    if (entry.openaiApiKey) {
      outHeaders.set('authorization', `Bearer ${entry.openaiApiKey}`);
    }
  } else {
    if (!entry.geminiApiKey && !entry.geminiBaseUrl) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Gemini credential is not configured for this session' }));
      return;
    }
    baseUrl = sanitizeBaseUrl(entry.geminiBaseUrl, 'https://generativelanguage.googleapis.com');
    if (entry.geminiApiKey) {
      outHeaders.set('x-goog-api-key', entry.geminiApiKey);
      if (targetSearch.has('key')) {
        targetSearch.set('key', entry.geminiApiKey);
      }
    }
  }

  let subPath = rawSubPath.startsWith('/') ? rawSubPath : `/${rawSubPath}`;
  // Avoid /v1/v1/... or /v1beta/v1beta/... duplication when baseUrl already includes the version prefix
  if (baseUrl.endsWith('/v1') && subPath.startsWith('/v1/')) {
    subPath = subPath.slice(3);
  } else if (baseUrl.endsWith('/v1beta') && subPath.startsWith('/v1beta/')) {
    subPath = subPath.slice(7);
  }
  const queryStr = targetSearch.toString();
  const targetUrl = `${baseUrl}${subPath}${queryStr ? `?${queryStr}` : ''}`;

  // OpenCode Go / Zen gateways require a stable per-conversation session header
  if (/^https:\/\/([^/]+\.)?opencode\.ai(\/|$)/i.test(baseUrl) && !outHeaders.has('x-opencode-session')) {
    outHeaders.set('x-opencode-session', entry.conversationId);
  }

  try {
    const body = await readRawBody(req);
    const upstreamRes = await fetch(targetUrl, {
      method: req.method || 'GET',
      headers: outHeaders,
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(300_000),
    });

    const respHeaders: Record<string, string> = {};
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (
        lower === 'transfer-encoding' ||
        lower === 'connection' ||
        lower === 'content-encoding' ||
        lower === 'set-cookie'
      ) {
        return;
      }
      respHeaders[key] = value;
    });

    res.writeHead(upstreamRes.status, respHeaders);
    if (!upstreamRes.body) {
      res.end();
      return;
    }
    const readable = Readable.fromWeb(upstreamRes.body as never);
    readable.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    readable.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: `Upstream gateway error: ${err instanceof Error ? err.message : String(err)}`,
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function handleGatewayExpress(req: Request, res: Response): Promise<void> {
  await handleGatewayHttp(req, res);
}

export function getConversationSocketDir(conversationId: string): string {
  const safeConv = conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return resolve(SOCKETS_DIR, safeConv);
}

export async function ensureConversationSocketServer(
  conversationId: string,
  userId: string,
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<string> {
  const existing = socketServers.get(conversationId);
  if (existing && existsSync(existing.sockPath)) {
    return existing.sockDir;
  }
  if (existing) {
    await closeConversationSocketServer(conversationId);
  }

  const sockDir = getConversationSocketDir(conversationId);
  mkdirSync(sockDir, { recursive: true, mode: 0o755 });
  try {
    chmodSync(sockDir, 0o755);
  } catch {
    // ignore
  }
  const sockPath = resolve(sockDir, 'gateway.sock');
  if (existsSync(sockPath)) {
    rmSync(sockPath, { force: true });
  }

  const srv = http.createServer((req, res) => {
    const tagged = req as IncomingMessage & {
      ensembleSocketConvId?: string;
      ensembleSocketUserId?: string;
    };
    tagged.ensembleSocketConvId = conversationId;
    tagged.ensembleSocketUserId = userId;
    handler(req, res);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    srv.once('error', rejectListen);
    srv.listen(sockPath, () => {
      srv.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  try {
    chmodSync(sockPath, 0o666);
  } catch {
    // ignore
  }

  socketServers.set(conversationId, { server: srv, sockDir, sockPath });
  return sockDir;
}

export async function closeConversationSocketServer(conversationId: string): Promise<void> {
  const existing = socketServers.get(conversationId);
  if (!existing) return;
  socketServers.delete(conversationId);
  await new Promise<void>((resolveClose) => {
    existing.server.close(() => resolveClose());
  });
  // Only unlink the socket file itself; deleting the parent directory breaks
  // bind-mounts on live/reused containers because their /run/ensemble-ipc points
  // at the original host directory inode.
  try {
    rmSync(existing.sockPath, { force: true });
  } catch {
    // ignore
  }
}

export function removeConversationSocketDir(conversationId: string): void {
  const sockDir = getConversationSocketDir(conversationId);
  try {
    rmSync(sockDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

export async function closeAllSocketServers(): Promise<void> {
  const ids = Array.from(socketServers.keys());
  await Promise.all(ids.map((id) => closeConversationSocketServer(id)));
}
