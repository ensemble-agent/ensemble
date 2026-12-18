import { randomBytes } from 'node:crypto';
import {
  chownSync,
  closeSync,
  constants as fsConstants,
  createReadStream,
  createWriteStream,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, posix, relative, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import type { DeviceErrorCode } from '../shared/device-protocol.js';
import { authenticateCookieHeader } from './auth.js';
import { getProjectWorkspaceDir, getUserConversation, getUserProject, getUserWorkspaceDir } from './db.js';

export const TRANSFER_TOKEN_TTL_MS = 5 * 60 * 1000;
export const TRANSFER_KIND_HEADER = 'x-ensemble-transfer-kind';
const TAR_BLOCK_SIZE = 512;
const MAX_TAR_META_BYTES = 1 * 1024 * 1024;
const ZERO_BLOCK = Buffer.alloc(TAR_BLOCK_SIZE);

export type TransferDirection = 'download' | 'upload';
export type TransferWireKind = 'file' | 'tar';

export class DeviceTransferError extends Error {
  readonly code: DeviceErrorCode;
  readonly httpStatus: number;

  constructor(code: DeviceErrorCode, message: string, httpStatus = 400) {
    super(message);
    this.name = 'DeviceTransferError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ResolvedWorkspacePath {
  rootDir: string;
  relPath: string;
  hostPath: string;
  isRoot: boolean;
}

export interface TarManifestEntry {
  absPath: string;
  relPath: string;
  type: 'file' | 'directory';
  size: number;
  mode: number;
  mtimeSec: number;
}

export interface TarManifest {
  entries: TarManifestEntry[];
  files: number;
  skipped: number;
  unpackedBytes: number;
  archiveBytes: number;
}

export interface CompletedUploadInfo {
  kind: 'file' | 'directory';
  bytes: number;
  files: number;
  skipped: number;
}

interface BaseTransferRecord {
  userId: string;
  deviceId: string;
  conversationId: string;
  direction: TransferDirection;
  maxBytes: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  abortController: AbortController;
  completed: boolean;
  error?: DeviceTransferError;
}

export interface DownloadTransferRecord extends BaseTransferRecord {
  direction: 'download';
  wireKind: TransferWireKind;
  hostPath: string;
  contentLength: number;
  files: number;
  skipped: number;
  manifest?: TarManifest;
}

export interface UploadTransferRecord extends BaseTransferRecord {
  direction: 'upload';
  workspaceRoot: string;
  destinationHostPath: string;
  isRoot: boolean;
  overwrite: boolean;
  uploadResult?: CompletedUploadInfo;
}

type TransferRecord = DownloadTransferRecord | UploadTransferRecord;

export interface TransferHandle {
  token: string;
  url: string;
  cancel: () => void;
  getUploadResult: () => CompletedUploadInfo | undefined;
  getError: () => DeviceTransferError | undefined;
  isCompleted: () => boolean;
}

// Active (unconsumed) transfer tokens -> record. In-memory only; never logged.
const activeTokens = new Map<string, TransferRecord>();
// Records tracked while a transfer tool call is alive so cancellation can abort mid-stream HTTP I/O.
const liveHandles = new Map<string, TransferRecord>();

function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const absRoot = resolve(rootDir);
  const absTarget = resolve(targetPath);
  const rel = relative(absRoot, absTarget);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function lstatOrNull(targetPath: string) {
  try {
    return lstatSync(targetPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

function tryChownLikeRoot(targetPath: string, rootUid: number, rootGid: number): void {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  try {
    chownSync(targetPath, rootUid, rootGid);
  } catch {
    // Best-effort ownership alignment for sandboxed container workspaces
  }
}

function tryChownTreeLikeRoot(targetPath: string, rootUid: number, rootGid: number): void {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const st = lstatOrNull(targetPath);
  if (!st || st.isSymbolicLink()) return;
  tryChownLikeRoot(targetPath, rootUid, rootGid);
  if (!st.isDirectory()) return;
  try {
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      tryChownTreeLikeRoot(resolve(targetPath, entry.name), rootUid, rootGid);
    }
  } catch {
    // Best-effort
  }
}

const MAX_SYMLINK_HOPS = 40;

function ensureDirTracking(targetDir: string, stopAt: string): string[] {
  const realStop = resolve(stopAt);
  const absTarget = resolve(targetDir);
  if (absTarget === realStop || !isPathInsideRoot(realStop, absTarget)) {
    mkdirSync(absTarget, { recursive: true });
    return [];
  }
  const missing: string[] = [];
  let cur = absTarget;
  while (cur !== realStop && isPathInsideRoot(realStop, cur)) {
    if (lstatOrNull(cur) !== null) break;
    missing.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  missing.reverse();
  const created: string[] = [];
  for (const dir of missing) {
    mkdirSync(dir);
    created.push(dir);
  }
  return created;
}

function cleanupCreatedDirs(createdDirs: string[]): void {
  for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
    try {
      rmdirSync(createdDirs[i]);
    } catch {
      // Leave non-empty or concurrently modified directories untouched
    }
  }
}

function lstatSafeForScope(targetPath: string, requestedPath: string) {
  try {
    return lstatOrNull(targetPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
      throw new DeviceTransferError(
        'outside_scope',
        `Symbolic link loop detected in path "${requestedPath}".`,
        403
      );
    }
    throw err;
  }
}

function verifyExistingAncestorInsideRoot(
  targetPath: string,
  realRoot: string,
  requestedPath: string,
  seen: Set<string>
): void {
  let probe = resolve(targetPath);
  for (;;) {
    const st = lstatSafeForScope(probe, requestedPath);
    if (st) {
      let resolvedAncestor: string;
      try {
        resolvedAncestor = realpathSync(probe);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
          throw new DeviceTransferError(
            'outside_scope',
            `Symbolic link loop detected in path "${requestedPath}".`,
            403
          );
        }
        // Ancestor itself is a dangling symlink; resolve its chain iteratively
        resolvedAncestor = resolveSymlinkChainInsideRoot(probe, realRoot, requestedPath, seen);
      }
      if (!isPathInsideRoot(realRoot, resolvedAncestor)) {
        throw new DeviceTransferError(
          'outside_scope',
          `Symlink in path "${requestedPath}" escapes the conversation workspace.`,
          403
        );
      }
      return;
    }
    const parent = dirname(probe);
    if (parent === probe) return;
    probe = parent;
  }
}

function resolveSymlinkChainInsideRoot(
  startPath: string,
  realRoot: string,
  requestedPath: string,
  seen = new Set<string>()
): string {
  let current = resolve(startPath);
  for (let hops = 0; hops < MAX_SYMLINK_HOPS; hops += 1) {
    if (!isPathInsideRoot(realRoot, current)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Symlink in path "${requestedPath}" escapes the conversation workspace.`,
        403
      );
    }
    const st = lstatSafeForScope(current, requestedPath);
    if (!st) {
      verifyExistingAncestorInsideRoot(dirname(current), realRoot, requestedPath, seen);
      return current;
    }
    if (!st.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = realpathSync(current);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
          throw new DeviceTransferError(
            'outside_scope',
            `Symbolic link loop detected in path "${requestedPath}".`,
            403
          );
        }
        throw err;
      }
      if (!isPathInsideRoot(realRoot, realTarget)) {
        throw new DeviceTransferError(
          'outside_scope',
          `Symlink in path "${requestedPath}" escapes the conversation workspace.`,
          403
        );
      }
      return realTarget;
    }
    if (seen.has(current)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Symbolic link loop detected in path "${requestedPath}".`,
        403
      );
    }
    seen.add(current);
    const linkTarget = readlinkSync(current);
    if (linkTarget.includes('\0')) {
      throw new DeviceTransferError(
        'outside_scope',
        `Symlink in path "${requestedPath}" contains null byte.`,
        403
      );
    }
    const next = isAbsolute(linkTarget)
      ? resolve(linkTarget)
      : resolve(dirname(current), linkTarget);
    if (!isPathInsideRoot(realRoot, next)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Symlink in path "${requestedPath}" escapes the conversation workspace.`,
        403
      );
    }
    current = next;
  }
  throw new DeviceTransferError(
    'outside_scope',
    `Too many symbolic link levels in path "${requestedPath}".`,
    403
  );
}

/**
 * Strictly resolves a workspace path for a user's conversation.
 * Rejects absolute paths outside /workspace, any '..' traversal, and symlinks escaping the workspace root.
 */
export function resolveWorkspaceTransferPath(
  userId: string,
  conversationId: string,
  requestedPath: string
): ResolvedWorkspacePath {
  if (typeof requestedPath !== 'string') {
    throw new DeviceTransferError('invalid_args', 'Workspace path must be a string.', 400);
  }
  const trimmed = requestedPath.trim();
  if (!trimmed) {
    throw new DeviceTransferError('invalid_args', 'Workspace path must not be empty.', 400);
  }
  if (trimmed.includes('\0')) {
    throw new DeviceTransferError('outside_scope', 'Workspace path contains invalid null byte.', 403);
  }

  let raw = trimmed.replace(/\\/g, '/');
  if (raw.startsWith('/')) {
    if (raw === '/workspace' || raw === '/workspace/') {
      raw = '';
    } else if (raw.startsWith('/workspace/')) {
      raw = raw.slice('/workspace/'.length);
    } else {
      throw new DeviceTransferError(
        'outside_scope',
        `Path "${requestedPath}" is outside the conversation workspace.`,
        403
      );
    }
  }
  if (/^[A-Za-z]:/.test(raw)) {
    throw new DeviceTransferError(
      'outside_scope',
      `Path "${requestedPath}" is outside the conversation workspace.`,
      403
    );
  }

  const workspaceHostDir = getUserWorkspaceDir(userId, conversationId);
  const conv = getUserConversation(conversationId, userId);
  const project = conv?.projectId ? getUserProject(conv.projectId, userId) : null;
  const projectRootDir = project ? getProjectWorkspaceDir(userId, project.id) : null;

  const rawSegments = raw.split('/');
  for (const seg of rawSegments) {
    if (seg === '..') {
      throw new DeviceTransferError(
        'outside_scope',
        `Path "${requestedPath}" escapes the conversation workspace.`,
        403
      );
    }
  }

  const cleanRel = rawSegments.filter((s) => s !== '' && s !== '.').join('/');

  let baseRoot = workspaceHostDir;
  let subSegments = cleanRel ? cleanRel.split('/') : [];

  if (projectRootDir && (cleanRel === 'project' || cleanRel.startsWith('project/'))) {
    baseRoot = projectRootDir;
    const subRel = cleanRel === 'project' ? '' : cleanRel.slice('project/'.length);
    subSegments = subRel ? subRel.split('/') : [];
  }

  mkdirSync(baseRoot, { recursive: true });
  const realRoot = realpathSync(baseRoot);

  let cur = realRoot;
  for (const seg of subSegments) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      throw new DeviceTransferError(
        'outside_scope',
        `Path "${requestedPath}" escapes the conversation workspace.`,
        403
      );
    }
    const candidate = resolve(cur, seg);
    if (!isPathInsideRoot(realRoot, candidate)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Path "${requestedPath}" escapes the conversation workspace.`,
        403
      );
    }
    const st = lstatSafeForScope(candidate, requestedPath);
    if (st && st.isSymbolicLink()) {
      cur = resolveSymlinkChainInsideRoot(candidate, realRoot, requestedPath);
    } else {
      cur = candidate;
    }
  }

  const relFromRoot = relative(realRoot, cur).replace(/\\/g, '/');
  return {
    rootDir: realRoot,
    relPath: relFromRoot,
    hostPath: cur,
    isRoot: cur === realRoot,
  };
}

// ---- POSIX ustar / pax tar codec ----

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const safeVal = Math.max(0, Math.floor(value));
  const oct = safeVal.toString(8);
  const maxDigits = length - 1;
  const padded = oct.length > maxDigits ? '7'.repeat(maxDigits) : oct.padStart(maxDigits, '0');
  buf.write(padded, offset, maxDigits, 'ascii');
  buf[offset + maxDigits] = 0;
}

function finalizeChecksum(header: Buffer): void {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    sum += header[i];
  }
  const oct = sum.toString(8).padStart(6, '0');
  header.write(oct, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
}

function splitUstarPath(entryPath: string): { prefix: string; name: string } | null {
  const byteLen = Buffer.byteLength(entryPath, 'utf8');
  if (byteLen <= 100) {
    return { prefix: '', name: entryPath };
  }
  let idx = entryPath.lastIndexOf('/');
  while (idx > 0) {
    const prefix = entryPath.slice(0, idx);
    const name = entryPath.slice(idx + 1);
    if (
      name.length > 0 &&
      Buffer.byteLength(prefix, 'utf8') <= 155 &&
      Buffer.byteLength(name, 'utf8') <= 100
    ) {
      return { prefix, name };
    }
    idx = entryPath.lastIndexOf('/', idx - 1);
  }
  return null;
}

function encodePaxRecord(key: string, value: string): Buffer {
  const rest = Buffer.from(` ${key}=${value}\n`, 'utf8');
  let totalLen = rest.length + String(rest.length).length;
  for (;;) {
    const prefix = Buffer.from(String(totalLen), 'ascii');
    const actual = prefix.length + rest.length;
    if (actual === totalLen) {
      return Buffer.concat([prefix, rest]);
    }
    totalLen = actual;
  }
}

function decodePaxRecords(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const spaceIdx = data.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      throw new DeviceTransferError('invalid_args', 'Malformed PAX header (missing length delimiter).', 400);
    }
    const lenStr = data.subarray(offset, spaceIdx).toString('ascii');
    const recLen = Number.parseInt(lenStr, 10);
    if (!Number.isInteger(recLen) || recLen <= 0 || offset + recLen > data.length) {
      throw new DeviceTransferError('invalid_args', 'Malformed PAX header (invalid record length).', 400);
    }
    const end = offset + recLen;
    if (data[end - 1] !== 0x0a) {
      throw new DeviceTransferError('invalid_args', 'Malformed PAX header (missing newline terminator).', 400);
    }
    const line = data.subarray(spaceIdx + 1, end - 1).toString('utf8');
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) {
      throw new DeviceTransferError('invalid_args', 'Malformed PAX header (missing key=value separator).', 400);
    }
    const key = line.slice(0, eqIdx);
    const val = line.slice(eqIdx + 1);
    records[key] = val;
    offset = end;
  }
  return records;
}

function buildEntryHeaders(entry: TarManifestEntry): Buffer[] {
  const rawName = entry.type === 'directory' ? `${entry.relPath}/` : entry.relPath;
  const paxRecords: Buffer[] = [];
  let ustarName = rawName;
  let ustarPrefix = '';

  const hasNonAscii = /[^\x20-\x7e]/.test(rawName);
  const split = hasNonAscii ? null : splitUstarPath(rawName);
  if (split) {
    ustarPrefix = split.prefix;
    ustarName = split.name;
  } else {
    paxRecords.push(encodePaxRecord('path', rawName));
    // Safe ASCII fallback in ustar header
    const asciiFallback = rawName.replace(/[^\x20-\x7e]/g, '_');
    const truncated = asciiFallback.slice(0, 99);
    ustarName = truncated || (entry.type === 'directory' ? 'entry/' : 'entry');
  }

  if (entry.size > 0o77777777777) {
    paxRecords.push(encodePaxRecord('size', String(entry.size)));
  }

  const blocks: Buffer[] = [];
  if (paxRecords.length > 0) {
    const paxBody = Buffer.concat(paxRecords);
    const paxHeader = Buffer.alloc(TAR_BLOCK_SIZE);
    paxHeader.write('PaxHeader', 0, 9, 'ascii');
    writeOctal(paxHeader, 100, 8, 0o644);
    writeOctal(paxHeader, 108, 8, 0);
    writeOctal(paxHeader, 116, 8, 0);
    writeOctal(paxHeader, 124, 12, paxBody.length);
    writeOctal(paxHeader, 136, 12, entry.mtimeSec);
    paxHeader[156] = 'x'.charCodeAt(0);
    paxHeader.write('ustar\0', 257, 6, 'ascii');
    paxHeader.write('00', 263, 2, 'ascii');
    finalizeChecksum(paxHeader);

    const padLen = (TAR_BLOCK_SIZE - (paxBody.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
    blocks.push(paxHeader, paxBody);
    if (padLen > 0) {
      blocks.push(Buffer.alloc(padLen));
    }
  }

  const header = Buffer.alloc(TAR_BLOCK_SIZE);
  header.write(ustarName, 0, Math.min(100, Buffer.byteLength(ustarName, 'utf8')), 'utf8');
  writeOctal(header, 100, 8, entry.mode & 0o777);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, entry.size > 0o77777777777 ? 0 : entry.size);
  writeOctal(header, 136, 12, entry.mtimeSec);
  header[156] = entry.type === 'directory' ? '5'.charCodeAt(0) : '0'.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (ustarPrefix) {
    header.write(ustarPrefix, 345, Math.min(155, Buffer.byteLength(ustarPrefix, 'utf8')), 'utf8');
  }
  finalizeChecksum(header);
  blocks.push(header);
  return blocks;
}

function parseTarOctal(buf: Buffer, offset: number, length: number): number {
  const slice = buf.subarray(offset, offset + length);
  if (slice.length > 0 && (slice[0] & 0x80) !== 0) {
    // GNU base-256 positive integer
    if ((slice[0] & 0x40) !== 0) {
      throw new DeviceTransferError('invalid_args', 'Negative base-256 tar numeric field is not supported.', 400);
    }
    let val = slice[0] & 0x3f;
    for (let i = 1; i < slice.length; i += 1) {
      val = val * 256 + slice[i];
      if (!Number.isSafeInteger(val)) {
        throw new DeviceTransferError('invalid_args', 'Tar numeric field exceeds safe integer range.', 400);
      }
    }
    return val;
  }
  const str = slice.toString('ascii').replace(/\0.*$/, '').trim();
  if (!str) return 0;
  if (!/^[0-7]+$/.test(str)) {
    throw new DeviceTransferError('invalid_args', `Invalid octal value in tar header: "${str}".`, 400);
  }
  const val = Number.parseInt(str, 8);
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new DeviceTransferError('invalid_args', 'Tar numeric field out of range.', 400);
  }
  return val;
}

function verifyTarChecksum(header: Buffer): void {
  const stored = parseTarOctal(header, 148, 8);
  let unsignedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  if (stored !== unsignedSum) {
    throw new DeviceTransferError('invalid_args', 'Tar header checksum verification failed.', 400);
  }
}

function readTarString(header: Buffer, offset: number, length: number): string {
  const slice = header.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  const end = nul === -1 ? slice.length : nul;
  return slice.subarray(0, end).toString('utf8');
}

export function validateTarEntryPath(rawEntryPath: string): string | null {
  if (rawEntryPath.includes('\0')) {
    throw new DeviceTransferError('outside_scope', 'Tar entry path contains null byte.', 400);
  }
  let normalized = rawEntryPath.replace(/\\/g, '/');
  if (normalized.startsWith('/')) {
    throw new DeviceTransferError(
      'outside_scope',
      `Tar entry path "${rawEntryPath}" must be relative, not absolute.`,
      400
    );
  }

  const rawSegments = normalized.split('/');
  for (const seg of rawSegments) {
    if (seg === '..') {
      throw new DeviceTransferError(
        'outside_scope',
        `Tar entry path "${rawEntryPath}" escapes destination directory.`,
        400
      );
    }
  }

  const cleanSegments = rawSegments.filter((seg) => seg !== '' && seg !== '.');
  if (cleanSegments.length === 0) {
    return null;
  }
  if (/^[A-Za-z]:/.test(cleanSegments[0])) {
    throw new DeviceTransferError(
      'outside_scope',
      `Tar entry path "${rawEntryPath}" must not contain a drive prefix.`,
      400
    );
  }

  const joined = posix.normalize(cleanSegments.join('/'));
  if (!joined || joined === '.' || joined === '..' || joined.startsWith('../') || joined.startsWith('/')) {
    throw new DeviceTransferError(
      'outside_scope',
      `Tar entry path "${rawEntryPath}" escapes destination directory.`,
      400
    );
  }
  return joined;
}

/**
 * Walks a directory without following symlinks and computes the exact uncompressed tar manifest.
 * Fails fast if either unpackedBytes or archiveBytes exceeds maxBytes.
 */
export function buildTarManifest(dirPath: string, maxBytes: number): TarManifest {
  const entries: TarManifestEntry[] = [];
  let files = 0;
  let skipped = 0;
  let unpackedBytes = 0;
  // End-of-archive marker is two 512-byte zero blocks
  let archiveBytes = TAR_BLOCK_SIZE * 2;

  const checkLimit = () => {
    if (unpackedBytes > maxBytes || archiveBytes > maxBytes) {
      throw new DeviceTransferError(
        'execution_failed',
        `Transfer exceeds maxBytes limit (${maxBytes} bytes).`,
        413
      );
    }
  };

  const walk = (absDir: string, relPrefix: string) => {
    const names = readdirSync(absDir).sort();
    for (const name of names) {
      const childAbs = resolve(absDir, name);
      const childRel = relPrefix ? `${relPrefix}/${name}` : name;
      const st = lstatSync(childAbs);
      if (st.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      if (st.isDirectory()) {
        const entry: TarManifestEntry = {
          absPath: childAbs,
          relPath: childRel,
          type: 'directory',
          size: 0,
          mode: (st.mode & 0o777) || 0o755,
          mtimeSec: Math.floor(st.mtimeMs / 1000),
        };
        const headers = buildEntryHeaders(entry);
        for (const h of headers) archiveBytes += h.length;
        checkLimit();
        entries.push(entry);
        walk(childAbs, childRel);
      } else if (st.isFile()) {
        const entry: TarManifestEntry = {
          absPath: childAbs,
          relPath: childRel,
          type: 'file',
          size: st.size,
          mode: (st.mode & 0o777) || 0o644,
          mtimeSec: Math.floor(st.mtimeMs / 1000),
        };
        const headers = buildEntryHeaders(entry);
        for (const h of headers) archiveBytes += h.length;
        const padLen = (TAR_BLOCK_SIZE - (entry.size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
        archiveBytes += entry.size + padLen;
        unpackedBytes += entry.size;
        files += 1;
        checkLimit();
        entries.push(entry);
      } else {
        // FIFOs, sockets, block/char devices
        skipped += 1;
      }
    }
  };

  checkLimit();
  walk(dirPath, '');

  return { entries, files, skipped, unpackedBytes, archiveBytes };
}

async function writeChunkWithBackpressure(res: Response, chunk: Buffer, signal: AbortSignal): Promise<void> {
  if (signal.aborted || res.destroyed || res.writableEnded) {
    throw new DeviceTransferError('cancelled', 'Transfer stream closed.', 499);
  }
  const ok = res.write(chunk);
  if (ok) return;
  await new Promise<void>((resolveWrite, rejectWrite) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolveWrite();
    };
    const onClose = () => {
      cleanup();
      rejectWrite(new DeviceTransferError('cancelled', 'Client disconnected during transfer.', 499));
    };
    const onError = (err: Error) => {
      cleanup();
      rejectWrite(err);
    };
    const onAbort = () => {
      cleanup();
      rejectWrite(new DeviceTransferError('cancelled', 'Transfer cancelled.', 499));
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function streamTarManifestToResponse(
  manifest: TarManifest,
  res: Response,
  signal: AbortSignal
): Promise<void> {
  for (const entry of manifest.entries) {
    const headers = buildEntryHeaders(entry);
    for (const block of headers) {
      await writeChunkWithBackpressure(res, block, signal);
    }
    if (entry.type === 'file') {
      const current = lstatOrNull(entry.absPath);
      if (!current || current.isSymbolicLink() || !current.isFile() || current.size !== entry.size) {
        throw new DeviceTransferError(
          'execution_failed',
          `Source file changed during transfer: "${entry.relPath}".`,
          409
        );
      }
      if (entry.size > 0) {
        const rs = createReadStream(entry.absPath);
        // Keep an error listener attached through destroy() so teardown can never emit unhandled 'error'
        rs.on('error', () => {});
        let written = 0;
        try {
          for await (const chunk of rs) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            written += buf.length;
            if (written > entry.size) {
              throw new DeviceTransferError(
                'execution_failed',
                `Source file grew during transfer: "${entry.relPath}".`,
                409
              );
            }
            await writeChunkWithBackpressure(res, buf, signal);
          }
        } finally {
          rs.destroy();
        }
        if (written !== entry.size) {
          throw new DeviceTransferError(
            'execution_failed',
            `Source file shrunk during transfer: "${entry.relPath}".`,
            409
          );
        }
      }
      const padLen = (TAR_BLOCK_SIZE - (entry.size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      if (padLen > 0) {
        await writeChunkWithBackpressure(res, Buffer.alloc(padLen), signal);
      }
    }
  }
  await writeChunkWithBackpressure(res, ZERO_BLOCK, signal);
  await writeChunkWithBackpressure(res, ZERO_BLOCK, signal);
}

function mergeDirectoryAtomic(
  stagingDir: string,
  targetDir: string,
  workspaceRoot: string,
  rootUid: number,
  rootGid: number,
  overwrite: boolean
): void {
  const realRoot = realpathSync(workspaceRoot);

  // Full read-only preflight over every staged entry against destination BEFORE any mutation
  const preflightMerge = (srcDir: string, dstDir: string) => {
    const existingDst = lstatOrNull(dstDir);
    if (!existingDst) {
      return;
    }
    if (existingDst.isSymbolicLink()) {
      throw new DeviceTransferError(
        'outside_scope',
        'Cannot extract into a symbolic link destination.',
        400
      );
    }
    if (!existingDst.isDirectory()) {
      throw new DeviceTransferError(
        'invalid_args',
        'Cannot merge directory over an existing file.',
        409
      );
    }

    const realDst = realpathSync(dstDir);
    if (!isPathInsideRoot(realRoot, realDst)) {
      throw new DeviceTransferError('outside_scope', 'Extraction target escapes workspace.', 400);
    }

    const items = readdirSync(srcDir);
    for (const item of items) {
      const srcPath = resolve(srcDir, item);
      const dstPath = resolve(realDst, item);
      if (!isPathInsideRoot(realRoot, dstPath)) {
        throw new DeviceTransferError('outside_scope', 'Extraction target escapes workspace.', 400);
      }
      const srcStat = lstatSync(srcPath);
      const dstStat = lstatOrNull(dstPath);
      if (!dstStat) continue;

      if (dstStat.isSymbolicLink()) {
        throw new DeviceTransferError(
          'outside_scope',
          'Cannot extract over or into a symbolic link destination.',
          400
        );
      }
      if (srcStat.isDirectory()) {
        if (!dstStat.isDirectory()) {
          throw new DeviceTransferError(
            'invalid_args',
            'Cannot replace an existing file with a directory during merge.',
            409
          );
        }
        preflightMerge(srcPath, dstPath);
      } else if (srcStat.isFile()) {
        if (dstStat.isDirectory()) {
          throw new DeviceTransferError(
            'invalid_args',
            'Cannot replace an existing directory with a file during merge.',
            409
          );
        }
        if (!overwrite) {
          throw new DeviceTransferError(
            'already_exists',
            'Destination already exists and overwrite is false.',
            409
          );
        }
      }
    }
  };

  preflightMerge(stagingDir, targetDir);

  const walkMerge = (srcDir: string, dstDir: string) => {
    const existingDst = lstatOrNull(dstDir);
    if (!existingDst) {
      mkdirSync(dstDir, { recursive: true });
      tryChownLikeRoot(dstDir, rootUid, rootGid);
    }
    const realDst = realpathSync(dstDir);
    const items = readdirSync(srcDir);
    for (const item of items) {
      const srcPath = resolve(srcDir, item);
      const dstPath = resolve(realDst, item);
      const srcStat = lstatSync(srcPath);
      if (srcStat.isDirectory()) {
        walkMerge(srcPath, dstPath);
      } else if (srcStat.isFile()) {
        tryChownLikeRoot(srcPath, rootUid, rootGid);
        renameSync(srcPath, dstPath);
      }
    }
  };

  walkMerge(stagingDir, targetDir);
}

export function applyDeferredDirModesSafe(
  realRoot: string,
  destinationHostPath: string,
  deferredDirModes: Array<{ relPath: string; mode: number }>
): void {
  let realDest: string;
  try {
    const destStat = lstatOrNull(destinationHostPath);
    if (!destStat || !destStat.isDirectory() || destStat.isSymbolicLink()) return;
    realDest = realpathSync(destinationHostPath);
    if (!isPathInsideRoot(realRoot, realDest)) return;
  } catch {
    return;
  }

  const openFlags =
    (fsConstants.O_RDONLY ?? 0) |
    (fsConstants.O_DIRECTORY ?? 0) |
    (fsConstants.O_NOFOLLOW ?? 0);

  for (const dirEntry of deferredDirModes) {
    const segments = dirEntry.relPath.split('/').filter((s) => s.length > 0 && s !== '.');
    if (segments.length === 0 || segments.some((s) => s === '..')) continue;

    // Verify every intermediate component and the leaf are real directories (never symlinks)
    let cur = realDest;
    let safe = true;
    for (const seg of segments) {
      cur = resolve(cur, seg);
      if (!isPathInsideRoot(realDest, cur) || !isPathInsideRoot(realRoot, cur)) {
        safe = false;
        break;
      }
      const st = lstatOrNull(cur);
      if (!st || !st.isDirectory() || st.isSymbolicLink()) {
        safe = false;
        break;
      }
    }
    if (!safe) continue;

    let fd: number | null = null;
    try {
      const realFinal = realpathSync(cur);
      if (
        realFinal !== cur ||
        !isPathInsideRoot(realDest, realFinal) ||
        !isPathInsideRoot(realRoot, realFinal)
      ) {
        continue;
      }
      fd = openSync(cur, openFlags);
      const fst = fstatSync(fd);
      if (fst.isDirectory()) {
        fchmodSync(fd, dirEntry.mode);
      }
    } catch {
      // ignore chmod errors on unsupported filesystems or concurrent removal/swap
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }
}

interface TarExtractResult {
  bytes: number;
  unpackedBytes: number;
  files: number;
  skipped: number;
}

/**
 * Streams and extracts an uncompressed POSIX ustar/pax tar archive directly into a staging
 * directory and commits it atomically into destinationHostPath.
 * Enforces maxBytes on BOTH raw archive byte count and total unpacked regular file bytes.
 */
export async function extractTarStreamToWorkspace(opts: {
  stream: Readable;
  workspaceRoot: string;
  destinationHostPath: string;
  isRoot: boolean;
  overwrite: boolean;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<TarExtractResult> {
  const { stream, workspaceRoot, destinationHostPath, isRoot, overwrite, maxBytes, signal } = opts;
  const realRoot = realpathSync(workspaceRoot);
  const rootStat = statSync(realRoot);

  // Fail fast before creating any directories or reading stream when overwrite is false and target exists
  const initialExisting = lstatOrNull(destinationHostPath);
  if (!overwrite && (initialExisting || isRoot)) {
    throw new DeviceTransferError(
      'already_exists',
      isRoot
        ? 'Workspace root already exists and overwrite is false.'
        : 'Destination already exists and overwrite is false.',
      409
    );
  }
  if (initialExisting && initialExisting.isSymbolicLink()) {
    throw new DeviceTransferError(
      'outside_scope',
      'Cannot extract into a symbolic link destination.',
      400
    );
  }

  // Place staging directory on the same filesystem inside workspace root (or parent for root)
  const stagingParent = isRoot ? realRoot : dirname(destinationHostPath);
  const createdParentDirs = isRoot ? [] : ensureDirTracking(stagingParent, realRoot);
  let committed = false;
  let stagingDir: string;
  try {
    stagingDir = resolve(stagingParent, `.ensemble-transfer-${randomBytes(12).toString('hex')}`);
    mkdirSync(stagingDir, { recursive: true });
  } catch (err) {
    cleanupCreatedDirs(createdParentDirs);
    throw err;
  }

  let rawBytes = 0;
  let unpackedBytes = 0;
  let files = 0;
  let skipped = 0;
  // Defer final directory chmod until after extraction and commit (deepest-first)
  // so non-root users never hit EACCES creating children inside read-only or 0644 dirs.
  const deferredDirModes: Array<{ relPath: string; mode: number }> = [];

  let headerBuf: Buffer = Buffer.alloc(0);
  let state: 'header' | 'data' | 'pad' | 'eof' = 'header';
  let currentType: string = '';
  let currentRemaining = 0;
  let currentPad = 0;
  let currentFd: number | null = null;
  let currentMetaChunks: Buffer[] = [];
  let zeroBlockCount = 0;
  let globalPax: Record<string, string> = {};
  let nextPax: Record<string, string> = {};
  let nextGnuLongName: string | null = null;

  const closeCurrentFd = () => {
    if (currentFd !== null) {
      try {
        closeSync(currentFd);
      } catch {
        // ignore close error
      }
      currentFd = null;
    }
  };

  const handleHeader = (header: Buffer) => {
    if (header.equals(ZERO_BLOCK)) {
      zeroBlockCount += 1;
      if (zeroBlockCount >= 2) {
        state = 'eof';
      }
      return;
    }
    zeroBlockCount = 0;
    verifyTarChecksum(header);

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const mode = parseTarOctal(header, 100, 8);
    let size = parseTarOctal(header, 124, 12);
    const rawName = readTarString(header, 0, 100);
    const rawPrefix = readTarString(header, 345, 155);
    const ustarName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;

    if (typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L') {
      if (size > MAX_TAR_META_BYTES) {
        throw new DeviceTransferError('invalid_args', 'Tar metadata header exceeds 1 MB limit.', 400);
      }
      currentType = typeFlag;
      currentRemaining = size;
      currentPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      currentMetaChunks = [];
      if (size === 0) {
        state = 'header';
      } else {
        state = 'data';
      }
      return;
    }

    const effectivePax = { ...globalPax, ...nextPax };
    const effectiveName = effectivePax.path ?? nextGnuLongName ?? ustarName;
    if (effectivePax.size !== undefined) {
      if (!/^[0-9]+$/.test(effectivePax.size)) {
        throw new DeviceTransferError('invalid_args', 'Invalid PAX size attribute.', 400);
      }
      const paxSize = Number(effectivePax.size);
      if (!Number.isSafeInteger(paxSize) || paxSize < 0) {
        throw new DeviceTransferError('invalid_args', 'Invalid PAX size attribute.', 400);
      }
      size = paxSize;
    }
    nextPax = {};
    nextGnuLongName = null;

    if (typeFlag === '1' || typeFlag === '2' || typeFlag === '3' || typeFlag === '4' || typeFlag === '6') {
      // Skip hard links, symlinks, char/block devices, FIFOs
      skipped += 1;
      currentType = 'skip';
      currentRemaining = size;
      currentPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      state = size > 0 ? 'data' : currentPad > 0 ? 'pad' : 'header';
      return;
    }

    if (typeFlag !== '0' && typeFlag !== '5') {
      // Unknown/vendor header: skip payload safely while counting rawBytes
      currentType = 'skip';
      currentRemaining = size;
      currentPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      state = size > 0 ? 'data' : currentPad > 0 ? 'pad' : 'header';
      return;
    }

    // Legacy tar format encodes directories as type '0' with a trailing '/'
    const endsWithSlash = effectiveName.replace(/\\/g, '/').endsWith('/');
    const effectiveTypeFlag = typeFlag === '0' && endsWithSlash ? '5' : typeFlag;
    if (effectiveTypeFlag === '5' && typeFlag === '0' && size > 0) {
      throw new DeviceTransferError(
        'invalid_args',
        `Directory tar entry "${effectiveName}" must have zero size.`,
        400
      );
    }

    const validatedRel = validateTarEntryPath(effectiveName);
    if (validatedRel === null) {
      // Root '.' entry
      if (effectiveTypeFlag === '5') {
        state = 'header';
        return;
      }
      throw new DeviceTransferError('outside_scope', 'Invalid empty file entry in tar archive.', 400);
    }

    const stagedPath = resolve(stagingDir, validatedRel);
    if (!isPathInsideRoot(stagingDir, stagedPath)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Tar entry path "${effectiveName}" escapes destination directory.`,
        400
      );
    }
    const projectedFinal = resolve(destinationHostPath, validatedRel);
    if (!isPathInsideRoot(destinationHostPath, projectedFinal) || !isPathInsideRoot(realRoot, projectedFinal)) {
      throw new DeviceTransferError(
        'outside_scope',
        `Tar entry path "${effectiveName}" escapes workspace destination.`,
        400
      );
    }

    if (effectiveTypeFlag === '5') {
      mkdirSync(stagedPath, { recursive: true, mode: 0o755 });
      let targetMode = (mode & 0o777) || 0o755;
      // Legacy type '0' directory entries promoted from trailing '/' often carry 0644 (no +x);
      // default them to 0755 so the extracted directory stays searchable/usable.
      if (typeFlag === '0' && (targetMode & 0o100) === 0) {
        targetMode = 0o755;
      }
      deferredDirModes.push({ relPath: validatedRel, mode: targetMode });
      state = 'header';
      return;
    }

    // Regular file ('0')
    unpackedBytes += size;
    if (unpackedBytes > maxBytes) {
      throw new DeviceTransferError(
        'execution_failed',
        `Unpacked archive size exceeds maxBytes limit (${maxBytes} bytes).`,
        413
      );
    }
    mkdirSync(dirname(stagedPath), { recursive: true });
    const fileMode = (mode & 0o777) || 0o644;
    currentFd = openSync(stagedPath, 'w', fileMode);
    files += 1;
    currentType = 'file';
    currentRemaining = size;
    currentPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
    if (size === 0) {
      closeCurrentFd();
      state = 'header';
    } else {
      state = 'data';
    }
  };

  const finishDataEntry = () => {
    if (currentType === 'file') {
      closeCurrentFd();
    } else if (currentType === 'x') {
      const parsed = decodePaxRecords(Buffer.concat(currentMetaChunks));
      nextPax = { ...nextPax, ...parsed };
      currentMetaChunks = [];
    } else if (currentType === 'g') {
      const parsed = decodePaxRecords(Buffer.concat(currentMetaChunks));
      globalPax = { ...globalPax, ...parsed };
      currentMetaChunks = [];
    } else if (currentType === 'L') {
      const buf = Buffer.concat(currentMetaChunks);
      const nul = buf.indexOf(0);
      nextGnuLongName = buf.subarray(0, nul === -1 ? buf.length : nul).toString('utf8');
      currentMetaChunks = [];
    }
    state = currentPad > 0 ? 'pad' : 'header';
  };

  try {
    await new Promise<void>((resolveStream, rejectStream) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        try {
          stream.pause();
        } catch {
          // ignore
        }
        cleanup();
        rejectStream(err);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveStream();
      };
      const onAbort = () => {
        fail(new DeviceTransferError('cancelled', 'Transfer cancelled.', 499));
      };
      const onData = (chunk: Buffer | string) => {
        if (settled) return;
        if (signal.aborted) {
          onAbort();
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        rawBytes += buf.length;
        if (rawBytes > maxBytes) {
          fail(
            new DeviceTransferError(
              'execution_failed',
              `Upload exceeds maxBytes limit (${maxBytes} bytes).`,
              413
            )
          );
          return;
        }

        let offset = 0;
        try {
          while (offset < buf.length && state !== 'eof') {
            if (state === 'header') {
              const need = TAR_BLOCK_SIZE - headerBuf.length;
              const take = Math.min(need, buf.length - offset);
              headerBuf =
                headerBuf.length === 0 && take === TAR_BLOCK_SIZE
                  ? buf.subarray(offset, offset + take)
                  : Buffer.concat([headerBuf, buf.subarray(offset, offset + take)]);
              offset += take;
              if (headerBuf.length === TAR_BLOCK_SIZE) {
                const block = headerBuf;
                headerBuf = Buffer.alloc(0);
                handleHeader(block);
              }
            } else if (state === 'data') {
              const take = Math.min(currentRemaining, buf.length - offset);
              const slice = buf.subarray(offset, offset + take);
              offset += take;
              currentRemaining -= take;
              if (currentType === 'file' && currentFd !== null) {
                writeSync(currentFd, slice);
              } else if (currentType === 'x' || currentType === 'g' || currentType === 'L') {
                currentMetaChunks.push(Buffer.from(slice));
              }
              if (currentRemaining === 0) {
                finishDataEntry();
              }
            } else if (state === 'pad') {
              const take = Math.min(currentPad, buf.length - offset);
              offset += take;
              currentPad -= take;
              if (currentPad === 0) {
                state = 'header';
              }
            }
          }
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      };
      const onEnd = () => {
        if (settled) return;
        if (state === 'data' || state === 'pad' || headerBuf.length > 0) {
          fail(new DeviceTransferError('invalid_args', 'Truncated tar archive.', 400));
          return;
        }
        succeed();
      };
      const onError = (err: Error) => {
        fail(err);
      };
      const onClose = () => {
        if (!settled && !stream.readableEnded) {
          fail(new DeviceTransferError('cancelled', 'Client disconnected before upload completed.', 499));
        }
      };
      const cleanup = () => {
        stream.off('data', onData);
        stream.off('end', onEnd);
        stream.off('error', onError);
        stream.off('close', onClose);
        signal.removeEventListener('abort', onAbort);
        if (stream.listenerCount('error') === 0) {
          stream.on('error', () => {});
        }
      };

      signal.addEventListener('abort', onAbort, { once: true });
      stream.on('data', onData);
      stream.once('end', onEnd);
      stream.once('error', onError);
      stream.once('close', onClose);
    });

    closeCurrentFd();

    // Commit staging directory into destination atomically
    const existing = lstatOrNull(destinationHostPath);
    if (!overwrite && existing && !isRoot) {
      throw new DeviceTransferError(
        'already_exists',
        'Destination already exists and overwrite is false.',
        409
      );
    }

    if (isRoot) {
      if (!overwrite) {
        throw new DeviceTransferError(
          'already_exists',
          'Workspace root already exists and overwrite is false.',
          409
        );
      }
      mergeDirectoryAtomic(stagingDir, destinationHostPath, realRoot, rootStat.uid, rootStat.gid, overwrite);
    } else if (!existing) {
      mkdirSync(dirname(destinationHostPath), { recursive: true });
      tryChownTreeLikeRoot(stagingDir, rootStat.uid, rootStat.gid);
      renameSync(stagingDir, destinationHostPath);
    } else if (existing.isSymbolicLink()) {
      throw new DeviceTransferError(
        'outside_scope',
        'Cannot extract into a symbolic link destination.',
        400
      );
    } else if (existing.isDirectory()) {
      mergeDirectoryAtomic(stagingDir, destinationHostPath, realRoot, rootStat.uid, rootStat.gid, overwrite);
    } else {
      // existing is a regular file and overwrite is true
      unlinkSync(destinationHostPath);
      tryChownTreeLikeRoot(stagingDir, rootStat.uid, rootStat.gid);
      renameSync(stagingDir, destinationHostPath);
    }

    committed = true;

    // Apply deferred directory modes deepest-first after commit so extraction, merge, and cleanup
    // never hit EACCES on non-root users for 0555 POSIX dirs or 0644 legacy dirs.
    deferredDirModes.sort((a, b) => b.relPath.length - a.relPath.length);
    applyDeferredDirModesSafe(realRoot, destinationHostPath, deferredDirModes);

    return { bytes: rawBytes, unpackedBytes, files, skipped };
  } finally {
    closeCurrentFd();
    rmSync(stagingDir, { recursive: true, force: true });
    if (!committed) {
      cleanupCreatedDirs(createdParentDirs);
    }
  }
}

/**
 * Streams a raw single-file upload directly to a temp file and commits it atomically via rename.
 * Enforces maxBytes during the stream.
 */
async function writeFileStreamToWorkspace(opts: {
  stream: Readable;
  workspaceRoot: string;
  destinationHostPath: string;
  isRoot: boolean;
  overwrite: boolean;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<{ bytes: number }> {
  const { stream, workspaceRoot, destinationHostPath, isRoot, overwrite, maxBytes, signal } = opts;
  if (isRoot) {
    throw new DeviceTransferError(
      'invalid_args',
      'Cannot overwrite workspace root directory with a single file.',
      400
    );
  }

  const existing = lstatOrNull(destinationHostPath);
  if (existing && !overwrite) {
    throw new DeviceTransferError(
      'already_exists',
      'Destination already exists and overwrite is false.',
      409
    );
  }
  if (existing && existing.isSymbolicLink()) {
    throw new DeviceTransferError(
      'outside_scope',
      'Cannot overwrite a symbolic link destination.',
      400
    );
  }
  if (existing && existing.isDirectory()) {
    throw new DeviceTransferError(
      'invalid_args',
      'Cannot overwrite an existing directory with a single file.',
      400
    );
  }

  const realRoot = realpathSync(workspaceRoot);
  const rootStat = statSync(realRoot);
  const parentDir = dirname(destinationHostPath);
  const createdParentDirs = ensureDirTracking(parentDir, realRoot);
  const tempPath = resolve(parentDir, `.ensemble-upload-${randomBytes(12).toString('hex')}.tmp`);

  let rawBytes = 0;
  let wsClosed = false;
  let ws: ReturnType<typeof createWriteStream>;
  let tempFd: number | null = null;
  try {
    tempFd = openSync(tempPath, 'w', 0o644);
    ws = createWriteStream(tempPath, { fd: tempFd, autoClose: true });
    // Always keep a swallow listener attached so in-flight fs.write callbacks after destroy()
    // can never raise an uncaught ERR_STREAM_DESTROYED event.
    ws.on('error', () => {});
  } catch (err) {
    if (tempFd !== null) {
      try {
        closeSync(tempFd);
      } catch {
        // ignore
      }
      try {
        unlinkSync(tempPath);
      } catch {
        // ignore
      }
    }
    cleanupCreatedDirs(createdParentDirs);
    throw err;
  }

  const closeAndUnlink = async () => {
    try {
      if (!wsClosed && !ws.closed) {
        wsClosed = true;
        await new Promise<void>((resolveClose) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(safetyTimer);
            ws.off('close', finish);
            ws.off('error', finish);
            resolveClose();
          };
          const safetyTimer = setTimeout(finish, 250);
          safetyTimer.unref?.();
          ws.once('close', finish);
          ws.once('error', finish);
          try {
            ws.destroy();
          } catch {
            finish();
          }
        });
      }
    } finally {
      try {
        unlinkSync(tempPath);
      } catch {
        // ignore if already removed or moved
      }
    }
  };

  try {
    await new Promise<void>((resolveWrite, rejectWrite) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        try {
          stream.pause();
        } catch {
          // ignore
        }
        cleanup();
        rejectWrite(err);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveWrite();
      };
      const onAbort = () => {
        fail(new DeviceTransferError('cancelled', 'Transfer cancelled.', 499));
      };
      const onData = (chunk: Buffer | string) => {
        if (settled) return;
        if (signal.aborted) {
          onAbort();
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        rawBytes += buf.length;
        if (rawBytes > maxBytes) {
          fail(
            new DeviceTransferError(
              'execution_failed',
              `Upload exceeds maxBytes limit (${maxBytes} bytes).`,
              413
            )
          );
          return;
        }
        const ok = ws.write(buf);
        if (!ok) {
          stream.pause();
          ws.once('drain', () => {
            if (!settled) stream.resume();
          });
        }
      };
      const onEnd = () => {
        if (settled) return;
        ws.end(() => {
          wsClosed = true;
          succeed();
        });
      };
      const onError = (err: Error) => {
        fail(err);
      };
      const onWsError = (err: Error) => {
        fail(err);
      };
      const onClose = () => {
        if (!settled && !stream.readableEnded) {
          fail(new DeviceTransferError('cancelled', 'Client disconnected before upload completed.', 499));
        }
      };
      const cleanup = () => {
        stream.off('data', onData);
        stream.off('end', onEnd);
        stream.off('error', onError);
        stream.off('close', onClose);
        ws.off('error', onWsError);
        signal.removeEventListener('abort', onAbort);
        if (stream.listenerCount('error') === 0) {
          stream.on('error', () => {});
        }
      };

      signal.addEventListener('abort', onAbort, { once: true });
      ws.once('error', onWsError);
      stream.on('data', onData);
      stream.once('end', onEnd);
      stream.once('error', onError);
      stream.once('close', onClose);
    });

    // Re-check overwrite race right before atomic rename
    const currentExisting = lstatOrNull(destinationHostPath);
    if (currentExisting && !overwrite) {
      throw new DeviceTransferError(
        'already_exists',
        'Destination already exists and overwrite is false.',
        409
      );
    }
    if (currentExisting && currentExisting.isSymbolicLink()) {
      throw new DeviceTransferError(
        'outside_scope',
        'Cannot overwrite a symbolic link destination.',
        400
      );
    }
    if (currentExisting && currentExisting.isDirectory()) {
      throw new DeviceTransferError(
        'invalid_args',
        'Cannot overwrite an existing directory with a single file.',
        400
      );
    }
    tryChownLikeRoot(tempPath, rootStat.uid, rootStat.gid);
    renameSync(tempPath, destinationHostPath);
    return { bytes: rawBytes };
  } catch (err) {
    await closeAndUnlink();
    cleanupCreatedDirs(createdParentDirs);
    throw err;
  }
}

// ---- Token store ----

function createHandle(token: string, record: TransferRecord): TransferHandle {
  activeTokens.set(token, record);
  liveHandles.set(token, record);
  return {
    token,
    url: `/api/device-transfers/${token}`,
    cancel: () => {
      clearTimeout(record.timer);
      activeTokens.delete(token);
      liveHandles.delete(token);
      if (!record.completed && !record.abortController.signal.aborted) {
        record.abortController.abort();
      }
    },
    getUploadResult: () =>
      record.direction === 'upload' ? record.uploadResult : undefined,
    getError: () => record.error,
    isCompleted: () => record.completed,
  };
}

function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

function scheduleExpiry(token: string, record: TransferRecord): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    activeTokens.delete(token);
    liveHandles.delete(token);
    if (!record.completed && !record.abortController.signal.aborted) {
      record.abortController.abort();
    }
  }, TRANSFER_TOKEN_TTL_MS);
  timer.unref?.();
  return timer;
}

export function createDownloadTransferToken(opts: {
  userId: string;
  deviceId: string;
  conversationId: string;
  hostPath: string;
  wireKind: TransferWireKind;
  contentLength: number;
  files: number;
  skipped: number;
  maxBytes: number;
  manifest?: TarManifest;
}): TransferHandle {
  const token = generateToken();
  const record: DownloadTransferRecord = {
    userId: opts.userId,
    deviceId: opts.deviceId,
    conversationId: opts.conversationId,
    direction: 'download',
    wireKind: opts.wireKind,
    hostPath: opts.hostPath,
    contentLength: opts.contentLength,
    files: opts.files,
    skipped: opts.skipped,
    maxBytes: opts.maxBytes,
    manifest: opts.manifest,
    expiresAt: Date.now() + TRANSFER_TOKEN_TTL_MS,
    timer: undefined as unknown as ReturnType<typeof setTimeout>,
    abortController: new AbortController(),
    completed: false,
  };
  record.timer = scheduleExpiry(token, record);
  return createHandle(token, record);
}

export function createUploadTransferToken(opts: {
  userId: string;
  deviceId: string;
  conversationId: string;
  workspaceRoot: string;
  destinationHostPath: string;
  isRoot: boolean;
  overwrite: boolean;
  maxBytes: number;
}): TransferHandle {
  const token = generateToken();
  const record: UploadTransferRecord = {
    userId: opts.userId,
    deviceId: opts.deviceId,
    conversationId: opts.conversationId,
    direction: 'upload',
    workspaceRoot: opts.workspaceRoot,
    destinationHostPath: opts.destinationHostPath,
    isRoot: opts.isRoot,
    overwrite: opts.overwrite,
    maxBytes: opts.maxBytes,
    expiresAt: Date.now() + TRANSFER_TOKEN_TTL_MS,
    timer: undefined as unknown as ReturnType<typeof setTimeout>,
    abortController: new AbortController(),
    completed: false,
  };
  record.timer = scheduleExpiry(token, record);
  return createHandle(token, record);
}

export function cancelTransferTokensForPredicate(
  predicate: (info: { userId: string; deviceId: string; conversationId: string }) => boolean
): void {
  for (const [token, record] of Array.from(liveHandles.entries())) {
    if (!predicate(record)) continue;
    clearTimeout(record.timer);
    activeTokens.delete(token);
    liveHandles.delete(token);
    if (!record.completed && !record.abortController.signal.aborted) {
      record.abortController.abort();
    }
  }
}

export function _resetDeviceTransfersForTests(): void {
  for (const [token, record] of Array.from(liveHandles.entries())) {
    clearTimeout(record.timer);
    activeTokens.delete(token);
    liveHandles.delete(token);
    if (!record.abortController.signal.aborted) {
      record.abortController.abort();
    }
  }
  activeTokens.clear();
  liveHandles.clear();
}

export function _expireTransferTokenForTests(token: string): void {
  const record = activeTokens.get(token);
  if (record) {
    record.expiresAt = Date.now() - 1;
  }
}

function sendImmediateError(req: Request, res: Response, status: number, payload: Record<string, unknown>): void {
  try {
    req.pause();
  } catch {
    // ignore
  }
  if (req.listenerCount('error') === 0) {
    req.on('error', () => {});
  }
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  res.setHeader('Connection', 'close');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(payload);
  res.once('finish', () => {
    try {
      req.destroy();
    } catch {
      // ignore
    }
  });
}

/**
 * Express handler for GET and PUT /api/device-transfers/:token.
 * Raw streaming; enforces single-use, 5-min expiry, direction binding, optional cookie user match, and maxBytes.
 * Never logs tokens.
 */
export async function handleDeviceTransferHttp(req: Request, res: Response): Promise<void> {
  const token = typeof req.params.token === 'string' ? req.params.token : '';
  if (!token) {
    sendImmediateError(req, res, 404, { error: 'Invalid or expired transfer token' });
    return;
  }

  const record = activeTokens.get(token);
  if (!record || Date.now() > record.expiresAt) {
    if (record) {
      clearTimeout(record.timer);
      activeTokens.delete(token);
      liveHandles.delete(token);
    }
    sendImmediateError(req, res, 404, { error: 'Invalid or expired transfer token' });
    return;
  }

  const method = req.method.toUpperCase();
  const expectedMethod = record.direction === 'download' ? 'GET' : 'PUT';
  if (method !== expectedMethod) {
    sendImmediateError(req, res, 405, {
      error: `Method ${method} is not allowed for this transfer token`,
    });
    return;
  }

  // Optional auth header/cookie verification: if authenticated, caller MUST match token's user
  const caller = authenticateCookieHeader(req.headers.cookie);
  if (caller && caller.id !== record.userId) {
    sendImmediateError(req, res, 403, {
      error: 'Transfer token does not belong to authenticated user',
    });
    return;
  }

  // Consume token atomically so concurrent requests cannot reuse it
  activeTokens.delete(token);
  clearTimeout(record.timer);

  try {
    if (record.direction === 'download') {
      if (record.contentLength > record.maxBytes) {
        record.error = new DeviceTransferError(
          'execution_failed',
          `Transfer exceeds maxBytes limit (${record.maxBytes} bytes).`,
          413
        );
        sendImmediateError(req, res, 413, { error: record.error.message });
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(record.contentLength));
      res.setHeader('X-Ensemble-Transfer-Kind', record.wireKind);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200);

      try {
        if (record.wireKind === 'file') {
          const st = lstatOrNull(record.hostPath);
          if (!st || st.isSymbolicLink() || !st.isFile() || st.size !== record.contentLength) {
            throw new DeviceTransferError(
              'execution_failed',
              'Source file changed before transfer started.',
              409
            );
          }
          if (record.contentLength > 0) {
            const rs = createReadStream(record.hostPath);
            // Keep an error listener attached through destroy() so teardown can never emit unhandled 'error'
            rs.on('error', () => {});
            try {
              for await (const chunk of rs) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                await writeChunkWithBackpressure(res, buf, record.abortController.signal);
              }
            } finally {
              rs.destroy();
            }
          }
        } else if (record.manifest) {
          await streamTarManifestToResponse(record.manifest, res, record.abortController.signal);
        } else {
          throw new DeviceTransferError('execution_failed', 'Missing tar manifest.', 500);
        }
        record.completed = true;
        res.end();
      } catch (err) {
        const transferErr =
          err instanceof DeviceTransferError
            ? err
            : new DeviceTransferError('execution_failed', 'Failed to stream transfer payload.', 500);
        record.error = transferErr;
        if (!res.headersSent) {
          sendImmediateError(req, res, transferErr.httpStatus, { error: transferErr.message });
        } else {
          if (res.listenerCount('error') === 0) {
            res.on('error', () => {});
          }
          res.destroy();
        }
      }
      return;
    }

    // PUT upload direction
    const rawKindHeader = req.headers[TRANSFER_KIND_HEADER];
    const kindHeader = Array.isArray(rawKindHeader)
      ? rawKindHeader[0]?.trim().toLowerCase()
      : typeof rawKindHeader === 'string'
        ? rawKindHeader.trim().toLowerCase()
        : '';
    if (kindHeader !== 'file' && kindHeader !== 'tar') {
      record.error = new DeviceTransferError(
        'invalid_args',
        'Missing or invalid X-Ensemble-Transfer-Kind header (expected "file" or "tar").',
        400
      );
      sendImmediateError(req, res, 400, { error: record.error.message });
      return;
    }

    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number(Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader);
      if (Number.isFinite(declared) && declared > record.maxBytes) {
        record.error = new DeviceTransferError(
          'execution_failed',
          `Upload exceeds maxBytes limit (${record.maxBytes} bytes).`,
          413
        );
        sendImmediateError(req, res, 413, { error: record.error.message });
        return;
      }
    }

    try {
      if (kindHeader === 'file') {
        const result = await writeFileStreamToWorkspace({
          stream: req,
          workspaceRoot: record.workspaceRoot,
          destinationHostPath: record.destinationHostPath,
          isRoot: record.isRoot,
          overwrite: record.overwrite,
          maxBytes: record.maxBytes,
          signal: record.abortController.signal,
        });
        record.uploadResult = {
          kind: 'file',
          bytes: result.bytes,
          files: 1,
          skipped: 0,
        };
        record.completed = true;
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({ bytes: result.bytes });
      } else {
        const result = await extractTarStreamToWorkspace({
          stream: req,
          workspaceRoot: record.workspaceRoot,
          destinationHostPath: record.destinationHostPath,
          isRoot: record.isRoot,
          overwrite: record.overwrite,
          maxBytes: record.maxBytes,
          signal: record.abortController.signal,
        });
        record.uploadResult = {
          kind: 'directory',
          bytes: result.unpackedBytes,
          files: result.files,
          skipped: result.skipped,
        };
        record.completed = true;
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({ bytes: result.bytes });
      }
    } catch (err) {
      const transferErr =
        err instanceof DeviceTransferError
          ? err
          : new DeviceTransferError(
              'execution_failed',
              err instanceof Error ? err.message : 'Transfer upload failed.',
              500
            );
      record.error = transferErr;
      sendImmediateError(req, res, transferErr.httpStatus, {
        error: transferErr.message,
        code: transferErr.code,
      });
    }
  } finally {
    liveHandles.delete(token);
  }
}
