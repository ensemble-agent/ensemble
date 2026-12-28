import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { resolve } from 'node:path';
import { DATA_DIR } from '../db.js';

export const BROWSER_BOOTSTRAP_HOST_DIR = resolve(DATA_DIR, 'browser');
export const BROWSER_BOOTSTRAP_CONTAINER_PATH = '/opt/ensemble-browser/bootstrap.mjs';

const PRIVATE_RANGES = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv6');
}

export function isPrivateIpAddress(address: string): boolean {
  let ip = address.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);

  const family = isIP(ip);
  if (family === 4) return PRIVATE_RANGES.check(ip, 'ipv4');
  if (family !== 6) return false;

  const dotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return PRIVATE_RANGES.check(dotted[1], 'ipv4');

  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    const v4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
    return PRIVATE_RANGES.check(v4, 'ipv4');
  }
  return PRIVATE_RANGES.check(ip, 'ipv6');
}

export function isBlockedBrowserHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (isIP(host)) return isPrivateIpAddress(host);
  return false;
}

/**
 * Self-contained bootstrap script mounted read-only into each per-chat
 * Playwright sidecar container.
 *
 * Responsibilities inside the isolated container:
 * 1. Optional egress-filtering HTTP/CONNECT proxy on 127.0.0.1:3128 blocking
 *    loopback, RFC1918, link-local, metadata, and private IPv6 destinations
 *    unless ALLOW_PRIVATE_URLS=1.
 * 2. Launch Chromium with --remote-debugging-port=9222 on 127.0.0.1.
 * 3. Expose a Host-header-rewriting CDP proxy on 0.0.0.0:9223 (internal Docker
 *    network only — never published to the host) so Ensemble can stream CDP
 *    screencasts and forward user input.
 * 4. Launch @playwright/mcp on 0.0.0.0:8931 connected to the same Chromium
 *    instance via --cdp-endpoint http://127.0.0.1:9222.
 */
const BOOTSTRAP_SCRIPT = String.raw`#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readdirSync } from 'node:fs';
import http from 'node:http';
import net, { BlockList, isIP } from 'node:net';
import { join } from 'node:path';

const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_URLS === '1';
const VIEWPORT = process.env.BROWSER_VIEWPORT || '1280x960';
const [VIEW_W, VIEW_H] = VIEWPORT.split('x').map((n, i) => Math.max(320, Number(n) || (i === 0 ? 1280 : 960)));
const CDP_INTERNAL_PORT = 9222;
const CDP_PROXY_PORT = 9223;
const MCP_PORT = 8931;
const EGRESS_PROXY_PORT = 3128;

const PRIVATE_RANGES = new BlockList();
for (const [n, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) PRIVATE_RANGES.addSubnet(n, p, 'ipv4');
for (const [n, p] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32],
]) PRIVATE_RANGES.addSubnet(n, p, 'ipv6');

function isPrivateIp(address) {
  let ip = String(address || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  const family = isIP(ip);
  if (family === 4) return PRIVATE_RANGES.check(ip, 'ipv4');
  if (family !== 6) return false;
  const dotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted && isIP(dotted[1]) === 4) return PRIVATE_RANGES.check(dotted[1], 'ipv4');
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return PRIVATE_RANGES.check((hi >> 8) + '.' + (hi & 255) + '.' + (lo >> 8) + '.' + (lo & 255), 'ipv4');
  }
  return PRIVATE_RANGES.check(ip, 'ipv6');
}

async function resolvePublicIp(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new Error('Empty hostname');
  if (ALLOW_PRIVATE) return host;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    throw new Error('Blocked local hostname: ' + host);
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Blocked private IP: ' + host);
    return host;
  }
  const addrs = await lookup(host, { all: true, verbatim: true });
  if (!addrs.length) throw new Error('DNS lookup returned no addresses');
  for (const entry of addrs) {
    if (isPrivateIp(entry.address)) {
      throw new Error('Blocked host resolving to private IP: ' + host);
    }
  }
  return addrs[0].address;
}

function startEgressProxy() {
  return new Promise((resolveReady, rejectReady) => {
    const srv = http.createServer(async (req, res) => {
      try {
        const target = new URL(req.url || '');
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
          res.writeHead(403);
          res.end('Protocol blocked');
          return;
        }
        const ip = await resolvePublicIp(target.hostname);
        const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
        const headers = { ...req.headers };
        delete headers['proxy-connection'];
        const upstream = http.request(
          {
            host: ip,
            port,
            method: req.method,
            path: target.pathname + target.search,
            headers: { ...headers, host: target.host },
          },
          (upRes) => {
            res.writeHead(upRes.statusCode || 502, upRes.headers);
            upRes.pipe(res);
          }
        );
        upstream.on('error', () => {
          if (!res.headersSent) res.writeHead(502);
          res.end('Bad gateway');
        });
        req.pipe(upstream);
      } catch (err) {
        if (!res.headersSent) res.writeHead(403, { 'content-type': 'text/plain' });
        res.end('Blocked by egress policy: ' + (err && err.message ? err.message : 'forbidden'));
      }
    });

    srv.on('connect', async (req, clientSocket, head) => {
      try {
        const raw = req.url || '';
        let host = '';
        let port = 443;
        if (raw.startsWith('[')) {
          const end = raw.indexOf(']');
          host = raw.slice(1, end);
          const rest = raw.slice(end + 1);
          if (rest.startsWith(':')) port = Number(rest.slice(1)) || 443;
        } else {
          const idx = raw.lastIndexOf(':');
          host = idx > 0 ? raw.slice(0, idx) : raw;
          port = idx > 0 ? Number(raw.slice(idx + 1)) || 443 : 443;
        }
        const ip = await resolvePublicIp(host);
        const upstream = net.connect(port, ip, () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head && head.length) upstream.write(head);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        upstream.on('error', () => {
          clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        });
        clientSocket.on('error', () => upstream.destroy());
      } catch {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      }
    });

    srv.on('error', rejectReady);
    srv.listen(EGRESS_PROXY_PORT, '127.0.0.1', () => resolveReady(srv));
  });
}

function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH && existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright';
  if (existsSync(base)) {
    const dirs = readdirSync(base)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = join(base, dir, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
    const headlessDirs = readdirSync(base)
      .filter((d) => d.startsWith('chromium_headless_shell-'))
      .sort()
      .reverse();
    for (const dir of headlessDirs) {
      for (const rel of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/headless_shell']) {
        const candidate = join(base, dir, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('Chromium executable not found under ' + base);
}

async function waitForCdp(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + CDP_INTERNAL_PORT + '/json/version');
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Chromium CDP failed to become ready');
}

function startCdpProxy() {
  const srv = http.createServer((req, res) => {
    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: CDP_INTERNAL_PORT,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: '127.0.0.1:' + CDP_INTERNAL_PORT },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );
    proxyReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end('CDP unavailable');
    });
    req.pipe(proxyReq);
  });

  srv.on('upgrade', (req, clientSocket, head) => {
    const upstream = net.connect(CDP_INTERNAL_PORT, '127.0.0.1', () => {
      const lines = [req.method + ' ' + req.url + ' HTTP/1.1'];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const v = req.rawHeaders[i + 1];
        const lower = k.toLowerCase();
        if (lower === 'host') {
          lines.push('Host: 127.0.0.1:' + CDP_INTERNAL_PORT);
        } else if (lower === 'origin') {
          continue;
        } else {
          lines.push(k + ': ' + v);
        }
      }
      lines.push('', '');
      upstream.write(lines.join('\r\n'));
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });

  srv.listen(CDP_PROXY_PORT, '0.0.0.0');
  return srv;
}

const children = [];
let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const ch of children) {
    try { ch.kill('SIGTERM'); } catch {}
  }
  setTimeout(() => process.exit(code), 1000).unref();
}
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

async function main() {
  if (!ALLOW_PRIVATE) {
    await startEgressProxy();
    console.error('[ensemble-browser] egress guard proxy listening on 127.0.0.1:' + EGRESS_PROXY_PORT);
  }
  const chromiumPath = findChromium();
  console.error('[ensemble-browser] launching chromium:', chromiumPath);
  const chromeArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-default-apps',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=' + CDP_INTERNAL_PORT,
    '--remote-debugging-address=127.0.0.1',
    '--window-size=' + VIEW_W + ',' + (VIEW_H + 200),
    '--user-data-dir=/tmp/ensemble-chrome-profile',
  ];
  if (!ALLOW_PRIVATE) {
    chromeArgs.push('--proxy-server=http://127.0.0.1:' + EGRESS_PROXY_PORT);
    chromeArgs.push('--proxy-bypass-list=<-loopback>');
  }
  chromeArgs.push('about:blank');

  const chrome = spawn(chromiumPath, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(chrome);
  chrome.stderr.on('data', (chunk) => process.stderr.write(chunk));
  chrome.on('exit', (code) => {
    console.error('[ensemble-browser] chromium exited with code', code);
    shutdown(code ?? 1);
  });

  await waitForCdp();
  startCdpProxy();
  console.error('[ensemble-browser] CDP proxy ready on 0.0.0.0:' + CDP_PROXY_PORT);

  const mcpArgs = [
    '/app/cli.js',
    '--cdp-endpoint', 'http://127.0.0.1:' + CDP_INTERNAL_PORT,
    '--port', String(MCP_PORT),
    '--host', '0.0.0.0',
    '--allowed-hosts', '*',
    '--shared-browser-context',
    '--viewport-size', VIEW_W + 'x' + VIEW_H,
  ];
  const mcp = spawn(process.execPath, mcpArgs, { stdio: ['ignore', 'inherit', 'inherit'] });
  children.push(mcp);
  mcp.on('exit', (code) => {
    console.error('[ensemble-browser] playwright-mcp exited with code', code);
    shutdown(code ?? 1);
  });
}

main().catch((err) => {
  console.error('[ensemble-browser] fatal:', err);
  shutdown(1);
});
`;

export function ensureBrowserBootstrapScript(): string {
  mkdirSync(BROWSER_BOOTSTRAP_HOST_DIR, { recursive: true });
  const scriptPath = resolve(BROWSER_BOOTSTRAP_HOST_DIR, 'bootstrap.mjs');
  writeFileSync(scriptPath, BOOTSTRAP_SCRIPT, { mode: 0o644 });
  try {
    chmodSync(scriptPath, 0o644);
  } catch {
    // ignore
  }
  return scriptPath;
}
