import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Request, Response } from 'express';
import type { PortForward } from '../shared/types.js';
import { authenticateCookieHeader, parseCookies } from './auth.js';
import { getPortForwardById, getSiteSettings } from './db.js';
import { isDockerAvailable } from './acp-manager.js';

function authorizeForward(forward: PortForward, req: http.IncomingMessage): boolean {
  const settings = getSiteSettings();
  if (!settings.portForwardingEnabled || forward.status !== 'active') {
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

function getUpstreamHost(forward: PortForward): string {
  if (isDockerAvailable() && forward.containerName) {
    return forward.containerName;
  }
  return '127.0.0.1';
}

export function handleHttpPortProxy(req: Request, res: Response): void {
  const forwardId = String(req.params.forwardId || '');
  const forward = getPortForwardById(forwardId);
  if (!forward) {
    res.status(404).send('Forwarded endpoint not found');
    return;
  }

  if (!authorizeForward(forward, req)) {
    res.status(403).send('Forbidden: port forward is private or disabled');
    return;
  }

  const prefix = `/p/${forwardId}`;
  const rawUrl = req.originalUrl || req.url || '/';
  const subPath = rawUrl.startsWith(prefix) ? rawUrl.slice(prefix.length) || '/' : '/';

  // Persist share token cookie if provided via query param so sub-assets load
  const parsedUrl = new URL(rawUrl, 'http://localhost');
  const qToken = parsedUrl.searchParams.get('token');
  if (qToken && qToken === forward.shareToken) {
    res.cookie(`ensemble_pf_${forward.id}`, forward.shareToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: `/p/${forward.id}`,
      maxAge: 24 * 60 * 60 * 1000,
    });
  }

  const targetHost = getUpstreamHost(forward);
  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  delete headers.cookie;
  headers.host = `${targetHost}:${forward.containerPort}`;
  headers['x-forwarded-prefix'] = prefix;

  const proxyReq = http.request(
    {
      hostname: targetHost,
      port: forward.containerPort,
      path: subPath,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.status(proxyRes.statusCode ?? 502);
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        if (v !== undefined && k.toLowerCase() !== 'set-cookie') {
          res.setHeader(k, v);
        }
      }
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).send(`Upstream container port ${forward.containerPort} unavailable: ${err.message}`);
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
  if (!forward || !authorizeForward(forward, req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return true;
  }

  const targetHost = getUpstreamHost(forward);
  const subPath = match[2] || '/';
  const upstreamReq = http.request({
    hostname: targetHost,
    port: forward.containerPort,
    path: subPath,
    method: 'GET',
    headers: {
      ...req.headers,
      host: `${targetHost}:${forward.containerPort}`,
    },
  });

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    const rawHeaders = Object.entries(upstreamRes.headers)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
      .join('\r\n');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${rawHeaders}\r\n\r\n`);
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });

  upstreamReq.on('error', () => {
    socket.destroy();
  });
  upstreamReq.end();
  return true;
}
