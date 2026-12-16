import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { UserPublic } from '../shared/types.js';
import { deleteSessionToken, getSessionUser } from './db.js';

export const SESSION_COOKIE_NAME = 'ensemble_session';
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ENC_PREFIX = 'enc:v1:';

let cachedSessionSecret: string | null = null;
let cachedCredentialKey: Buffer | null = null;

function getSessionSecret(): string {
  if (cachedSessionSecret) return cachedSessionSecret;
  if (process.env.ENSEMBLE_SESSION_SECRET) {
    cachedSessionSecret = process.env.ENSEMBLE_SESSION_SECRET;
    return cachedSessionSecret;
  }
  const dataDir = process.env.ENSEMBLE_DATA_DIR || resolve(process.cwd(), 'data');
  mkdirSync(dataDir, { recursive: true });
  const secretPath = resolve(dataDir, '.session-secret');
  if (existsSync(secretPath)) {
    cachedSessionSecret = readFileSync(secretPath, 'utf8').trim();
    return cachedSessionSecret;
  }
  const generated = randomBytes(32).toString('hex');
  writeFileSync(secretPath, generated, { mode: 0o600 });
  cachedSessionSecret = generated;
  return cachedSessionSecret;
}

function getCredentialKey(): Buffer {
  if (!cachedCredentialKey) {
    cachedCredentialKey = createHash('sha256').update(getSessionSecret()).digest();
  }
  return cachedCredentialKey;
}

/** LibreChat-inspired AES-256-GCM authenticated encryption for stored provider credentials. */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  if (plaintext.startsWith(ENC_PREFIX)) return plaintext;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getCredentialKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored: string | null | undefined): string | undefined {
  if (!stored) return undefined;
  if (!stored.startsWith(ENC_PREFIX)) return stored;
  const parts = stored.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) return undefined;
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const data = Buffer.from(parts[2], 'hex');
    const decipher = createDecipheriv('aes-256-gcm', getCredentialKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function signSessionToken(rawToken: string): string {
  const sig = createHmac('sha256', getSessionSecret()).update(rawToken).digest('hex');
  return `${rawToken}.${sig}`;
}

export function verifySignedToken(signed: string | undefined): string | null {
  if (!signed) return null;
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const raw = signed.slice(0, dot);
  const sig = signed.slice(dot + 1);
  const expected = createHmac('sha256', getSessionSecret()).update(raw).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return raw;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = decodeURIComponent(part.slice(0, idx).trim());
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

export function authenticateCookieHeader(cookieHeader: string | undefined): UserPublic | null {
  const cookies = parseCookies(cookieHeader);
  const rawToken = verifySignedToken(cookies[SESSION_COOKIE_NAME]);
  if (!rawToken) return null;
  return getSessionUser(rawToken);
}

export function setSessionCookie(res: Response, rawToken: string): void {
  const signed = signSessionToken(rawToken);
  res.cookie(SESSION_COOKIE_NAME, signed, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.ENSEMBLE_COOKIE_SECURE === '1',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearSessionCookie(res: Response, cookieHeader: string | undefined): void {
  const cookies = parseCookies(cookieHeader);
  const rawToken = verifySignedToken(cookies[SESSION_COOKIE_NAME]);
  if (rawToken) {
    deleteSessionToken(rawToken);
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
}

export function maskSecret(secret?: string | null): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

export interface AuthedRequest extends Request {
  user?: UserPublic;
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function authRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    next();
    return;
  }
  if (bucket.count >= 30) {
    res.status(429).json({ error: 'Too many authentication attempts. Please wait a minute.' });
    return;
  }
  bucket.count += 1;
  next();
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const user = authenticateCookieHeader(req.headers.cookie);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const user = req.user ?? authenticateCookieHeader(req.headers.cookie);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  req.user = user;
  next();
}

/** Issues an HMAC-signed MCP session token scoped strictly to one (conversationId, userId). */
export function createMcpSessionToken(conversationId: string, userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ conversationId, userId, iat: Date.now() }),
    'utf8'
  ).toString('base64url');
  const sig = createHmac('sha256', getSessionSecret()).update(`mcp:${payload}`).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyMcpSessionToken(
  token: string | undefined
): { conversationId: string; userId: string } | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', getSessionSecret()).update(`mcp:${payload}`).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      conversationId?: string;
      userId?: string;
    };
    if (!parsed.conversationId || !parsed.userId) return null;
    return { conversationId: parsed.conversationId, userId: parsed.userId };
  } catch {
    return null;
  }
}
