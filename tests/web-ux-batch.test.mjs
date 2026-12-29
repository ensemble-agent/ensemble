import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-ux-batch-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;
process.env.ENSEMBLE_DISABLE_DOCKER = '1';

const { createZipBufferFromDirectory } = await import('../dist/server/workspace-zip.js');
const {
  createUser,
  createConversation,
  saveMessage,
  updateConversation,
  markConversationRead,
  incrementConversationUnread,
  searchUserConversations,
  getUserVoicePreferences,
  updateUserVoicePreferences,
  getUserVoiceSecretsInternal,
} = await import('../dist/server/db.js');
const {
  writeWorkspaceTextFile,
  renameWorkspaceEntry,
  searchWorkspaceFiles,
  buildWorkspaceZip,
  getWorkspaceGitStatus,
  getWorkspaceGitDiff,
  listWorkspaceDirectory,
} = await import('../dist/server/workspace-files.js');
const { getUserWorkspaceDir } = await import('../dist/server/db.js');

test.after(() => {
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('createZipBufferFromDirectory builds a valid PKZIP buffer and skips node_modules/.git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ensemble-zip-src-'));
  try {
    writeFileSync(join(dir, 'hello.txt'), 'hello ensemble');
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'sub', 'data.json'), '{"ok":true}');
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'ignored');

    const zip = createZipBufferFromDirectory(dir);
    assert.ok(zip.length > 50);
    // PK\x03\x04 local file header magic
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const asStr = zip.toString('latin1');
    assert.ok(asStr.includes('hello.txt'));
    assert.ok(asStr.includes('sub/data.json'));
    assert.ok(!asStr.includes('node_modules'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('conversations support archive, unread count, mark read, and tenant-scoped full-text search', () => {
  const alice = createUser({ username: 'alice_ux', email: 'alice_ux@test.local', passwordHash: 'hash', role: 'user' });
  const bob = createUser({ username: 'bob_ux', email: 'bob_ux@test.local', passwordHash: 'hash', role: 'user' });

  const c1 = createConversation({ id: 'conv-ux-1', userId: alice.id, title: 'Quarterly Plan' });
  saveMessage({
    id: 'msg-ux-1',
    conversationId: c1.id,
    userId: alice.id,
    role: 'assistant',
    content: 'The secret roadmap milestone is supernova launch.',
    createdAt: Date.now(),
  });

  const c2 = createConversation({ id: 'conv-ux-2', userId: alice.id, title: 'Old Archive Chat' });
  saveMessage({
    id: 'msg-ux-2',
    conversationId: c2.id,
    userId: alice.id,
    role: 'user',
    content: 'Another supernova note in archived chat.',
    createdAt: Date.now(),
  });
  updateConversation(c2.id, alice.id, { archived: true });

  const afterUnread = incrementConversationUnread(c1.id, alice.id);
  assert.equal(afterUnread.unreadCount, 1);
  const afterRead = markConversationRead(c1.id, alice.id);
  assert.equal(afterRead.unreadCount, 0);

  // Alice finds c1 only when archived excluded
  const activeResults = searchUserConversations(alice.id, 'supernova', { includeArchived: false });
  assert.equal(activeResults.length, 1);
  assert.equal(activeResults[0].conversation.id, c1.id);
  assert.equal(activeResults[0].matchSource, 'message');
  assert.ok(activeResults[0].snippet.includes('supernova'));

  // Alice finds both when archived included
  const allResults = searchUserConversations(alice.id, 'supernova', { includeArchived: true });
  assert.equal(allResults.length, 2);

  // Bob sees zero results (strict tenant isolation)
  const bobResults = searchUserConversations(bob.id, 'supernova', { includeArchived: true });
  assert.equal(bobResults.length, 0);
});

test('per-user voice preferences encrypt API keys at rest and never return them in public view', () => {
  const user = createUser({ username: 'voice_u', email: 'voice_u@test.local', passwordHash: 'hash', role: 'user' });
  const initial = getUserVoicePreferences(user.id);
  assert.equal(initial.sttMode, 'default');
  assert.equal(initial.sttHasApiKey, false);

  const updated = updateUserVoicePreferences(user.id, {
    sttMode: 'openai',
    sttPreset: 'groqcloud',
    sttModel: 'whisper-large-v3-turbo',
    sttApiKey: 'sk-user-secret-stt',
    ttsMode: 'openai',
    ttsVoice: 'zephyr',
    ttsApiKey: 'sk-user-secret-tts',
    ttsAutoPlay: true,
    ttsRate: 1.4,
  });

  assert.equal(updated.sttHasApiKey, true);
  assert.equal(updated.ttsHasApiKey, true);
  assert.equal(updated.ttsAutoPlay, true);
  assert.equal(updated.ttsRate, 1.4);
  assert.equal('sttApiKey' in updated, false);
  assert.equal('ttsApiKey' in updated, false);

  const secrets = getUserVoiceSecretsInternal(user.id);
  assert.equal(secrets.sttApiKey, 'sk-user-secret-stt');
  assert.equal(secrets.ttsApiKey, 'sk-user-secret-tts');

  const cleared = updateUserVoicePreferences(user.id, { clearSttApiKey: true });
  assert.equal(cleared.sttHasApiKey, false);
  assert.equal(getUserVoiceSecretsInternal(user.id).sttApiKey, '');
});

test('workspace rename, search, zip, and git status/diff work safely and reject path traversal', () => {
  const user = createUser({ username: 'ws_u', email: 'ws_u@test.local', passwordHash: 'hash', role: 'user' });
  const conv = createConversation({ id: 'conv-ws-ux', userId: user.id, title: 'WS UX' });

  writeWorkspaceTextFile(user.id, conv.id, 'notes/alpha.md', '# Alpha\nline 2\n');
  const renamed = renameWorkspaceEntry(user.id, conv.id, 'notes/alpha.md', 'notes/beta.md');
  assert.equal(renamed.path, 'notes/beta.md');

  // Traversal blocked
  assert.throws(() => renameWorkspaceEntry(user.id, conv.id, 'notes/beta.md', '../escape.md'));

  // Search finds nested file
  const found = searchWorkspaceFiles(user.id, conv.id, 'beta', { includeHidden: false });
  assert.equal(found.length, 1);
  assert.equal(found[0].path, 'notes/beta.md');

  // Hidden file excluded by default
  writeWorkspaceTextFile(user.id, conv.id, '.env', 'KEY=1\n');
  assert.equal(searchWorkspaceFiles(user.id, conv.id, '.env', { includeHidden: false }).length, 0);
  assert.equal(searchWorkspaceFiles(user.id, conv.id, '.env', { includeHidden: true }).length, 1);

  // Zip archive succeeds
  const zip = buildWorkspaceZip(user.id, conv.id, '', false);
  assert.equal(zip.name, 'workspace.zip');
  assert.equal(zip.buffer.readUInt32LE(0), 0x04034b50);

  // Git status & diff inside workspace (use GIT_DIR clean env)
  const wsDir = getUserWorkspaceDir(user.id, conv.id);
  const gitEnv = { ...process.env };
  delete gitEnv.GIT_DIR;
  delete gitEnv.GIT_WORK_TREE;
  execFileSync('git', ['init', '-b', 'main'], { cwd: wsDir, env: gitEnv });
  execFileSync('git', ['-c', 'safe.directory=*', 'config', 'user.email', 'test@local'], { cwd: wsDir, env: gitEnv });
  execFileSync('git', ['-c', 'safe.directory=*', 'config', 'user.name', 'Test'], { cwd: wsDir, env: gitEnv });
  execFileSync('git', ['-c', 'safe.directory=*', 'add', 'notes/beta.md'], { cwd: wsDir, env: gitEnv });
  execFileSync('git', ['-c', 'safe.directory=*', 'commit', '-m', 'init'], { cwd: wsDir, env: gitEnv });

  writeWorkspaceTextFile(user.id, conv.id, 'notes/beta.md', '# Alpha\nline 2 modified\n');
  const status = getWorkspaceGitStatus(user.id, conv.id);
  assert.equal(status.isGitRepo, true);
  assert.equal(status.branch, 'main');
  assert.ok(status.files.some((f) => f.path === 'notes/beta.md' && f.category === 'modified'));

  const diff = getWorkspaceGitDiff(user.id, conv.id, 'notes/beta.md', false);
  assert.equal(diff.isGitRepo, true);
  assert.ok(diff.diff.includes('+line 2 modified'));

  // "All diff" includes staged, unstaged, AND untracked files
  writeWorkspaceTextFile(user.id, conv.id, 'notes/staged.md', 'staged content\n');
  execFileSync('git', ['-c', 'safe.directory=*', 'add', 'notes/staged.md'], { cwd: wsDir, env: gitEnv });
  writeWorkspaceTextFile(user.id, conv.id, 'notes/untracked.md', 'brand new untracked\n');
  const allDiff = getWorkspaceGitDiff(user.id, conv.id, '', false);
  assert.equal(allDiff.isGitRepo, true);
  assert.ok(allDiff.diff.includes('notes/staged.md'));
  assert.ok(allDiff.diff.includes('+line 2 modified'));
  assert.ok(allDiff.diff.includes('notes/untracked.md'));
  assert.ok(allDiff.diff.includes('+brand new untracked'));

  // Directory listing still works
  const listing = listWorkspaceDirectory(user.id, conv.id, 'notes');
  assert.equal(listing.entries.length, 3);
});
