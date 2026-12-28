import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import http from 'node:http';
import { Duplex } from 'node:stream';
import type { Request, Response } from 'express';
import type { PortForward } from '../shared/types.js';
import { authenticateCookieHeader, parseCookies } from './auth.js';
import { getPortForwardById, getSiteSettings } from './db.js';
import { isDockerAvailable, recordConversationContainerActivity } from './acp-manager.js';
import { getBlockedInternalPorts } from './port-scanner.js';

const SANDBOX_UID = 10002;
const SANDBOX_GID = 10002;
const ACP_UID = 10001;

function buildInlineDialScript(port: number): string {
  return `
const fs = require('node:fs');
const net = require('node:net');
const PORT = ${port};
const SANDBOX_UID = ${SANDBOX_UID};
const ACP_UID = ${ACP_UID};
function isLo(hex, v6) {
  if (!v6) {
    const n = parseInt(hex, 16);
    return (n & 255) === 127 && ((n >>> 8) & 255) === 0 && ((n >>> 16) & 255) === 0 && ((n >>> 24) & 255) === 1;
  }
  const u = hex.toUpperCase();
  return u === '00000000000000000000000001000000' || u === '0000000000000000FFFF00000100007F';
}
let sawListener = false;
let sawAllowed = false;
let sawV4 = false;
let sawV6 = false;
for (const [p, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
  try {
    const lines = fs.readFileSync(p, 'utf8').split('\\n').slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\\s+/);
      if (cols.length < 10 || cols[3] !== '0A') continue;
      const idx = cols[1].indexOf(':');
      if (idx <= 0) continue;
      if (parseInt(cols[1].slice(idx + 1), 16) !== PORT) continue;
      sawListener = true;
      if (v6) sawV6 = true; else sawV4 = true;
      const uid = Number(cols[7]);
      if (uid === SANDBOX_UID) {
        sawAllowed = true;
      } else if (uid === ACP_UID) {
        const lo = isLo(cols[1].slice(0, idx), v6);
        if (!lo || PORT < 32768) sawAllowed = true;
      }
    }
  } catch {}
}
if (sawListener && !sawAllowed) {
  process.stderr.write('Refused: port ' + PORT + ' belongs to an internal service\\n');
  process.exit(1);
}
if (!sawListener) {
  process.stderr.write('Nothing is listening on port ' + PORT + ' (checked 127.0.0.1 and ::1)\\n');
  process.exit(1);
}
const hosts = sawV6 && !sawV4 ? ['::1', '127.0.0.1'] : ['127.0.0.1', '::1'];
const tried = [];
function dial(list) {
  const [host, ...rest] = list;
  tried.push(host);
  const sock = net.connect({ host, port: PORT });
  const onInitErr = (err) => {
    if ((err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL') && rest.length > 0) {
      sock.destroy();
      dial(rest);
      return;
    }
    if (err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL') {
      process.stderr.write('Nothing is listening on port ' + PORT + ' (tried ' + tried.join(' and ') + ')\\n');
      process.exit(1);
    }
    process.stderr.write(err.message + '\\n');
    process.exit(1);
  };
  sock.once('error', onInitErr);
  sock.once('connect', () => {
    sock.off('error', onInitErr);
    sock.on('error', (err) => {
      process.stderr.write(err.message + '\\n');
      process.exit(1);
    });
    process.stdin.pipe(sock, { end: false });
    process.stdin.on('end', () => sock.end());
    sock.pipe(process.stdout);
    sock.on('end', () => process.stdout.end(() => process.exit(0)));
  });
}
dial(hosts);
`;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

function collectHopByHopHeaders(headers: http.IncomingHttpHeaders): Set<string> {
  const skip = new Set(HOP_BY_HOP_HEADERS);
  const conn = headers.connection;
  const values = Array.isArray(conn) ? conn : typeof conn === 'string' ? [conn] : [];
  for (const val of values) {
    for (const token of val.split(',')) {
      const clean = token.trim().toLowerCase();
      if (clean) skip.add(clean);
    }
  }
  return skip;
}

class ExecSocketDuplex extends Duplex {
  private child: ChildProcessWithoutNullStreams;
  private stderrBuf = '';
  private port: number;
  private idleTimer: NodeJS.Timeout | null = null;
  private stdoutEnded = false;
  private exitSettled = false;
  connecting = false;

  constructor(containerName: string, port: number) {
    super();
    this.port = port;
    this.child = spawn(
      'docker',
      [
        'exec',
        '-i',
        '--user',
        `${SANDBOX_UID}:${SANDBOX_GID}`,
        containerName,
        'node',
        '-e',
        buildInlineDialScript(port),
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    this.child.stdin.on('error', () => {
      // ignore broken pipe on teardown
    });

    this.child.stderr.on('data', (chunk: Buffer) => {
      if (this.stderrBuf.length < 1024) {
        this.stderrBuf += chunk.toString('utf8');
      }
    });

    this.child.stdout.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) {
        this.child.stdout.pause();
      }
    });

    this.child.stdout.on('end', () => {
      this.stdoutEnded = true;
      if (this.exitSettled && !this.readableEnded && !this.destroyed) {
        this.push(null);
      }
    });

    this.child.on('error', (err) => {
      this.exitSettled = true;
      this.destroy(err);
    });

    this.child.on('exit', (code) => {
      this.exitSettled = true;
      if (code && code !== 0 && !this.destroyed) {
        const msg = this.stderrBuf.trim() || `Port dial exited with code ${code}`;
        this.destroy(new Error(msg));
      } else if (this.stdoutEnded && !this.readableEnded && !this.destroyed) {
        this.push(null);
      }
    });
  }

  override _read(): void {
    this.child.stdout.resume();
  }

  override _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.destroyed || this.child.stdin.destroyed) {
      callback(new Error('Container port tunnel closed'));
      return;
    }
    this.child.stdin.write(chunk, encoding, callback);
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (this.child.stdin.destroyed) {
      callback();
      return;
    }
    this.child.stdin.end(() => callback());
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      this.child.stdin.destroy();
      this.child.stdout.destroy();
      this.child.stderr.destroy();
      if (!this.child.killed && this.child.exitCode === null) {
        this.child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
    callback(error);
  }

  setTimeout(msecs: number, callback?: () => void): this {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (msecs > 0) {
      this.idleTimer = setTimeout(() => {
        this.emit('timeout');
        if (callback) callback();
      }, msecs);
      this.idleTimer.unref();
    }
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(): this {
    return this;
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  address() {
    return { port: this.port, family: 'IPv4', address: '127.0.0.1' };
  }
}

function authorizeForward(forward: PortForward, req: http.IncomingMessage): boolean {
  const settings = getSiteSettings();
  if (!settings.portForwardingEnabled || forward.status !== 'active') {
    return false;
  }
  if (forward.expiresAt && forward.expiresAt <= Date.now()) {
    return false;
  }

  const user = authenticateCookieHeader(req.headers.cookie);
  if (user && (user.id === forward.userId || user.role === 'admin')) {
    return true;
  }

  if (forward.publicAccess) {
    return true;
  }

  const url = new URL(req.url || '/', 'http://localhost');
  const queryToken = url.searchParams.get('token');
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[`ensemble_pf_${forward.id}`];

  return queryToken === forward.shareToken || cookieToken === forward.shareToken;
}

function useContainerTunnel(forward: PortForward): boolean {
  return Boolean(
    isDockerAvailable() &&
      forward.containerName &&
      forward.containerName.startsWith('ensemble-chat-')
  );
}

export function handleHttpPortProxy(req: Request, res: Response): void {
  const forwardId = String(req.params.forwardId || '');
  const forward = getPortForwardById(forwardId);
  if (!forward) {
    res.status(404).send('Forwarded endpoint not found');
    return;
  }

  if (getBlockedInternalPorts().has(forward.containerPort)) {
    res.status(403).send('Forbidden: internal port cannot be proxied');
    return;
  }

  if (!authorizeForward(forward, req)) {
    res.status(403).send('Forbidden: port forward is private or disabled');
    return;
  }
  recordConversationContainerActivity(forward.conversationId);

  const prefix = `/p/${forwardId}`;
  const rawUrl = req.originalUrl || req.url || '/';
  const parsedUrl = new URL(rawUrl, 'http://localhost');

  // Persist share token cookie if provided via query param so sub-assets load
  const qToken = parsedUrl.searchParams.get('token');
  if (qToken && qToken === forward.shareToken) {
    res.cookie(`ensemble_pf_${forward.id}`, forward.shareToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: `/p/${forward.id}`,
      maxAge: 24 * 60 * 60 * 1000,
    });
  }

  // Ensure trailing slash on base forward path so relative links (e.g. styles.css) resolve inside /p/:id/
  if ((req.method === 'GET' || req.method === 'HEAD') && parsedUrl.pathname === prefix) {
    res.redirect(302, `${prefix}/${parsedUrl.search}`);
    return;
  }

  const subPath = rawUrl.startsWith(prefix) ? rawUrl.slice(prefix.length) || '/' : '/';

  const reqHopSkip = collectHopByHopHeaders(req.headers);
  const headers: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (v !== undefined && lower !== 'cookie' && !reqHopSkip.has(lower)) {
      headers[k] = v;
    }
  }
  headers.host = `127.0.0.1:${forward.containerPort}`;
  headers.connection = 'close';
  headers['x-forwarded-prefix'] = prefix;

  const reqOptions: http.RequestOptions = {
    hostname: '127.0.0.1',
    port: forward.containerPort,
    path: subPath,
    method: req.method,
    headers,
  };
  if (useContainerTunnel(forward)) {
    reqOptions.createConnection = () => new ExecSocketDuplex(forward.containerName, forward.containerPort);
  }

  const proxyReq = http.request(reqOptions, (proxyRes) => {
    const resHopSkip = collectHopByHopHeaders(proxyRes.headers);
    res.status(proxyRes.statusCode ?? 502);
    for (const [k, v] of Object.entries(proxyRes.headers)) {
      const lower = k.toLowerCase();
      if (v !== undefined && lower !== 'set-cookie' && !resHopSkip.has(lower)) {
        res.setHeader(k, v);
      }
    }
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).send(`Upstream container port ${forward.containerPort} unavailable: ${err.message}`);
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      proxyReq.destroy();
    }
  });

  req.pipe(proxyReq);
}

export function handleWsPortProxy(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const urlPath = req.url || '';
  const match = /^\/p\/([^/?]+)(\/.*)?$/.exec(urlPath);
  if (!match) return false;

  const forwardId = match[1];
  const forward = getPortForwardById(forwardId);
  if (!forward || !authorizeForward(forward, req) || getBlockedInternalPorts().has(forward.containerPort)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return true;
  }
  recordConversationContainerActivity(forward.conversationId);

  const subPath = match[2] || '/';
  const wsHeaders: http.OutgoingHttpHeaders = {
    ...req.headers,
    host: `127.0.0.1:${forward.containerPort}`,
  };
  delete wsHeaders.cookie;

  const reqOptions: http.RequestOptions = {
    hostname: '127.0.0.1',
    port: forward.containerPort,
    path: subPath,
    method: 'GET',
    headers: wsHeaders,
  };
  if (useContainerTunnel(forward)) {
    reqOptions.createConnection = () => new ExecSocketDuplex(forward.containerName, forward.containerPort);
  }

  const upstreamReq = http.request(reqOptions);

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    const rawHeaders = Object.entries(upstreamRes.headers)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
      .join('\r\n');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${rawHeaders}\r\n\r\n`);
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.on('error', () => socket.destroy());
    socket.on('error', () => upstreamSocket.destroy());
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });

  upstreamReq.on('error', () => {
    socket.destroy();
  });
  upstreamReq.end();
  return true;
}
