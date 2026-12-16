import type { IncomingMessage } from 'node:http';
import { getSiteSettings } from './db.js';

let lastObservedOrigin = '';
const conversationOrigins = new Map<string, string>();

export function extractOriginFromHeaders(
  headers: IncomingMessage['headers'],
  isTls = false
): string | null {
  const rawHost = headers['x-forwarded-host'] || headers.host;
  const hostStr = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  const host = (hostStr || '').split(',')[0]?.trim();
  if (!host || host.includes('/') || host.includes(' ')) return null;

  const rawProto = headers['x-forwarded-proto'];
  const protoStr = Array.isArray(rawProto) ? rawProto[0] : rawProto;
  const proto = (protoStr || '').split(',')[0]?.trim().toLowerCase() || (isTls ? 'https' : 'http');
  if (proto !== 'http' && proto !== 'https') return null;

  return `${proto}://${host}`;
}

export function recordExternalOrigin(req: IncomingMessage, conversationId?: string): string | null {
  if ((req as { ensembleSocketConvId?: string }).ensembleSocketConvId) {
    return null;
  }
  const encrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  const origin = extractOriginFromHeaders(req.headers, encrypted);
  if (!origin) return null;

  lastObservedOrigin = origin;
  if (conversationId) {
    conversationOrigins.set(conversationId, origin);
  }
  return origin;
}

export function setConversationOrigin(conversationId: string, origin: string | null | undefined): void {
  if (!conversationId || !origin) return;
  conversationOrigins.set(conversationId, origin);
  lastObservedOrigin = origin;
}

export function resolvePublicBaseUrl(conversationId?: string): string {
  const configured = getSiteSettings().publicBaseUrl?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (conversationId) {
    const convOrigin = conversationOrigins.get(conversationId);
    if (convOrigin) return convOrigin;
  }
  if (lastObservedOrigin) return lastObservedOrigin;
  return `http://localhost:${process.env.PORT ?? 3001}`;
}
