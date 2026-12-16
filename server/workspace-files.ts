import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, posix, resolve } from 'node:path';
import type { WorkspaceFileEntry } from '../shared/types.js';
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
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.c': 'text/x-c; charset=utf-8',
  '.cpp': 'text/x-c++; charset=utf-8',
  '.rs': 'text/x-rust; charset=utf-8',
  '.go': 'text/x-go; charset=utf-8',
};

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.pdf',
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
  '.ogg',
  '.wav',
  '.exe',
  '.so',
  '.dylib',
  '.dll',
  '.bin',
  '.wasm',
  '.sqlite',
  '.db',
]);

export function detectMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function normalizeWorkspaceRelPath(requestedPath?: string | null): string {
  let raw = (requestedPath ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('file://')) {
    raw = raw.slice('file://'.length);
  }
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
  return readFileContentTarget(resolveSafeHostPath(userId, conversationId, requestedPath));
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
  return resolveDownloadTarget(resolveSafeHostPath(userId, conversationId, requestedPath));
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
