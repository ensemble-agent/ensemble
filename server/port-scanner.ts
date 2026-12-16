import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import http from 'node:http';
import type { DetectedContainerPort } from '../shared/types.js';
import { getUserConversation, listUserPortForwards } from './db.js';
import { isDockerAvailable } from './acp-manager.js';

interface RawSocketEntry {
  port: number;
  address: string;
  loopbackOnly: boolean;
  inode: string;
}

function parseProcHexIp(hexIp: string, isV6: boolean): { address: string; loopbackOnly: boolean } {
  if (!isV6) {
    // Little-endian 32-bit IPv4 in /proc/net/tcp
    const n = parseInt(hexIp, 16);
    const a = n & 0xff;
    const b = (n >>> 8) & 0xff;
    const c = (n >>> 16) & 0xff;
    const d = (n >>> 24) & 0xff;
    const address = `${a}.${b}.${c}.${d}`;
    return { address, loopbackOnly: address === '127.0.0.1' };
  }
  const normalized = hexIp.toUpperCase();
  if (normalized === '00000000000000000000000000000000') {
    return { address: '::', loopbackOnly: false };
  }
  if (
    normalized === '00000000000000000000000001000000' ||
    normalized === '0000000000000000FFFF00000100007F'
  ) {
    return { address: '::1', loopbackOnly: true };
  }
  return { address: '::', loopbackOnly: false };
}

function parseProcNetFile(content: string, isV6: boolean): RawSocketEntry[] {
  const entries: RawSocketEntry[] = [];
  const lines = content.split('\n').slice(1);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    const localAddr = parts[1];
    const state = parts[3];
    const inode = parts[9];
    if (state !== '0A' || !localAddr) continue; // 0A = TCP_LISTEN
    const colon = localAddr.indexOf(':');
    if (colon <= 0) continue;
    const hexIp = localAddr.slice(0, colon);
    const hexPort = localAddr.slice(colon + 1);
    const port = parseInt(hexPort, 16);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const parsedIp = parseProcHexIp(hexIp, isV6);
    entries.push({
      port,
      address: parsedIp.address,
      loopbackOnly: parsedIp.loopbackOnly,
      inode: inode || '',
    });
  }
  return entries;
}

function resolveLocalProcessByInode(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let comm = 'server';
      try {
        comm = readFileSync(`/proc/${pid}/comm`, 'utf8').trim() || 'server';
      } catch {
        continue;
      }
      try {
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          try {
            const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
            const m = target.match(/^socket:\[(\d+)\]$/);
            if (m) map.set(m[1], comm);
          } catch {
            // ignore inaccessible fd
          }
        }
      } catch {
        // ignore inaccessible proc fd dir
      }
    }
  } catch {
    // ignore
  }
  return map;
}

function probeHttpLocal(port: number): Promise<{ isHttp: boolean; title: string | null }> {
  return new Promise((resolveProbe) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/', timeout: 350 },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          if (total < 4096) {
            chunks.push(chunk);
            total += chunk.length;
          }
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const m = body.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
          resolveProbe({ isHttp: true, title: m ? m[1].trim() : null });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolveProbe({ isHttp: false, title: null });
    });
    req.on('error', () => resolveProbe({ isHttp: false, title: null }));
  });
}

function execDockerScan(containerName: string): Promise<Array<Omit<DetectedContainerPort, 'forwardId'>>> {
  const inlineNode = `
const fs = require('node:fs');
const http = require('node:http');
function parseIp(hex, v6) {
  if (!v6) {
    const n = parseInt(hex, 16);
    const ip = [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255].join('.');
    return { ip, lo: ip === '127.0.0.1' };
  }
  const u = hex.toUpperCase();
  if (u === '00000000000000000000000000000000') return { ip: '::', lo: false };
  if (u === '00000000000000000000000001000000' || u === '0000000000000000FFFF00000100007F') return { ip: '::1', lo: true };
  return { ip: '::', lo: false };
}
const inodes = new Map();
try {
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\\d+$/.test(pid)) continue;
    let comm = 'server';
    try { comm = fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim() || 'server'; } catch {}
    try {
      for (const fd of fs.readdirSync('/proc/' + pid + '/fd')) {
        try {
          const l = fs.readlinkSync('/proc/' + pid + '/fd/' + fd);
          const m = l.match(/^socket:\\[(\\d+)\\]$/);
          if (m) inodes.set(m[1], comm);
        } catch {}
      }
    } catch {}
  }
} catch {}
const found = new Map();
for (const [p, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
  try {
    const lines = fs.readFileSync(p, 'utf8').split('\\n').slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\\s+/);
      if (cols.length < 10 || cols[3] !== '0A') continue;
      const idx = cols[1].indexOf(':');
      if (idx <= 0) continue;
      const port = parseInt(cols[1].slice(idx + 1), 16);
      if (!port) continue;
      const { ip, lo } = parseIp(cols[1].slice(0, idx), v6);
      const prev = found.get(port);
      const procName = inodes.get(cols[9]) || (prev ? prev.processName : 'server');
      found.set(port, {
        port,
        address: prev && !prev.loopbackOnly ? prev.address : ip,
        processName: procName,
        loopbackOnly: prev ? (prev.loopbackOnly && lo) : lo,
      });
    }
  } catch {}
}
Promise.all(Array.from(found.values()).map((item) => new Promise((res) => {
  const req = http.get({ hostname: '127.0.0.1', port: item.port, path: '/', timeout: 350 }, (r) => {
    let body = '';
    r.on('data', (c) => { if (body.length < 4096) body += c.toString('utf8'); });
    r.on('end', () => {
      const m = body.match(/<title[^>]*>([^<]{1,80})<\\/title>/i);
      res({ ...item, isHttp: true, title: m ? m[1].trim() : null });
    });
  });
  req.on('timeout', () => { req.destroy(); res({ ...item, isHttp: false, title: null }); });
  req.on('error', () => res({ ...item, isHttp: false, title: null }));
}))).then((list) => {
  list.sort((a, b) => Number(b.isHttp) - Number(a.isHttp) || a.port - b.port);
  process.stdout.write(JSON.stringify(list));
});
`;

  return new Promise((resolveScan) => {
    execFile(
      'docker',
      ['exec', containerName, 'node', '-e', inlineNode],
      { timeout: 5000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (!err && stdout) {
          try {
            const parsed = JSON.parse(stdout) as Array<Omit<DetectedContainerPort, 'forwardId'>>;
            resolveScan(Array.isArray(parsed) ? parsed : []);
            return;
          } catch {
            // fall through
          }
        }
        resolveScan([]);
      }
    );
  });
}

/**
 * Scans running TCP/HTTP servers inside a user's isolated chat container (or local sandbox in CI).
 * Enforces conversation ownership and annotates already-exposed port forwards.
 */
export async function scanConversationListeningPorts(
  conversationId: string,
  userId: string
): Promise<DetectedContainerPort[]> {
  const conv = getUserConversation(conversationId, userId);
  if (!conv) return [];

  const existingForwards = listUserPortForwards(userId, conversationId).filter(
    (f) => f.status === 'active'
  );
  const forwardByPort = new Map<number, string>();
  for (const f of existingForwards) {
    if (!forwardByPort.has(f.containerPort)) {
      forwardByPort.set(f.containerPort, f.id);
    }
  }

  let detected: Array<Omit<DetectedContainerPort, 'forwardId'>> = [];

  if (isDockerAvailable() && conv.containerName && conv.containerStatus === 'ready') {
    detected = await execDockerScan(conv.containerName);
  } else if (!isDockerAvailable()) {
    // Non-Docker local test/CI mode: scan local listening sockets on loopback/all interfaces
    const found = new Map<number, RawSocketEntry & { processName: string }>();
    const procMap = resolveLocalProcessByInode();
    const serverPort = Number(process.env.PORT || 3001);

    for (const [path, isV6] of [
      ['/proc/net/tcp', false],
      ['/proc/net/tcp6', true],
    ] as const) {
      if (!existsSync(path)) continue;
      const entries = parseProcNetFile(readFileSync(path, 'utf8'), isV6);
      for (const e of entries) {
        if (e.port === serverPort) continue;
        const prev = found.get(e.port);
        found.set(e.port, {
          ...e,
          address: prev && !prev.loopbackOnly ? prev.address : e.address,
          loopbackOnly: prev ? prev.loopbackOnly && e.loopbackOnly : e.loopbackOnly,
          inode: e.inode || prev?.inode || '',
          processName: procMap.get(e.inode) || prev?.processName || 'server',
        });
      }
    }

    detected = await Promise.all(
      Array.from(found.values()).map(async (item) => {
        const probe = await probeHttpLocal(item.port);
        return {
          port: item.port,
          address: item.address,
          processName: item.processName,
          isHttp: probe.isHttp,
          title: probe.title,
          loopbackOnly: item.loopbackOnly,
        };
      })
    );
    detected.sort((a, b) => Number(b.isHttp) - Number(a.isHttp) || a.port - b.port);
  }

  return detected.map((d) => ({
    ...d,
    forwardId: forwardByPort.get(d.port) ?? null,
  }));
}
