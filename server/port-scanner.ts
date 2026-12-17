import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import http from 'node:http';
import type { DetectedContainerPort } from '../shared/types.js';
import { getSiteSettings, getUserConversation, listUserPortForwards } from './db.js';
import { isDockerAvailable } from './acp-manager.js';

const SANDBOX_UID = 10002;
const ACP_UID = 10001;

interface RawSocketEntry {
  port: number;
  address: string;
  loopbackOnly: boolean;
  uid: number;
  inode: string;
}

export function getBlockedInternalPorts(): Set<number> {
  const blocked = new Set<number>([18080, 22]);
  try {
    const raw = getSiteSettings().blockedPortForwards || '';
    for (const part of raw.split(/[\s,]+/)) {
      const n = Number(part.trim());
      if (Number.isInteger(n) && n >= 1 && n <= 65535) {
        blocked.add(n);
      }
    }
  } catch {
    // ignore if settings unavailable during early boot
  }
  return blocked;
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
    const uid = Number(parts[7]);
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
      uid: Number.isFinite(uid) ? uid : -1,
      inode: inode || '',
    });
  }
  return entries;
}

interface ProcInfo {
  comm: string;
  cmdline: string;
}

const SYSTEM_DAEMON_COMMS = new Set([
  'sshd',
  'systemd',
  'systemd-resolve',
  'systemd-timesyn',
  'dbus-daemon',
  'dockerd',
  'containerd',
  'containerd-shim',
  'rpcbind',
  'avahi-daemon',
  'cupsd',
  'cron',
  'dhclient',
  'dnsmasq',
  'ntpd',
  'chronyd',
  'container-init',
  'acp-exec',
]);

const HARNESS_BINARY_RE =
  /(?:^|[\s/])(antigravity|agy|claude-acp|claude-code|codex-acp|codex|opencode|gemini|qwen-code|goose|mistral-vibe|auggie|kiro-cli|cursor-agent)(?:[\s/]|$)/i;

/** Returns true when a listening port belongs to internal container plumbing, OS daemons, or ACP harnesses itself. */
export function isSystemOrHarnessPort(port: number, comm: string, cmdline: string): boolean {
  if (getBlockedInternalPorts().has(port)) return true;
  const lcComm = (comm || '').trim().toLowerCase();
  const lcCmd = (cmdline || '').trim().toLowerCase();
  if (SYSTEM_DAEMON_COMMS.has(lcComm)) return true;
  if (
    lcCmd.includes('/opt/acp-sandbox/') ||
    lcCmd.includes('/opt/acp-tools/') ||
    lcCmd.includes('/opt/ensemble-mcp/') ||
    lcCmd.includes('/var/lib/ensemble-acp/') ||
    lcCmd.includes('container-init.js') ||
    lcCmd.includes('demo-acp-agent') ||
    lcCmd.includes('bridge.mjs') ||
    lcCmd.includes('acp-exec') ||
    lcCmd.includes('language_server')
  ) {
    return true;
  }
  // Filter ACP harness runtime listeners (e.g. OAuth loopback callbacks / internal agent RPCs)
  // while keeping user-launched dev servers in /workspace.
  if (!lcCmd.includes('/workspace/') && (HARNESS_BINARY_RE.test(lcCmd) || /\s--acp(?:\s|$)/.test(lcCmd))) {
    return true;
  }
  return false;
}

function resolveLocalProcessByInode(): Map<string, ProcInfo> {
  const map = new Map<string, ProcInfo>();
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let comm = 'server';
      let cmdline = '';
      try {
        comm = readFileSync(`/proc/${pid}/comm`, 'utf8').trim() || 'server';
      } catch {
        continue;
      }
      try {
        cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim();
      } catch {
        cmdline = '';
      }
      try {
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          try {
            const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
            const m = target.match(/^socket:\[(\d+)\]$/);
            if (m) map.set(m[1], { comm, cmdline });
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
  const blockedList = Array.from(getBlockedInternalPorts());
  const inlineNode = `
const fs = require('node:fs');
const http = require('node:http');
const SYS_COMMS = new Set(${JSON.stringify(Array.from(SYSTEM_DAEMON_COMMS))});
const BLOCKED_PORTS = new Set(${JSON.stringify(blockedList)});
const HARNESS_RE = ${HARNESS_BINARY_RE.toString()};
const SANDBOX_UID = ${SANDBOX_UID};
const ACP_UID = ${ACP_UID};
function isFiltered(port, comm, cmd) {
  if (BLOCKED_PORTS.has(port)) return true;
  const lcComm = (comm || '').trim().toLowerCase();
  const lcCmd = (cmd || '').trim().toLowerCase();
  if (SYS_COMMS.has(lcComm)) return true;
  if (
    lcCmd.includes('/opt/acp-sandbox/') ||
    lcCmd.includes('/opt/acp-tools/') ||
    lcCmd.includes('/opt/ensemble-mcp/') ||
    lcCmd.includes('/var/lib/ensemble-acp/') ||
    lcCmd.includes('container-init.js') ||
    lcCmd.includes('demo-acp-agent') ||
    lcCmd.includes('bridge.mjs') ||
    lcCmd.includes('acp-exec') ||
    lcCmd.includes('language_server')
  ) return true;
  if (!lcCmd.includes('/workspace/') && (HARNESS_RE.test(lcCmd) || /\\s--acp(?:\\s|$)/.test(lcCmd))) return true;
  return false;
}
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
    let cmd = '';
    try { comm = fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim() || 'server'; } catch { continue; }
    try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\\0+/g, ' ').trim(); } catch {}
    try {
      for (const fd of fs.readdirSync('/proc/' + pid + '/fd')) {
        try {
          const l = fs.readlinkSync('/proc/' + pid + '/fd/' + fd);
          const m = l.match(/^socket:\\[(\\d+)\\]$/);
          if (m) inodes.set(m[1], { comm, cmd });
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
      const socketUid = Number(cols[7]);
      if (socketUid !== SANDBOX_UID && socketUid !== ACP_UID) continue;
      const { ip, lo } = parseIp(cols[1].slice(0, idx), v6);
      const info = inodes.get(cols[9]);
      if (info) {
        if (isFiltered(port, info.comm, info.cmdline)) continue;
      } else {
        // Processes with PR_SET_DUMPABLE=0 (such as ACP child shells before image rebuild)
        // hide /proc/<pid>/fd from UID 10002. Never auto-expose ephemeral loopback RPC ports.
        if (socketUid !== ACP_UID || BLOCKED_PORTS.has(port) || (lo && port >= 32768)) continue;
      }
      const procName = info ? info.comm : 'server';
      const prev = found.get(port);
      found.set(port, {
        port,
        address: prev && !prev.loopbackOnly ? prev.address : ip,
        processName: procName,
        loopbackOnly: prev ? (prev.loopbackOnly && lo) : lo,
        isUnresolvedAcp: prev ? Boolean(prev.isUnresolvedAcp && !info) : !info,
        v6: prev ? (prev.v6 || v6) : v6,
      });
    }
  } catch {}
}
function probePort(item, host) {
  return new Promise((res) => {
    const req = http.get({ hostname: host, port: item.port, path: '/', timeout: 350 }, (r) => {
      let body = '';
      r.on('data', (c) => { if (body.length < 4096) body += c.toString('utf8'); });
      r.on('end', () => {
        const m = body.match(/<title[^>]*>([^<]{1,80})<\\/title>/i);
        res({ ...item, isHttp: true, title: m ? m[1].trim() : null });
      });
    });
    req.on('timeout', () => { req.destroy(); res(null); });
    req.on('error', () => res(null));
  });
}
Promise.all(Array.from(found.values()).map(async (item) => {
  const hosts = item.v6 ? ['127.0.0.1', '::1'] : ['127.0.0.1'];
  for (const h of hosts) {
    const hit = await probePort(item, h);
    if (hit) return hit;
  }
  return { ...item, isHttp: false, title: null };
})).then((list) => {
  const visible = list
    .filter((item) => !item.isUnresolvedAcp || !item.loopbackOnly || item.isHttp)
    .map(({ isUnresolvedAcp, v6, ...rest }) => rest);
  visible.sort((a, b) => Number(b.isHttp) - Number(a.isHttp) || a.port - b.port);
  process.stdout.write(JSON.stringify(visible));
});
`;

  return new Promise((resolveScan) => {
    execFile(
      'docker',
      ['exec', '--user', `${SANDBOX_UID}:${SANDBOX_UID}`, containerName, 'node', '-e', inlineNode],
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
        const info = procMap.get(e.inode);
        const procName = info?.comm || 'server';
        const procCmd = info?.cmdline || '';
        if (isSystemOrHarnessPort(e.port, procName, procCmd)) continue;
        const prev = found.get(e.port);
        found.set(e.port, {
          ...e,
          address: prev && !prev.loopbackOnly ? prev.address : e.address,
          loopbackOnly: prev ? prev.loopbackOnly && e.loopbackOnly : e.loopbackOnly,
          inode: e.inode || prev?.inode || '',
          processName: info?.comm || prev?.processName || 'server',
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

function checkDockerPortAllowed(containerName: string, targetPort: number): Promise<{ allowed: boolean; reason?: string }> {
  const blockedList = Array.from(getBlockedInternalPorts());
  const inlineNode = `
const fs = require('node:fs');
const SYS_COMMS = new Set(${JSON.stringify(Array.from(SYSTEM_DAEMON_COMMS))});
const BLOCKED_PORTS = new Set(${JSON.stringify(blockedList)});
const HARNESS_RE = ${HARNESS_BINARY_RE.toString()};
const SANDBOX_UID = ${SANDBOX_UID};
const ACP_UID = ${ACP_UID};
const TARGET = ${targetPort};
if (BLOCKED_PORTS.has(TARGET)) {
  process.stdout.write(JSON.stringify({ allowed: false, reason: 'Port ' + TARGET + ' is a reserved internal port and cannot be exposed.' }));
  process.exit(0);
}
const inodes = new Map();
try {
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\\d+$/.test(pid)) continue;
    let comm = 'server';
    let cmd = '';
    try { comm = fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim() || 'server'; } catch { continue; }
    try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\\0+/g, ' ').trim(); } catch {}
    try {
      for (const fd of fs.readdirSync('/proc/' + pid + '/fd')) {
        try {
          const l = fs.readlinkSync('/proc/' + pid + '/fd/' + fd);
          const m = l.match(/^socket:\\[(\\d+)\\]$/);
          if (m) inodes.set(m[1], { comm, cmd });
        } catch {}
      }
    } catch {}
  }
} catch {}
function isLoopbackHex(hex, v6) {
  if (!v6) {
    const n = parseInt(hex, 16);
    return (n & 255) === 127 && ((n >>> 8) & 255) === 0 && ((n >>> 16) & 255) === 0 && ((n >>> 24) & 255) === 1;
  }
  const u = hex.toUpperCase();
  return u === '00000000000000000000000001000000' || u === '0000000000000000FFFF00000100007F';
}
let sawListener = false;
let sawSandboxUserListener = false;
for (const [p, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
  try {
    const lines = fs.readFileSync(p, 'utf8').split('\\n').slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\\s+/);
      if (cols.length < 10 || cols[3] !== '0A') continue;
      const idx = cols[1].indexOf(':');
      if (idx <= 0) continue;
      const port = parseInt(cols[1].slice(idx + 1), 16);
      if (port !== TARGET) continue;
      sawListener = true;
      const uid = Number(cols[7]);
      if (uid !== SANDBOX_UID && uid !== ACP_UID) continue;
      const info = inodes.get(cols[9]);
      if (!info) {
        const lo = isLoopbackHex(cols[1].slice(0, idx), v6);
        if (uid === ACP_UID && (!lo || TARGET < 32768)) {
          sawSandboxUserListener = true;
        }
        continue;
      }
      const lcComm = (info.comm || '').trim().toLowerCase();
      const lcCmd = (info.cmd || '').trim().toLowerCase();
      if (SYS_COMMS.has(lcComm)) continue;
      if (
        lcCmd.includes('/opt/acp-sandbox/') ||
        lcCmd.includes('/opt/acp-tools/') ||
        lcCmd.includes('/opt/ensemble-mcp/') ||
        lcCmd.includes('/var/lib/ensemble-acp/') ||
        lcCmd.includes('container-init.js') ||
        lcCmd.includes('demo-acp-agent') ||
        lcCmd.includes('bridge.mjs') ||
        lcCmd.includes('acp-exec') ||
        lcCmd.includes('language_server')
      ) continue;
      if (!lcCmd.includes('/workspace/') && (HARNESS_RE.test(lcCmd) || /\\s--acp(?:\\s|$)/.test(lcCmd))) continue;
      sawSandboxUserListener = true;
    }
  } catch {}
}
if (sawListener && !sawSandboxUserListener) {
  process.stdout.write(JSON.stringify({ allowed: false, reason: 'Port ' + TARGET + ' belongs to an internal system or agent service and cannot be exposed.' }));
} else {
  process.stdout.write(JSON.stringify({ allowed: true }));
}
`;

  return new Promise((resolveCheck) => {
    execFile(
      'docker',
      ['exec', '--user', `${SANDBOX_UID}:${SANDBOX_UID}`, containerName, 'node', '-e', inlineNode],
      { timeout: 4000, maxBuffer: 256 * 1024 },
      (err, stdout) => {
        if (!err && stdout) {
          try {
            const parsed = JSON.parse(stdout) as { allowed: boolean; reason?: string };
            if (typeof parsed.allowed === 'boolean') {
              resolveCheck(parsed);
              return;
            }
          } catch {
            // fall through
          }
        }
        resolveCheck({ allowed: true });
      }
    );
  });
}

/**
 * Verifies a container port is safe to expose (blocks reserved internal ports, ACP/root listeners,
 * and system/harness processes).
 */
export async function validatePortExposable(
  conversationId: string,
  userId: string,
  port: number
): Promise<{ allowed: boolean; reason?: string }> {
  if (getBlockedInternalPorts().has(port)) {
    return {
      allowed: false,
      reason: `Port ${port} is a reserved internal port and cannot be exposed.`,
    };
  }
  const conv = getUserConversation(conversationId, userId);
  if (!conv) return { allowed: false, reason: 'Conversation not found' };

  if (isDockerAvailable() && conv.containerName && conv.containerStatus === 'ready') {
    return checkDockerPortAllowed(conv.containerName, port);
  }

  if (!isDockerAvailable()) {
    const serverPort = Number(process.env.PORT || 3001);
    if (port === serverPort) {
      return {
        allowed: false,
        reason: `Port ${port} is an internal server port and cannot be exposed.`,
      };
    }
    const procMap = resolveLocalProcessByInode();
    let sawListener = false;
    let sawAllowed = false;
    for (const [path, isV6] of [
      ['/proc/net/tcp', false],
      ['/proc/net/tcp6', true],
    ] as const) {
      if (!existsSync(path)) continue;
      const entries = parseProcNetFile(readFileSync(path, 'utf8'), isV6);
      for (const e of entries) {
        if (e.port !== port) continue;
        sawListener = true;
        const info = procMap.get(e.inode);
        if (!info) continue;
        if (!isSystemOrHarnessPort(e.port, info.comm, info.cmdline)) {
          sawAllowed = true;
        }
      }
    }
    if (sawListener && !sawAllowed) {
      return {
        allowed: false,
        reason: `Port ${port} belongs to an internal system or agent service and cannot be exposed.`,
      };
    }
  }

  return { allowed: true };
}
