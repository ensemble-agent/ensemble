import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, posix, resolve } from 'node:path';
import type {
  AttachmentCategory,
  ChatAttachment,
  WorkspaceFileEntry,
  WorkspaceGitDiffResult,
  WorkspaceGitFileStatus,
  WorkspaceGitStatus,
  WorkspaceSearchResult,
} from '../shared/types.js';
import { createZipBufferFromDirectory } from './workspace-zip.js';
import {
  SANDBOX_GID,
  SANDBOX_UID,
  chownRecursiveBestEffort,
  mapContainerPathToHost,
} from './acp-manager.js';
import { getProjectWorkspaceDir, getUserConversation, getUserProject, getUserWorkspaceDir } from './db.js';

const MAX_INLINE_EDIT_BYTES = 2 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.scss': 'text/x-scss; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.sql': 'text/x-sql; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.rtf': 'application/rtf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.db': 'application/x-sqlite3',
  '.sqlite': 'application/x-sqlite3',
  '.sqlite3': 'application/x-sqlite3',
  '.duckdb': 'application/octet-stream',
  '.parquet': 'application/octet-stream',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.c': 'text/x-c; charset=utf-8',
  '.cpp': 'text/x-c++; charset=utf-8',
  '.rs': 'text/x-rust; charset=utf-8',
  '.go': 'text/x-go; charset=utf-8',
  '.java': 'text/x-java-source; charset=utf-8',
  '.rb': 'text/x-ruby; charset=utf-8',
  '.php': 'text/x-php; charset=utf-8',
  '.swift': 'text/x-swift; charset=utf-8',
};

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.heic',
  '.ico',
  '.bmp',
  '.pdf',
  '.docx',
  '.xlsx',
  '.pptx',
  '.doc',
  '.xls',
  '.ppt',
  '.rtf',
  '.odt',
  '.ods',
  '.odp',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.ogg',
  '.wav',
  '.m4a',
  '.flac',
  '.exe',
  '.so',
  '.dylib',
  '.dll',
  '.bin',
  '.wasm',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.duckdb',
  '.parquet',
]);

const DATABASE_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3', '.duckdb', '.parquet', '.mdb', '.accdb']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.heic']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi']);
const DOC_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt', '.rtf', '.odt', '.ods', '.odp']);
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.xml', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.cfg', '.log', '.env', '.html', '.htm', '.css', '.scss', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py',
  '.sh', '.bash', '.zsh', '.sql', '.c', '.h', '.cpp', '.hpp', '.rs', '.go', '.java', '.kt', '.swift', '.rb', '.php',
  '.vue', '.svelte', '.svg', '.dockerfile', '.gitignore',
]);

export function classifyAttachmentCategory(
  filename: string,
  mimeType?: string | null,
  buf?: Buffer
): AttachmentCategory {
  const ext = extname(filename).toLowerCase();
  const baseLower = basename(filename).toLowerCase();
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();

  if (DATABASE_EXTENSIONS.has(ext) || mime === 'application/x-sqlite3' || mime === 'application/vnd.sqlite3') {
    return 'database';
  }
  if (ext === '.svg' || mime === 'image/svg+xml') {
    return 'text';
  }
  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) {
    return 'image';
  }
  if (VIDEO_EXTENSIONS.has(ext) || mime.startsWith('video/')) {
    return 'video';
  }
  if (
    DOC_EXTENSIONS.has(ext) ||
    mime === 'application/pdf' ||
    mime === 'application/msword' ||
    mime === 'application/rtf' ||
    mime.startsWith('application/vnd.openxmlformats-officedocument.') ||
    mime.startsWith('application/vnd.ms-') ||
    mime.startsWith('application/vnd.oasis.opendocument.')
  ) {
    return 'doc';
  }
  if (
    TEXT_EXTENSIONS.has(ext) ||
    baseLower === 'dockerfile' ||
    baseLower === 'makefile' ||
    baseLower === 'readme' ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/x-ndjson' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript'
  ) {
    return 'text';
  }
  if (buf && !isProbablyBinary(filename, buf)) {
    return 'text';
  }
  return 'binary';
}

export function isAttachmentCategoryAttachedToContext(category: AttachmentCategory): boolean {
  return category === 'image' || category === 'video' || category === 'text' || category === 'doc';
}

/** Image type from the file's magic bytes; names and client-declared types are often wrong. */
export function sniffImageMimeType(data: Buffer): string | null {
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (/^GIF8[79]a/.test(data.toString('latin1', 0, 6))) return 'image/gif';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export function detectMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function normalizeWorkspaceRelPath(requestedPath?: string | null): string {
  let raw = (requestedPath ?? '').trim();
  if (!raw) return '';
  raw = raw.replace(/^sandbox:/, '').replace(/^file:(\/\/(localhost)?)?/, '');
  // Strip trailing line/column anchor like :42 or :42:10 or #L10-L20
  raw = raw.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
  raw = raw.replace(/\\/g, '/');
  if (raw === '/workspace' || raw === 'workspace' || raw === '.' || raw === './') return '';
  if (raw.startsWith('/workspace/')) {
    raw = raw.slice('/workspace/'.length);
  } else if (raw.startsWith('./')) {
    raw = raw.slice(2);
  } else {
    raw = raw.replace(/^\/+/, '');
  }
  const normalized = posix.normalize(raw);
  if (normalized === '.' || normalized === './') return '';
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`Path escapes isolated workspace: ${requestedPath}`);
  }
  return normalized.replace(/^\/+/, '');
}

function resolveSafeHostPath(userId: string, conversationId: string, requestedPath?: string | null): {
  rootDir: string;
  relPath: string;
  fullRelPath: string;
  hostPath: string;
  projectRootDir: string | null;
} {
  const workspaceHostDir = getUserWorkspaceDir(userId, conversationId);
  const fullRelPath = normalizeWorkspaceRelPath(requestedPath);
  const conv = getUserConversation(conversationId, userId);
  const project = conv?.projectId ? getUserProject(conv.projectId, userId) : null;
  const projectRootDir = project ? getProjectWorkspaceDir(userId, project.id) : null;

  if (projectRootDir && (fullRelPath === 'project' || fullRelPath.startsWith('project/'))) {
    const subRel = fullRelPath === 'project' ? '' : fullRelPath.slice('project/'.length);
    const hostPath = mapContainerPathToHost('/workspace/project', projectRootDir, subRel ? `/workspace/project/${subRel}` : '/workspace/project');
    return { rootDir: projectRootDir, relPath: subRel, fullRelPath, hostPath, projectRootDir };
  }

  const containerPath = fullRelPath ? `/workspace/${fullRelPath}` : '/workspace';
  const hostPath = mapContainerPathToHost('/workspace', workspaceHostDir, containerPath);
  return { rootDir: workspaceHostDir, relPath: fullRelPath, fullRelPath, hostPath, projectRootDir };
}

function resolveSafeProjectHostPath(userId: string, projectId: string, requestedPath?: string | null): {
  rootDir: string;
  relPath: string;
  fullRelPath: string;
  hostPath: string;
  projectRootDir: string | null;
} {
  const project = getUserProject(projectId, userId);
  if (!project) {
    throw new Error('Project not found.');
  }
  const projectRoot = getProjectWorkspaceDir(userId, project.id);
  const relPath = normalizeWorkspaceRelPath(requestedPath);
  const containerPath = relPath ? `/workspace/${relPath}` : '/workspace';
  const hostPath = mapContainerPathToHost('/workspace', projectRoot, containerPath);
  return { rootDir: projectRoot, relPath, fullRelPath: relPath, hostPath, projectRootDir: null };
}

function isProbablyBinary(filePath: string, buf: Buffer): boolean {
  const ext = extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

function listDirectoryTarget(target: {
  rootDir: string;
  fullRelPath: string;
  hostPath: string;
  projectRootDir: string | null;
}): { path: string; entries: WorkspaceFileEntry[] } {
  const { rootDir, fullRelPath, hostPath, projectRootDir } = target;
  if (!existsSync(hostPath)) {
    throw new Error(`Directory not found: /workspace/${fullRelPath}`);
  }
  const st = statSync(hostPath);
  if (!st.isDirectory()) {
    throw new Error(`Not a directory: /workspace/${fullRelPath}`);
  }

  const realRoot = realpathSync(rootDir);
  const entries: WorkspaceFileEntry[] = [];
  for (const dirent of readdirSync(hostPath, { withFileTypes: true })) {
    const childHost = resolve(hostPath, dirent.name);
    let childStat;
    try {
      if (dirent.isSymbolicLink()) {
        const realTarget = realpathSync(childHost);
        if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}/`)) {
          continue;
        }
      }
      childStat = statSync(childHost);
    } catch {
      continue;
    }
    const childRel = fullRelPath ? `${fullRelPath}/${dirent.name}` : dirent.name;
    entries.push({
      name: dirent.name,
      path: childRel,
      isDirectory: childStat.isDirectory(),
      size: childStat.isDirectory() ? 0 : childStat.size,
      modifiedAt: Math.round(childStat.mtimeMs),
    });
  }

  // Expose mounted project folder at workspace root if chat belongs to a project
  if (!fullRelPath && projectRootDir && !entries.some((e) => e.name === 'project')) {
    try {
      const pStat = statSync(projectRootDir);
      entries.push({
        name: 'project',
        path: 'project',
        isDirectory: true,
        size: 0,
        modifiedAt: Math.round(pStat.mtimeMs),
      });
    } catch {
      // ignore
    }
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return { path: fullRelPath, entries };
}

export function listWorkspaceDirectory(
  userId: string,
  conversationId: string,
  requestedDir = ''
): { path: string; entries: WorkspaceFileEntry[] } {
  return listDirectoryTarget(resolveSafeHostPath(userId, conversationId, requestedDir));
}

export function listProjectDirectory(
  userId: string,
  projectId: string,
  requestedDir = ''
): { path: string; entries: WorkspaceFileEntry[] } {
  return listDirectoryTarget(resolveSafeProjectHostPath(userId, projectId, requestedDir));
}

function readFileContentTarget(target: {
  relPath: string;
  fullRelPath: string;
  hostPath: string;
}): {
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  mimeType: string;
  isBinary: boolean;
  tooLarge: boolean;
  content: string;
} {
  const { relPath, fullRelPath, hostPath } = target;
  if (!relPath) {
    throw new Error('File path is required.');
  }
  if (!existsSync(hostPath)) {
    throw new Error(`File not found: /workspace/${fullRelPath}`);
  }
  const st = statSync(hostPath);
  if (st.isDirectory()) {
    throw new Error(`Path is a directory: /workspace/${fullRelPath}`);
  }
  const mimeType = detectMimeType(fullRelPath);
  if (st.size > MAX_INLINE_EDIT_BYTES) {
    return {
      path: fullRelPath,
      name: basename(fullRelPath),
      size: st.size,
      modifiedAt: Math.round(st.mtimeMs),
      mimeType,
      isBinary: BINARY_EXTENSIONS.has(extname(fullRelPath).toLowerCase()),
      tooLarge: true,
      content: '',
    };
  }
  const buf = readFileSync(hostPath);
  const isBinary = isProbablyBinary(fullRelPath, buf);
  return {
    path: fullRelPath,
    name: basename(fullRelPath),
    size: st.size,
    modifiedAt: Math.round(st.mtimeMs),
    mimeType,
    isBinary,
    tooLarge: false,
    content: isBinary ? '' : buf.toString('utf8'),
  };
}

export function readWorkspaceFileContent(
  userId: string,
  conversationId: string,
  requestedPath: string
) {
  return readFileContentTarget(resolveLinkedFileTarget(userId, conversationId, requestedPath));
}

const LINK_SEARCH_LIMIT = 20_000;

function listFilesForLinkSearch(rootDir: string, prefix: string, found: Array<[string, string]>): void {
  const pending = [''];
  let seen = 0;
  while (pending.length > 0 && seen < LINK_SEARCH_LIMIT) {
    const dir = pending.shift()!;
    let entries;
    try {
      entries = readdirSync(join(rootDir, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      // Dirent types don't follow symlinks, so the walk stays inside the workspace.
      if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
        pending.push(rel);
      } else if (entry.isFile()) {
        found.push([`${prefix}${rel}`, join(rootDir, rel)]);
      }
    }
  }
}

/**
 * Like resolveSafeHostPath, but for reading: models often link a file by a name relative to some
 * subfolder, by a host-style absolute path, or percent-encoded.
 */
function resolveLinkedFileTarget(userId: string, conversationId: string, requestedPath: string) {
  const exact = resolveSafeHostPath(userId, conversationId, requestedPath);
  if (!exact.fullRelPath || existsSync(exact.hostPath)) return exact;

  let wanted = exact.fullRelPath;
  try {
    wanted = normalizeWorkspaceRelPath(decodeURIComponent(requestedPath));
  } catch {
    // not percent-encoded
  }
  const decoded = resolveSafeHostPath(userId, conversationId, wanted);
  if (!wanted || existsSync(decoded.hostPath)) return decoded;

  const files: Array<[string, string]> = [];
  listFilesForLinkSearch(getUserWorkspaceDir(userId, conversationId), '', files);
  if (exact.projectRootDir) listFilesForLinkSearch(exact.projectRootDir, 'project/', files);

  let best: { rel: string; score: number; mtime: number } | null = null;
  for (const [rel, hostPath] of files) {
    let score = 0;
    if (rel.endsWith(`/${wanted}`)) score = 2;
    else if (rel.includes('/') && wanted.endsWith(`/${rel}`)) score = 1;
    if (!score) continue;
    const mtime = statSync(hostPath).mtimeMs;
    if (!best || score > best.score || (score === best.score && mtime > best.mtime)) {
      best = { rel, score, mtime };
    }
  }
  return best ? resolveSafeHostPath(userId, conversationId, best.rel) : decoded;
}

export function readProjectFileContent(
  userId: string,
  projectId: string,
  requestedPath: string
) {
  return readFileContentTarget(resolveSafeProjectHostPath(userId, projectId, requestedPath));
}

function resolveDownloadTarget(target: {
  relPath: string;
  fullRelPath: string;
  hostPath: string;
}): { path: string; hostPath: string; name: string; size: number; mimeType: string } {
  const { relPath, fullRelPath, hostPath } = target;
  if (!relPath) {
    throw new Error('File path is required.');
  }
  if (!existsSync(hostPath)) {
    throw new Error(`File not found: /workspace/${fullRelPath}`);
  }
  const st = statSync(hostPath);
  if (!st.isFile()) {
    throw new Error(`Not a regular file: /workspace/${fullRelPath}`);
  }
  return {
    path: fullRelPath,
    hostPath,
    name: basename(fullRelPath),
    size: st.size,
    mimeType: detectMimeType(fullRelPath),
  };
}

export function resolveWorkspaceDownloadFile(
  userId: string,
  conversationId: string,
  requestedPath: string
) {
  return resolveDownloadTarget(resolveLinkedFileTarget(userId, conversationId, requestedPath));
}

export function resolveProjectDownloadFile(
  userId: string,
  projectId: string,
  requestedPath: string
) {
  return resolveDownloadTarget(resolveSafeProjectHostPath(userId, projectId, requestedPath));
}

function writeTextFileTarget(
  target: { rootDir: string; relPath: string; fullRelPath: string; hostPath: string },
  content: string
): WorkspaceFileEntry {
  const { rootDir, relPath, fullRelPath, hostPath } = target;
  if (!relPath) {
    throw new Error('File path is required.');
  }
  if (existsSync(hostPath) && statSync(hostPath).isDirectory()) {
    throw new Error(`Cannot overwrite directory: /workspace/${fullRelPath}`);
  }
  const parentHost = dirname(hostPath);
  mkdirSync(parentHost, { recursive: true });
  writeFileSync(hostPath, content, 'utf8');
  try {
    chmodSync(hostPath, 0o664);
    chownSync(hostPath, SANDBOX_UID, SANDBOX_GID);
  } catch {
    // ignore in non-root dev environments
  }
  chownRecursiveBestEffort(rootDir, SANDBOX_UID, SANDBOX_GID, 0o775);
  const st = statSync(hostPath);
  return {
    name: basename(fullRelPath),
    path: fullRelPath,
    isDirectory: false,
    size: st.size,
    modifiedAt: Math.round(st.mtimeMs),
  };
}

export function writeWorkspaceTextFile(
  userId: string,
  conversationId: string,
  requestedPath: string,
  content: string
): WorkspaceFileEntry {
  return writeTextFileTarget(resolveSafeHostPath(userId, conversationId, requestedPath), content);
}

export function writeProjectTextFile(
  userId: string,
  projectId: string,
  requestedPath: string,
  content: string
): WorkspaceFileEntry {
  return writeTextFileTarget(resolveSafeProjectHostPath(userId, projectId, requestedPath), content);
}

function writeUploadedFileTarget(
  resolveTarget: (targetRel: string) => {
    rootDir: string;
    relPath: string;
    fullRelPath: string;
    hostPath: string;
  },
  requestedDir: string,
  rawFilename: string,
  data: Buffer,
  maxBytes: number
): WorkspaceFileEntry {
  if (data.byteLength > maxBytes) {
    throw new Error(
      `Uploaded file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`
    );
  }
  const safeName = basename(rawFilename.trim()).replace(/[/\\]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Invalid filename.');
  }
  const dirRel = normalizeWorkspaceRelPath(requestedDir);
  const targetRel = dirRel ? `${dirRel}/${safeName}` : safeName;
  const { rootDir, fullRelPath, hostPath } = resolveTarget(targetRel);
  if (existsSync(hostPath) && statSync(hostPath).isDirectory()) {
    throw new Error(`Cannot overwrite directory: /workspace/${fullRelPath}`);
  }
  mkdirSync(dirname(hostPath), { recursive: true });
  writeFileSync(hostPath, data);
  try {
    chmodSync(hostPath, 0o664);
    chownSync(hostPath, SANDBOX_UID, SANDBOX_GID);
  } catch {
    // ignore
  }
  chownRecursiveBestEffort(rootDir, SANDBOX_UID, SANDBOX_GID, 0o775);
  const st = statSync(hostPath);
  return {
    name: safeName,
    path: fullRelPath,
    isDirectory: false,
    size: st.size,
    modifiedAt: Math.round(st.mtimeMs),
  };
}

export function writeWorkspaceUploadedFile(
  userId: string,
  conversationId: string,
  requestedDir: string,
  rawFilename: string,
  data: Buffer,
  maxBytes: number
): WorkspaceFileEntry {
  return writeUploadedFileTarget(
    (targetRel) => resolveSafeHostPath(userId, conversationId, targetRel),
    requestedDir,
    rawFilename,
    data,
    maxBytes
  );
}

export function uploadConversationAttachment(params: {
  userId: string;
  conversationId: string;
  filename: string;
  mimeType?: string | null;
  data: Buffer;
  maxBytes: number;
}): ChatAttachment {
  const sanitized = basename((params.filename || '').trim()).replace(/[/\\]/g, '_') || 'upload.bin';
  const ext = extname(sanitized);
  const stem = ext ? sanitized.slice(0, -ext.length) : sanitized;
  let finalName = sanitized;
  let attempt = 0;
  while (attempt < 20) {
    const candidateRel = `uploads/${finalName}`;
    const { hostPath } = resolveSafeHostPath(params.userId, params.conversationId, candidateRel);
    if (!existsSync(hostPath)) {
      break;
    }
    const suffix = randomBytes(3).toString('hex');
    finalName = `${stem}-${suffix}${ext}`;
    attempt += 1;
  }

  const entry = writeWorkspaceUploadedFile(
    params.userId,
    params.conversationId,
    'uploads',
    finalName,
    params.data,
    params.maxBytes
  );
  const detectedMime = detectMimeType(finalName);
  const rawMime = (params.mimeType || '').split(';')[0].trim();
  const mimeType =
    detectedMime !== 'application/octet-stream'
      ? detectedMime.split(';')[0].trim()
      : rawMime || 'application/octet-stream';
  const category = classifyAttachmentCategory(finalName, mimeType, params.data);
  return {
    id: `att_${Date.now()}_${randomBytes(4).toString('hex')}`,
    name: entry.name,
    workspacePath: entry.path,
    mimeType,
    size: entry.size ?? params.data.byteLength,
    category,
    attachedToContext: isAttachmentCategoryAttachedToContext(category),
  };
}

export function writeProjectUploadedFile(
  userId: string,
  projectId: string,
  requestedDir: string,
  rawFilename: string,
  data: Buffer,
  maxBytes: number
): WorkspaceFileEntry {
  return writeUploadedFileTarget(
    (targetRel) => resolveSafeProjectHostPath(userId, projectId, targetRel),
    requestedDir,
    rawFilename,
    data,
    maxBytes
  );
}

function createDirectoryTarget(target: {
  rootDir: string;
  relPath: string;
  fullRelPath: string;
  hostPath: string;
}): WorkspaceFileEntry {
  const { rootDir, relPath, fullRelPath, hostPath } = target;
  if (!relPath) {
    throw new Error('Folder path is required.');
  }
  mkdirSync(hostPath, { recursive: true });
  chownRecursiveBestEffort(rootDir, SANDBOX_UID, SANDBOX_GID, 0o775);
  const st = statSync(hostPath);
  return {
    name: basename(fullRelPath),
    path: fullRelPath,
    isDirectory: true,
    size: 0,
    modifiedAt: Math.round(st.mtimeMs),
  };
}

export function createWorkspaceDirectory(
  userId: string,
  conversationId: string,
  requestedPath: string
): WorkspaceFileEntry {
  return createDirectoryTarget(resolveSafeHostPath(userId, conversationId, requestedPath));
}

export function createProjectDirectory(
  userId: string,
  projectId: string,
  requestedPath: string
): WorkspaceFileEntry {
  return createDirectoryTarget(resolveSafeProjectHostPath(userId, projectId, requestedPath));
}

function deleteEntryTarget(target: {
  relPath: string;
  fullRelPath: string;
  hostPath: string;
}): { deletedPath: string } {
  const { relPath, fullRelPath, hostPath } = target;
  if (!relPath) {
    throw new Error('Cannot delete workspace root.');
  }
  if (!existsSync(hostPath)) {
    throw new Error(`Path not found: /workspace/${fullRelPath}`);
  }
  // If path itself is a symlink inside workspace, remove the symlink rather than following outside
  lstatSync(hostPath);
  rmSync(hostPath, { recursive: true, force: true });
  return { deletedPath: fullRelPath };
}

export function deleteWorkspaceEntry(
  userId: string,
  conversationId: string,
  requestedPath: string
): { deletedPath: string } {
  return deleteEntryTarget(resolveSafeHostPath(userId, conversationId, requestedPath));
}

export function deleteProjectEntry(
  userId: string,
  projectId: string,
  requestedPath: string
): { deletedPath: string } {
  return deleteEntryTarget(resolveSafeProjectHostPath(userId, projectId, requestedPath));
}

export function renameWorkspaceEntry(
  userId: string,
  conversationId: string,
  fromPath: string,
  toPath: string
): WorkspaceFileEntry {
  const fromTarget = resolveSafeHostPath(userId, conversationId, fromPath);
  const toTarget = resolveSafeHostPath(userId, conversationId, toPath);
  if (!fromTarget.relPath || !toTarget.relPath) {
    throw new Error('Source and destination paths are required.');
  }
  if (fromTarget.fullRelPath === 'project' || toTarget.fullRelPath === 'project') {
    throw new Error('Cannot rename mounted project root.');
  }
  if (!existsSync(fromTarget.hostPath)) {
    throw new Error(`Source not found: /workspace/${fromTarget.fullRelPath}`);
  }
  if (existsSync(toTarget.hostPath)) {
    throw new Error(`Destination already exists: /workspace/${toTarget.fullRelPath}`);
  }
  if (toTarget.hostPath.startsWith(`${fromTarget.hostPath}/`)) {
    throw new Error('Cannot move a folder into itself.');
  }
  const destParent = dirname(toTarget.hostPath);
  if (!existsSync(destParent)) {
    mkdirSync(destParent, { recursive: true });
    chownRecursiveBestEffort(destParent, SANDBOX_UID, SANDBOX_GID);
  }
  renameSync(fromTarget.hostPath, toTarget.hostPath);
  const st = statSync(toTarget.hostPath);
  return {
    name: basename(toTarget.fullRelPath),
    path: toTarget.fullRelPath,
    isDirectory: st.isDirectory(),
    size: st.isDirectory() ? 0 : st.size,
    modifiedAt: Math.round(st.mtimeMs),
  };
}

export function searchWorkspaceFiles(
  userId: string,
  conversationId: string,
  rawQuery: string,
  options?: { includeHidden?: boolean; limit?: number }
): WorkspaceSearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const includeHidden = options?.includeHidden ?? false;
  const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
  const root = resolveSafeHostPath(userId, conversationId, '');
  if (!existsSync(root.hostPath)) return [];

  const rootReal = realpathSync(root.hostPath);
  const results: WorkspaceSearchResult[] = [];
  const skipDirs = new Set(['node_modules', '.git']);

  const walk = (absDir: string, relDir: string) => {
    if (results.length >= limit) return;
    let dirents;
    try {
      dirents = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (results.length >= limit) return;
      if (!includeHidden && d.name.startsWith('.')) continue;
      const absChild = join(absDir, d.name);
      let lst;
      try {
        lst = lstatSync(absChild);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      let realChild: string;
      try {
        realChild = realpathSync(absChild);
      } catch {
        continue;
      }
      if (realChild !== rootReal && !realChild.startsWith(`${rootReal}/`)) continue;

      const relChild = relDir ? posix.join(relDir, d.name) : d.name;
      const isDir = lst.isDirectory();
      if (d.name.toLowerCase().includes(query) || relChild.toLowerCase().includes(query)) {
        results.push({
          name: d.name,
          path: relChild,
          isDirectory: isDir,
          size: isDir ? 0 : lst.size,
          modifiedAt: Math.round(lst.mtimeMs),
        });
      }
      if (isDir && !skipDirs.has(d.name)) {
        walk(realChild, relChild);
      }
    }
  };

  walk(rootReal, '');
  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.path.localeCompare(b.path, undefined, { sensitivity: 'base' });
  });
  return results;
}

export function buildWorkspaceZip(
  userId: string,
  conversationId: string,
  requestedPath = '',
  includeHidden = true
): { name: string; buffer: Buffer } {
  const target = resolveSafeHostPath(userId, conversationId, requestedPath);
  if (!existsSync(target.hostPath)) {
    throw new Error(`Directory not found: /workspace/${target.fullRelPath}`);
  }
  const st = statSync(target.hostPath);
  if (!st.isDirectory()) {
    throw new Error(`Path is not a directory: /workspace/${target.fullRelPath}`);
  }
  const folderName = target.fullRelPath ? basename(target.fullRelPath) : 'workspace';
  const buffer = createZipBufferFromDirectory(target.hostPath, {
    includeHidden,
  });
  return { name: `${folderName}.zip`, buffer };
}

const MAX_GIT_DIFF_BYTES = 512 * 1024;

function runGitReadOnly(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 8000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function findGitRepoDir(userId: string, conversationId: string): string | null {
  const root = resolveSafeHostPath(userId, conversationId, '');
  if (!existsSync(root.hostPath)) return null;
  try {
    const inside = runGitReadOnly(root.hostPath, ['rev-parse', '--is-inside-work-tree']).trim();
    if (inside === 'true') return root.hostPath;
  } catch {
    return null;
  }
  return null;
}

export function getWorkspaceGitStatus(userId: string, conversationId: string): WorkspaceGitStatus {
  const repoDir = findGitRepoDir(userId, conversationId);
  if (!repoDir) {
    return { isGitRepo: false, branch: '', ahead: 0, behind: 0, clean: true, files: [] };
  }

  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  try {
    const out = runGitReadOnly(repoDir, ['status', '--porcelain=v1', '-b', '-uall']);
    const lines = out.split(/\r?\n/).filter(Boolean);
    const files: WorkspaceGitFileStatus[] = [];

    for (const line of lines) {
      if (line.startsWith('## ')) {
        const header = line.slice(3).trim();
        const branchPart = header.split('...')[0].replace(/^No commits yet on /, '').trim();
        branch = branchPart || 'HEAD';
        const aheadMatch = header.match(/ahead (\d+)/);
        const behindMatch = header.match(/behind (\d+)/);
        if (aheadMatch) ahead = Number(aheadMatch[1]);
        if (behindMatch) behind = Number(behindMatch[1]);
        continue;
      }
      if (line.length < 4) continue;
      const indexStatus = line[0];
      const worktreeStatus = line[1];
      let rawPath = line.slice(3).trim();
      let origPath: string | undefined;
      if (rawPath.includes(' -> ')) {
        const parts = rawPath.split(' -> ');
        origPath = parts[0].replace(/^"|"$/g, '');
        rawPath = parts[1].replace(/^"|"$/g, '');
      } else {
        rawPath = rawPath.replace(/^"|"$/g, '');
      }

      if (indexStatus === '?' && worktreeStatus === '?') {
        files.push({
          path: rawPath,
          indexStatus,
          worktreeStatus,
          category: 'untracked',
        });
      } else if (
        indexStatus === 'U' ||
        worktreeStatus === 'U' ||
        (indexStatus === 'A' && worktreeStatus === 'A') ||
        (indexStatus === 'D' && worktreeStatus === 'D')
      ) {
        files.push({
          path: rawPath,
          origPath,
          indexStatus,
          worktreeStatus,
          category: 'conflicted',
        });
      } else {
        if (indexStatus !== ' ') {
          files.push({
            path: rawPath,
            origPath,
            indexStatus,
            worktreeStatus,
            category: 'staged',
          });
        }
        if (worktreeStatus !== ' ') {
          files.push({
            path: rawPath,
            origPath,
            indexStatus,
            worktreeStatus,
            category: 'modified',
          });
        }
      }
    }

    return {
      isGitRepo: true,
      branch,
      ahead,
      behind,
      clean: files.length === 0,
      files,
    };
  } catch {
    return { isGitRepo: false, branch: '', ahead: 0, behind: 0, clean: true, files: [] };
  }
}

export function getWorkspaceGitDiff(
  userId: string,
  conversationId: string,
  requestedPath = '',
  staged = false
): WorkspaceGitDiffResult {
  const repoDir = findGitRepoDir(userId, conversationId);
  if (!repoDir) {
    return { isGitRepo: false, path: '', staged, diff: '', truncated: false };
  }

  let safeRel = '';
  if (requestedPath.trim()) {
    const target = resolveSafeHostPath(userId, conversationId, requestedPath);
    safeRel = target.relPath;
  }

  let diff = '';
  try {
    if (!safeRel && !staged) {
      // "All diff": combine staged changes, unstaged tracked changes, and untracked files
      const sections: string[] = [];
      const stagedDiff = runGitReadOnly(repoDir, ['diff', '--cached', '--no-ext-diff', '--no-color']);
      if (stagedDiff.trim()) sections.push(stagedDiff.trimEnd());
      const unstagedDiff = runGitReadOnly(repoDir, ['diff', '--no-ext-diff', '--no-color']);
      if (unstagedDiff.trim()) sections.push(unstagedDiff.trimEnd());

      const status = getWorkspaceGitStatus(userId, conversationId);
      for (const f of status.files) {
        if (f.category !== 'untracked') continue;
        try {
          const target = resolveSafeHostPath(userId, conversationId, f.path);
          if (!existsSync(target.hostPath) || !statSync(target.hostPath).isFile()) continue;
          const st = statSync(target.hostPath);
          if (st.size > MAX_GIT_DIFF_BYTES) {
            sections.push(`diff --git a/${f.path} b/${f.path}\nnew file mode 100644\nBinary or large untracked file (${st.size} bytes)`);
            continue;
          }
          const buf = readFileSync(target.hostPath);
          if (!isProbablyBinary(f.path, buf)) {
            const textLines = buf.toString('utf8').split(/\r?\n/);
            sections.push(
              [
                `diff --git a/${f.path} b/${f.path}`,
                'new file mode 100644',
                '--- /dev/null',
                `+++ b/${f.path}`,
                `@@ -0,0 +1,${textLines.length} @@`,
                ...textLines.map((l) => `+${l}`),
              ].join('\n')
            );
          } else {
            sections.push(`Binary file ${f.path} (untracked)`);
          }
        } catch {
          // skip unreadable untracked entry
        }
        if (sections.join('\n\n').length > MAX_GIT_DIFF_BYTES) break;
      }
      diff = sections.join('\n\n');
    } else {
      const args = ['diff', '--no-ext-diff', '--no-color'];
      if (staged) args.push('--cached');
      if (safeRel) args.push('--', safeRel);
      diff = runGitReadOnly(repoDir, args);

      // If unstaged diff is empty for a requested untracked file, synthesize an added-file diff
      if (!diff && safeRel && !staged) {
        const target = resolveSafeHostPath(userId, conversationId, safeRel);
        if (existsSync(target.hostPath) && statSync(target.hostPath).isFile()) {
          const buf = readFileSync(target.hostPath);
          if (!isProbablyBinary(safeRel, buf)) {
            const textLines = buf.toString('utf8').split(/\r?\n/);
            diff = [
              `diff --git a/${safeRel} b/${safeRel}`,
              'new file mode 100644',
              '--- /dev/null',
              `+++ b/${safeRel}`,
              `@@ -0,0 +1,${textLines.length} @@`,
              ...textLines.map((l) => `+${l}`),
            ].join('\n');
          } else {
            diff = `Binary file ${safeRel} (untracked)`;
          }
        }
      }
    }
  } catch {
    diff = '';
  }

  const truncated = diff.length > MAX_GIT_DIFF_BYTES;
  if (truncated) {
    diff = `${diff.slice(0, MAX_GIT_DIFF_BYTES)}\n\n... (diff truncated at 512 KB)`;
  }
  return {
    isGitRepo: true,
    path: safeRel,
    staged,
    diff,
    truncated,
  };
}
