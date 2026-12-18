import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-device-transfer-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;
process.env.ENSEMBLE_DISABLE_DOCKER = '1';

const {
  createConversation,
  createSessionToken,
  createUser,
  getDeviceTransferLimits,
  getUserWorkspaceDir,
  updateDeviceTransferLimits,
  updateSiteSettings,
} = await import('../dist/server/db.js');
const { SESSION_COOKIE_NAME, hashPassword, signSessionToken } = await import('../dist/server/auth.js');
const {
  _resetDeviceBridgeForTests,
  callDeviceTool,
  getAttachedDeviceDetails,
  getDeviceControlSettings,
  getDeviceToolsForConversation,
  handleDeviceSocketClosed,
  handleDeviceWsMessage,
} = await import('../dist/server/device-bridge.js');
const {
  _expireTransferTokenForTests,
  _resetDeviceTransfersForTests,
  applyDeferredDirModesSafe,
  createDownloadTransferToken,
  createUploadTransferToken,
  extractTarStreamToWorkspace,
  handleDeviceTransferHttp,
  resolveWorkspaceTransferPath,
  validateTarEntryPath,
} = await import('../dist/server/device-transfer.js');
const { buildDeviceContextAddon } = await import('../dist/server/agent-runtime.js');
const {
  DEFAULT_DEVICE_TRANSFER_BYTES,
  DEVICE_PROTOCOL_VERSION,
  MAX_DEVICE_TRANSFER_BYTES,
  MIN_DEVICE_TRANSFER_BYTES,
} = await import('../dist/shared/device-protocol.js');

const pwHash = hashPassword('transfer-test-pw');
const user1 = createUser({
  username: 'transfer_u1',
  email: 'transfer1@example.com',
  passwordHash: pwHash,
  role: 'user',
});
const user2 = createUser({
  username: 'transfer_u2',
  email: 'transfer2@example.com',
  passwordHash: pwHash,
  role: 'user',
});
const conv1 = createConversation({
  id: 'conv_transfer_1',
  userId: user1.id,
  title: 'Transfer Conv 1',
  modelEntryId: 'model-ensemble-sandbox-pro',
  permissionPolicy: 'ask',
});
const wsDir1 = getUserWorkspaceDir(user1.id, conv1.id);
mkdirSync(wsDir1, { recursive: true });

const user1SessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
  signSessionToken(createSessionToken(user1.id))
)}`;
const user2SessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
  signSessionToken(createSessionToken(user2.id))
)}`;

// Dedicated HTTP server mounting the real raw streaming transfer endpoints
const app = express();
app.get('/api/device-transfers/:token', (req, res) => {
  void handleDeviceTransferHttp(req, res);
});
app.put('/api/device-transfers/:token', (req, res) => {
  void handleDeviceTransferHttp(req, res);
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

function createFakeWs() {
  const sent = [];
  return {
    OPEN: 1,
    readyState: 1,
    sent,
    send(raw) {
      sent.push(JSON.parse(raw));
    },
  };
}

function makeTransferToolDescriptors() {
  return [
    {
      name: 'fs_read',
      description: 'Read a file on the device',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      capability: 'files',
      risk: 'read',
    },
    {
      name: 'fs_transfer_download',
      description: 'Download a file or tar archive from server',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          path: { type: 'string' },
          kind: { type: 'string' },
          overwrite: { type: 'boolean' },
          maxBytes: { type: 'integer' },
        },
      },
      capability: 'files',
      risk: 'write',
    },
    {
      name: 'fs_transfer_upload',
      description: 'Upload a file or tar archive to server',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          path: { type: 'string' },
          maxBytes: { type: 'integer' },
        },
      },
      capability: 'files',
      risk: 'read',
    },
  ];
}

function registerAndAttach(ws, userId, conversationId, opts = {}) {
  const deviceId = opts.deviceId || 'dev-transfer-1';
  handleDeviceWsMessage(ws, { userId }, {
    type: 'device_register',
    protocolVersion: DEVICE_PROTOCOL_VERSION,
    deviceId,
    name: opts.name || 'Laptop',
    platform: 'linux',
    capabilities: opts.capabilities ?? { files: true, info: true },
    tools: opts.tools ?? makeTransferToolDescriptors(),
    approvalMode: 'approve_all',
  });
  handleDeviceWsMessage(ws, { userId }, {
    type: 'device_attach',
    deviceId,
    conversationId,
  });
  return deviceId;
}

function createTarHeader(name, typeFlag, size, mode = 0o644) {
  const buf = Buffer.alloc(512);
  buf.write(name, 0, Math.min(100, Buffer.byteLength(name, 'utf8')), 'utf8');
  buf.write(mode.toString(8).padStart(7, '0'), 100, 7, 'ascii');
  buf[107] = 0;
  buf.write('0000000', 108, 7, 'ascii');
  buf.write('0000000', 116, 7, 'ascii');
  buf.write(size.toString(8).padStart(11, '0'), 124, 11, 'ascii');
  buf[135] = 0;
  buf.write('00000000000', 136, 11, 'ascii');
  buf.fill(0x20, 148, 156);
  buf[156] = typeFlag.charCodeAt(0);
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  buf.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  buf[154] = 0;
  buf[155] = 0x20;
  return buf;
}

function buildRawTar(entries) {
  const chunks = [];
  for (const e of entries) {
    const content = e.data ? Buffer.from(e.data) : Buffer.alloc(0);
    chunks.push(createTarHeader(e.name, e.type || '0', content.length, e.mode || (e.type === '5' ? 0o755 : 0o644)));
    if (content.length > 0) {
      chunks.push(content);
      const pad = (512 - (content.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

test.beforeEach(() => {
  _resetDeviceBridgeForTests();
  _resetDeviceTransfersForTests();
  updateSiteSettings({
    deviceControlEnabled: true,
    deviceToolTimeoutMs: 30_000,
    deviceAllowedTools: null,
  });
  updateDeviceTransferLimits({
    maxTransferUploadBytes: DEFAULT_DEVICE_TRANSFER_BYTES,
    maxTransferDownloadBytes: DEFAULT_DEVICE_TRANSFER_BYTES,
  });
  rmSync(wsDir1, { recursive: true, force: true });
  mkdirSync(wsDir1, { recursive: true });
});

test.after(() => {
  _resetDeviceBridgeForTests();
  _resetDeviceTransfersForTests();
  server.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('transfer limits default to 20 MB, persist, and clamp defensively', () => {
  const defaults = getDeviceControlSettings();
  assert.equal(defaults.maxTransferUploadBytes, 20 * 1024 * 1024);
  assert.equal(defaults.maxTransferDownloadBytes, 20 * 1024 * 1024);

  updateDeviceTransferLimits({
    maxTransferUploadBytes: 50 * 1024 * 1024,
    maxTransferDownloadBytes: 100 * 1024 * 1024,
  });
  const updated = getDeviceControlSettings();
  assert.equal(updated.maxTransferUploadBytes, 50 * 1024 * 1024);
  assert.equal(updated.maxTransferDownloadBytes, 100 * 1024 * 1024);

  updateDeviceTransferLimits({
    maxTransferUploadBytes: 10,
    maxTransferDownloadBytes: 999999 * 1024 * 1024,
  });
  const clamped = getDeviceTransferLimits();
  assert.equal(clamped.maxTransferUploadBytes, MIN_DEVICE_TRANSFER_BYTES);
  assert.equal(clamped.maxTransferDownloadBytes, MAX_DEVICE_TRANSFER_BYTES);
});

test('internal transfer primitives are hidden from exposure and blocked from direct calls', async () => {
  const ws = createFakeWs();
  registerAndAttach(ws, user1.id, conv1.id);

  const tools = getDeviceToolsForConversation(user1.id, conv1.id);
  const names = tools.map((t) => t.name);
  assert.ok(!names.includes('device_fs_transfer_download'));
  assert.ok(!names.includes('device_fs_transfer_upload'));
  assert.ok(names.includes('device_push_file'));
  assert.ok(names.includes('device_pull_file'));

  const callToolSchema = tools.find((t) => t.name === 'device_call');
  assert.ok(!callToolSchema.inputSchema.properties.tool.enum.includes('fs_transfer_download'));
  assert.ok(!callToolSchema.inputSchema.properties.tool.enum.includes('fs_transfer_upload'));

  const listRes = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_list',
    args: {},
  });
  const listedTools = JSON.parse(listRes.content[0].text)[0].tools.map((t) => t.name);
  assert.ok(!listedTools.includes('fs_transfer_download'));
  assert.ok(!listedTools.includes('fs_transfer_upload'));

  const directCall = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'fs_transfer_download', args: {} },
  });
  assert.equal(directCall.ok, false);
  assert.equal(directCall.error?.code, 'not_supported');

  const directTyped = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_fs_transfer_upload',
    args: {},
  });
  assert.equal(directTyped.ok, false);
  assert.equal(directTyped.error?.code, 'not_supported');

  const addon = buildDeviceContextAddon({
    userId: user1.id,
    conversationId: conv1.id,
    attachedDevices: getAttachedDeviceDetails(user1.id, conv1.id),
    deviceControlEnabled: true,
  });
  assert.match(addon, /device_push_file/);
  assert.match(addon, /device_pull_file/);
  assert.doesNotMatch(addon, /fs_transfer_download/);
  assert.doesNotMatch(addon, /fs_transfer_upload/);
});

test('device_push_file / device_pull_file hidden and rejected when primitives missing or files capability disabled', async () => {
  const wsNoPrimitives = createFakeWs();
  registerAndAttach(wsNoPrimitives, user1.id, conv1.id, {
    deviceId: 'dev-no-xfer',
    tools: [makeTransferToolDescriptors()[0]], // only fs_read
  });

  const namesNoPrimitives = getDeviceToolsForConversation(user1.id, conv1.id).map((t) => t.name);
  assert.ok(!namesNoPrimitives.includes('device_push_file'));
  assert.ok(!namesNoPrimitives.includes('device_pull_file'));

  const pushMissing = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_push_file',
    args: { source: 'a.txt', destination: '/tmp/a.txt' },
  });
  assert.equal(pushMissing.ok, false);
  assert.equal(pushMissing.error?.code, 'not_supported');

  // Now advertise both primitives but disable files capability
  _resetDeviceBridgeForTests();
  const wsCapOff = createFakeWs();
  registerAndAttach(wsCapOff, user1.id, conv1.id, {
    deviceId: 'dev-cap-off',
    capabilities: { files: false, info: true },
  });

  const namesCapOff = getDeviceToolsForConversation(user1.id, conv1.id).map((t) => t.name);
  assert.ok(!namesCapOff.includes('device_push_file'));
  assert.ok(!namesCapOff.includes('device_pull_file'));

  const pullCapOff = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_pull_file',
    args: { source: '/tmp/a.txt', destination: 'a.txt' },
  });
  assert.equal(pullCapOff.ok, false);
  assert.equal(pullCapOff.error?.code, 'capability_disabled');

  // Admin allowlist blocking only fs_transfer_download hides push while keeping pull
  _resetDeviceBridgeForTests();
  const wsFull = createFakeWs();
  registerAndAttach(wsFull, user1.id, conv1.id);
  updateSiteSettings({ deviceAllowedTools: ['fs_read', 'fs_transfer_upload'] });
  const namesPartialAdmin = getDeviceToolsForConversation(user1.id, conv1.id).map((t) => t.name);
  assert.ok(!namesPartialAdmin.includes('device_push_file'));
  assert.ok(namesPartialAdmin.includes('device_pull_file'));
});

test('transfer token enforces randomness, single-use, expiry, direction, and owner isolation', async () => {
  const srcPath = join(wsDir1, 'secret.txt');
  writeFileSync(srcPath, 'top-secret-data', 'utf8');

  const dl = createDownloadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    hostPath: srcPath,
    wireKind: 'file',
    contentLength: 15,
    files: 1,
    skipped: 0,
    maxBytes: 1024,
  });

  // Random >= 32 bytes base64url => >= 43 chars, URL-safe
  assert.ok(dl.token.length >= 43);
  assert.match(dl.token, /^[A-Za-z0-9_-]+$/);

  // Wrong direction rejected (PUT on download token)
  const wrongDir = await fetch(`${baseUrl}${dl.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'file' },
    body: 'nope',
  });
  assert.equal(wrongDir.status, 405);

  // Non-owner authenticated session cookie rejected with 403
  const nonOwner = await fetch(`${baseUrl}${dl.url}`, {
    method: 'GET',
    headers: { Cookie: user2SessionCookie },
  });
  assert.equal(nonOwner.status, 403);

  // First valid GET succeeds (no cookie required)
  const firstGet = await fetch(`${baseUrl}${dl.url}`, { method: 'GET' });
  assert.equal(firstGet.status, 200);
  assert.equal(firstGet.headers.get('content-type'), 'application/octet-stream');
  assert.equal(firstGet.headers.get('content-length'), '15');
  assert.equal(firstGet.headers.get('x-ensemble-transfer-kind'), 'file');
  assert.equal(await firstGet.text(), 'top-secret-data');

  // Single-use: second GET rejected with 404
  const secondGet = await fetch(`${baseUrl}${dl.url}`, { method: 'GET' });
  assert.equal(secondGet.status, 404);

  // Expired token rejected with 404
  const expired = createDownloadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    hostPath: srcPath,
    wireKind: 'file',
    contentLength: 15,
    files: 1,
    skipped: 0,
    maxBytes: 1024,
  });
  _expireTransferTokenForTests(expired.token);
  const expiredRes = await fetch(`${baseUrl}${expired.url}`, { method: 'GET' });
  assert.equal(expiredRes.status, 404);

  // Upload token: GET rejected with 405, owner cookie allowed
  const ul = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: join(wsDir1, 'owner-upload.txt'),
    isRoot: false,
    overwrite: false,
    maxBytes: 1024,
  });
  const getOnUpload = await fetch(`${baseUrl}${ul.url}`, { method: 'GET' });
  assert.equal(getOnUpload.status, 405);

  const nonOwnerPut = await fetch(`${baseUrl}${ul.url}`, {
    method: 'PUT',
    headers: {
      Cookie: user2SessionCookie,
      'X-Ensemble-Transfer-Kind': 'file',
    },
    body: 'blocked',
  });
  assert.equal(nonOwnerPut.status, 403);

  const ownerPut = await fetch(`${baseUrl}${ul.url}`, {
    method: 'PUT',
    headers: {
      Cookie: user1SessionCookie,
      'X-Ensemble-Transfer-Kind': 'file',
    },
    body: 'allowed',
  });
  assert.equal(ownerPut.status, 200);
  assert.deepEqual(await ownerPut.json(), { bytes: 7 });
  assert.equal(readFileSync(join(wsDir1, 'owner-upload.txt'), 'utf8'), 'allowed');
});

test('PUT returns 413 immediately on over-limit declared Content-Length and chunked stream', async () => {
  // Declared Content-Length over limit
  const dest1 = join(wsDir1, 'too-big-1.bin');
  const ul1 = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: dest1,
    isRoot: false,
    overwrite: false,
    maxBytes: 64,
  });
  const bigRes1 = await fetch(`${baseUrl}${ul1.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'file' },
    body: Buffer.alloc(128, 0x41),
  });
  assert.equal(bigRes1.status, 413);
  assert.equal(existsSync(dest1), false);

  // Chunked stream (no Content-Length) exceeding limit mid-stream
  const dest2 = join(wsDir1, 'too-big-2.bin');
  const ul2 = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: dest2,
    isRoot: false,
    overwrite: false,
    maxBytes: 100,
  });

  const status2 = await new Promise((resolveStatus, rejectStatus) => {
    const req = http.request(
      `${baseUrl}${ul2.url}`,
      {
        method: 'PUT',
        headers: {
          'X-Ensemble-Transfer-Kind': 'file',
          'Transfer-Encoding': 'chunked',
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolveStatus(res.statusCode));
      }
    );
    req.on('error', (err) => {
      // If server closed socket after flushing 413, ignore late ECONNRESET
      if (err.code === 'ECONNRESET') return;
      rejectStatus(err);
    });
    req.write(Buffer.alloc(60, 0x42));
    setTimeout(() => {
      if (!req.destroyed) {
        req.write(Buffer.alloc(60, 0x43));
        req.end();
      }
    }, 10);
  });
  assert.equal(status2, 413);
  assert.equal(existsSync(dest2), false);
  // No leftover temp files
  assert.deepEqual(readdirSync(wsDir1), []);

  // Tar unpacked size over limit (even though raw archive check happens too)
  const destTar = join(wsDir1, 'tar-big');
  const tarBuf = buildRawTar([{ name: 'big.txt', type: '0', data: 'x'.repeat(300) }]);
  const ul3 = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: destTar,
    isRoot: false,
    overwrite: false,
    maxBytes: 200,
  });
  const tarBigRes = await fetch(`${baseUrl}${ul3.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'tar' },
    body: tarBuf,
  });
  assert.equal(tarBigRes.status, 413);
  assert.equal(existsSync(destTar), false);
});

test('workspace and tar path traversal are strictly rejected and abort whole transfer', async () => {
  // Workspace path rejections
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, '/etc/passwd'), /outside/i);
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, '../escape.txt'), /escape/i);
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, 'a/../../escape.txt'), /escape/i);
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, 'bad\0name'), /null/i);

  const outsideDir = mkdtempSync(join(tmpdir(), 'ensemble-outside-'));
  const outsideFile = join(outsideDir, 'secret.txt');
  writeFileSync(outsideFile, 'host-secret', 'utf8');
  symlinkSync(outsideFile, join(wsDir1, 'escape-link'));
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, 'escape-link'), /escape/i);

  symlinkSync(join(outsideDir, 'nonexistent.txt'), join(wsDir1, 'dangling-escape'));
  assert.throws(() => resolveWorkspaceTransferPath(user1.id, conv1.id, 'dangling-escape'), /escape/i);

  // Tar traversal cases abort whole transfer (good.txt must NOT be committed)
  for (const evilName of ['/etc/evil.txt', '../evil.txt', 'sub/../../evil.txt', 'C:/evil.txt']) {
    const dest = join(wsDir1, 'extract-dest');
    const evilTar = buildRawTar([
      { name: 'good.txt', type: '0', data: 'ok' },
      { name: evilName, type: '0', data: 'bad' },
    ]);
    await assert.rejects(
      () =>
        extractTarStreamToWorkspace({
          stream: Readable.from([evilTar]),
          workspaceRoot: wsDir1,
          destinationHostPath: dest,
          isRoot: false,
          overwrite: false,
          maxBytes: 1024 * 1024,
          signal: new AbortController().signal,
        }),
      (err) => err.code === 'outside_scope'
    );
    assert.equal(existsSync(dest), false);
  }

  rmSync(outsideDir, { recursive: true, force: true });
});

test('end-to-end device_push_file and device_pull_file (file, dir, symlinks skipped, overwrite semantics, PAX long UTF-8)', async () => {
  // Prepare workspace file and directory with symlink
  writeFileSync(join(wsDir1, 'hello.txt'), 'hello from workspace', 'utf8');
  const srcDir = join(wsDir1, 'bundle');
  mkdirSync(join(srcDir, 'nested'), { recursive: true });
  writeFileSync(join(srcDir, 'nested', 'readme.md'), '# Bundle', 'utf8');
  const longName = `${'a'.repeat(70)}/${'b'.repeat(60)}-café.txt`;
  mkdirSync(join(srcDir, 'a'.repeat(70)), { recursive: true });
  writeFileSync(join(srcDir, longName), 'pax-utf8-content', 'utf8');
  symlinkSync(join(wsDir1, 'hello.txt'), join(srcDir, 'ignored-link'));

  const ws = createFakeWs();
  const deviceId = registerAndAttach(ws, user1.id, conv1.id);

  // 1. Push single file
  const pushFilePromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_push_file',
    args: { source: 'hello.txt', destination: '/home/u/hello.txt' },
  });
  const pushFileReq = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.equal(pushFileReq.tool, 'fs_transfer_download');
  assert.equal(pushFileReq.args.kind, 'file');
  assert.equal(pushFileReq.args.overwrite, false);
  assert.equal(pushFileReq.args.maxBytes, 20 * 1024 * 1024);
  assert.ok(pushFileReq.args.url.startsWith('/api/device-transfers/'));

  const dlFileRes = await fetch(`${baseUrl}${pushFileReq.args.url}`);
  assert.equal(dlFileRes.status, 200);
  assert.equal(dlFileRes.headers.get('x-ensemble-transfer-kind'), 'file');
  const dlFileBytes = await dlFileRes.text();
  assert.equal(dlFileBytes, 'hello from workspace');

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_result',
    requestId: pushFileReq.requestId,
    ok: true,
    content: [{ type: 'text', text: JSON.stringify({ path: '/home/u/hello.txt', bytes: 20, files: 1 }) }],
  });
  const pushFileResult = await pushFilePromise;
  assert.equal(pushFileResult.ok, true);
  assert.deepEqual(JSON.parse(pushFileResult.content[0].text), {
    kind: 'file',
    bytes: 20,
    files: 1,
    destination: '/home/u/hello.txt',
  });

  // 2. Push directory (tar, skips symlink, encodes PAX long UTF-8 path)
  ws.sent.length = 0;
  const pushDirPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_push_file',
    args: { source: 'bundle', destination: '/home/u/bundle', overwrite: true },
  });
  const pushDirReq = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.equal(pushDirReq.args.kind, 'tar');
  assert.equal(pushDirReq.args.overwrite, true);

  const dlTarRes = await fetch(`${baseUrl}${pushDirReq.args.url}`);
  assert.equal(dlTarRes.status, 200);
  assert.equal(dlTarRes.headers.get('x-ensemble-transfer-kind'), 'tar');
  const tarPayload = Buffer.from(await dlTarRes.arrayBuffer());
  assert.equal(tarPayload.length, Number(dlTarRes.headers.get('content-length')));

  // Verify round-trip extraction via our own extractor (tests PAX + UTF-8 + skipped symlink!)
  const extractedDir = join(wsDir1, 'extracted-check');
  const extracted = await extractTarStreamToWorkspace({
    stream: Readable.from([tarPayload]),
    workspaceRoot: wsDir1,
    destinationHostPath: extractedDir,
    isRoot: false,
    overwrite: false,
    maxBytes: 1024 * 1024,
    signal: new AbortController().signal,
  });
  assert.equal(extracted.files, 2);
  assert.equal(readFileSync(join(extractedDir, 'nested', 'readme.md'), 'utf8'), '# Bundle');
  assert.equal(readFileSync(join(extractedDir, longName), 'utf8'), 'pax-utf8-content');
  assert.equal(existsSync(join(extractedDir, 'ignored-link')), false);

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_result',
    requestId: pushDirReq.requestId,
    ok: true,
    content: [{ type: 'text', text: JSON.stringify({ path: '/home/u/bundle', bytes: tarPayload.length, files: 2 }) }],
  });
  const pushDirResult = await pushDirPromise;
  assert.equal(pushDirResult.ok, true);
  assert.deepEqual(JSON.parse(pushDirResult.content[0].text), {
    kind: 'directory',
    bytes: tarPayload.length,
    files: 2,
    skipped: 1,
    destination: '/home/u/bundle',
  });

  // 3. Pull with overwrite=false onto existing destination returns already_exists before calling device
  ws.sent.length = 0;
  const pullExists = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_pull_file',
    args: { source: '/home/u/hello.txt', destination: 'hello.txt' },
  });
  assert.equal(pullExists.ok, false);
  assert.equal(pullExists.error?.code, 'already_exists');
  assert.equal(ws.sent.length, 0);

  // 4. Pull with overwrite=true replaces existing file
  const pullOverwritePromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_pull_file',
    args: { source: '/home/u/hello.txt', destination: 'hello.txt', overwrite: true },
  });
  const pullOverwriteReq = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.equal(pullOverwriteReq.tool, 'fs_transfer_upload');
  assert.equal(pullOverwriteReq.args.maxBytes, 20 * 1024 * 1024);

  const putFileRes = await fetch(`${baseUrl}${pullOverwriteReq.args.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'file' },
    body: 'updated from device',
  });
  assert.equal(putFileRes.status, 200);
  assert.deepEqual(await putFileRes.json(), { bytes: 19 });

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_result',
    requestId: pullOverwriteReq.requestId,
    ok: true,
    content: [{ type: 'text', text: JSON.stringify({ kind: 'file', bytes: 19, files: 1 }) }],
  });
  const pullOverwriteResult = await pullOverwritePromise;
  assert.equal(pullOverwriteResult.ok, true);
  assert.deepEqual(JSON.parse(pullOverwriteResult.content[0].text), {
    kind: 'file',
    bytes: 19,
    files: 1,
    destination: 'hello.txt',
  });
  assert.equal(readFileSync(join(wsDir1, 'hello.txt'), 'utf8'), 'updated from device');

  // 5. Pull directory (tar) containing a symlink entry (skipped & counted)
  ws.sent.length = 0;
  const pullDirPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_pull_file',
    args: { source: '/home/u/dir', destination: 'pulled-dir' },
  });
  const pullDirReq = ws.sent.find((m) => m.type === 'device_tool_call');
  const incomingTar = buildRawTar([
    { name: 'sub/', type: '5' },
    { name: 'sub/data.txt', type: '0', data: 'from-device-dir' },
    { name: 'evil-sym', type: '2', data: '' }, // symlink must be skipped
  ]);
  const putDirRes = await fetch(`${baseUrl}${pullDirReq.args.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'tar' },
    body: incomingTar,
  });
  assert.equal(putDirRes.status, 200);
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_result',
    requestId: pullDirReq.requestId,
    ok: true,
    content: [{ type: 'text', text: JSON.stringify({ kind: 'directory', bytes: incomingTar.length, files: 1 }) }],
  });
  const pullDirResult = await pullDirPromise;
  assert.equal(pullDirResult.ok, true);
  assert.deepEqual(JSON.parse(pullDirResult.content[0].text), {
    kind: 'directory',
    bytes: 'from-device-dir'.length,
    files: 1,
    skipped: 1,
    destination: 'pulled-dir',
  });
  assert.equal(readFileSync(join(wsDir1, 'pulled-dir', 'sub', 'data.txt'), 'utf8'), 'from-device-dir');
  assert.equal(existsSync(join(wsDir1, 'pulled-dir', 'evil-sym')), false);
  assert.equal(lstatSync(join(wsDir1, 'pulled-dir', 'sub')).isDirectory(), true);

  // 6. Disconnect cancels active transfer token
  ws.sent.length = 0;
  const disconnectPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_pull_file',
    args: { source: '/home/u/later.txt', destination: 'later.txt' },
  });
  const disconnectReq = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.equal(disconnectReq.deviceId, deviceId);
  handleDeviceSocketClosed(ws);
  const disconnectedRes = await disconnectPromise;
  assert.equal(disconnectedRes.ok, false);
  assert.equal(disconnectedRes.error?.code, 'device_offline');

  const staleRes = await fetch(`${baseUrl}${disconnectReq.args.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'file' },
    body: 'too late',
  });
  assert.equal(staleRes.status, 404);
});

function buildPaxHeaderRecord(key, value) {
  const rest = Buffer.from(` ${key}=${value}\n`, 'utf8');
  let len = rest.length + String(rest.length).length;
  for (;;) {
    const prefix = Buffer.from(String(len), 'ascii');
    if (prefix.length + rest.length === len) {
      return Buffer.concat([prefix, rest]);
    }
    len = prefix.length + rest.length;
  }
}

test('regression #62: mergeDirectoryAtomic preflights all entries before mutating destination', async () => {
  const outsideDir = mkdtempSync(join(tmpdir(), 'ensemble-merge-outside-'));
  const dstDir = join(wsDir1, 'merge-dst');
  mkdirSync(dstDir, { recursive: true });
  writeFileSync(join(dstDir, 'existing.txt'), 'keep-me', 'utf8');
  symlinkSync(outsideDir, join(dstDir, 'z_escape'));

  // Symlink subdirectory inside destination: a_ok.txt must NOT be committed!
  const tarSymDir = buildRawTar([
    { name: 'a_ok.txt', type: '0', data: 'should-not-exist' },
    { name: 'z_escape/pwn.txt', type: '0', data: 'escaped' },
  ]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([tarSymDir]),
        workspaceRoot: wsDir1,
        destinationHostPath: dstDir,
        isRoot: false,
        overwrite: true,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'outside_scope'
  );
  assert.equal(existsSync(join(dstDir, 'a_ok.txt')), false);
  assert.equal(existsSync(join(outsideDir, 'pwn.txt')), false);
  assert.equal(readFileSync(join(dstDir, 'existing.txt'), 'utf8'), 'keep-me');

  // Symlink file target inside destination: a_ok.txt must NOT be committed!
  rmSync(join(dstDir, 'z_escape'));
  symlinkSync(join(outsideDir, 'target.txt'), join(dstDir, 'z_file_sym'));
  const tarSymFile = buildRawTar([
    { name: 'a_ok.txt', type: '0', data: 'should-not-exist' },
    { name: 'z_file_sym', type: '0', data: 'overwrite-link' },
  ]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([tarSymFile]),
        workspaceRoot: wsDir1,
        destinationHostPath: dstDir,
        isRoot: false,
        overwrite: true,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'outside_scope'
  );
  assert.equal(existsSync(join(dstDir, 'a_ok.txt')), false);

  // Dir-vs-file conflict inside destination: a_ok.txt must NOT be committed and existing dir stays intact!
  mkdirSync(join(dstDir, 'z_subdir'), { recursive: true });
  writeFileSync(join(dstDir, 'z_subdir', 'keep.txt'), 'safe', 'utf8');
  const tarDirVsFile = buildRawTar([
    { name: 'a_ok.txt', type: '0', data: 'should-not-exist' },
    { name: 'z_subdir', type: '0', data: 'not-a-dir' },
  ]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([tarDirVsFile]),
        workspaceRoot: wsDir1,
        destinationHostPath: dstDir,
        isRoot: false,
        overwrite: true,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'invalid_args'
  );
  assert.equal(existsSync(join(dstDir, 'a_ok.txt')), false);
  assert.equal(readFileSync(join(dstDir, 'z_subdir', 'keep.txt'), 'utf8'), 'safe');

  // File-vs-dir conflict inside destination: a_ok.txt must NOT be committed and existing file stays intact!
  const tarFileVsDir = buildRawTar([
    { name: 'a_ok.txt', type: '0', data: 'should-not-exist' },
    { name: 'existing.txt/', type: '5' },
  ]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([tarFileVsDir]),
        workspaceRoot: wsDir1,
        destinationHostPath: dstDir,
        isRoot: false,
        overwrite: true,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'invalid_args'
  );
  assert.equal(existsSync(join(dstDir, 'a_ok.txt')), false);
  assert.equal(readFileSync(join(dstDir, 'existing.txt'), 'utf8'), 'keep-me');

  rmSync(outsideDir, { recursive: true, force: true });
});

test('regression #63: resolveWorkspaceTransferPath follows multi-hop dangling symlinks and rejects escapes and loops', () => {
  const outsidePath = join(tmpdir(), 'ensemble-nonexistent-outside-dir');
  symlinkSync(outsidePath, join(wsDir1, 'hop2'));
  symlinkSync('hop2', join(wsDir1, 'hop1'));

  assert.throws(
    () => resolveWorkspaceTransferPath(user1.id, conv1.id, 'hop1'),
    (err) => err.code === 'outside_scope'
  );
  assert.throws(
    () => resolveWorkspaceTransferPath(user1.id, conv1.id, 'hop1/evil.txt'),
    (err) => err.code === 'outside_scope'
  );

  // Symlink loop must be rejected with outside_scope
  symlinkSync('loop_b', join(wsDir1, 'loop_a'));
  symlinkSync('loop_a', join(wsDir1, 'loop_b'));
  assert.throws(
    () => resolveWorkspaceTransferPath(user1.id, conv1.id, 'loop_a'),
    (err) => err.code === 'outside_scope'
  );

  // Mutual symlink loop traversed through a child path must map ELOOP -> outside_scope (#67)
  symlinkSync('mloop_b/c', join(wsDir1, 'mloop_a'));
  symlinkSync('mloop_a', join(wsDir1, 'mloop_b'));
  assert.throws(
    () => resolveWorkspaceTransferPath(user1.id, conv1.id, 'mloop_a'),
    (err) => err.code === 'outside_scope'
  );
});

test('regression #64: failed uploads clean created parent dirs, reject malformed PAX size, reject ./C:/, handle legacy dir/', async () => {
  // 1. Single-file 413 must remove parent directories created by this upload while keeping pre-existing ones
  mkdirSync(join(wsDir1, 'preexisting'), { recursive: true });
  const ulFile = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: join(wsDir1, 'preexisting', 'ghost-a', 'ghost-b', 'too-big.bin'),
    isRoot: false,
    overwrite: false,
    maxBytes: 32,
  });
  const resFile413 = await fetch(`${baseUrl}${ulFile.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'file' },
    body: Buffer.alloc(64, 0x58),
  });
  assert.equal(resFile413.status, 413);
  assert.equal(existsSync(join(wsDir1, 'preexisting')), true);
  assert.equal(existsSync(join(wsDir1, 'preexisting', 'ghost-a')), false);

  // Tar 413 must also remove created parent dirs
  const ulTar = createUploadTransferToken({
    userId: user1.id,
    deviceId: 'dev-1',
    conversationId: conv1.id,
    workspaceRoot: wsDir1,
    destinationHostPath: join(wsDir1, 'tar-ghost-a', 'tar-ghost-b', 'dest'),
    isRoot: false,
    overwrite: false,
    maxBytes: 200,
  });
  const resTar413 = await fetch(`${baseUrl}${ulTar.url}`, {
    method: 'PUT',
    headers: { 'X-Ensemble-Transfer-Kind': 'tar' },
    body: buildRawTar([{ name: 'big.txt', type: '0', data: 'z'.repeat(300) }]),
  });
  assert.equal(resTar413.status, 413);
  assert.equal(existsSync(join(wsDir1, 'tar-ghost-a')), false);

  // 2. Non-numeric PAX size ("5abc") must be rejected
  const paxBody = buildPaxHeaderRecord('size', '5abc');
  const paxPad = (512 - (paxBody.length % 512)) % 512;
  const badPaxTar = Buffer.concat([
    createTarHeader('PaxHeader', 'x', paxBody.length),
    paxBody,
    Buffer.alloc(paxPad),
    createTarHeader('f.txt', '0', 5),
    Buffer.from('hello'),
    Buffer.alloc(507),
    Buffer.alloc(1024),
  ]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([badPaxTar]),
        workspaceRoot: wsDir1,
        destinationHostPath: join(wsDir1, 'bad-pax-dst'),
        isRoot: false,
        overwrite: false,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'invalid_args'
  );
  assert.equal(existsSync(join(wsDir1, 'bad-pax-dst')), false);

  // 3. Drive-prefix check runs after stripping leading './'
  assert.throws(() => validateTarEntryPath('./C:/foo'), (err) => err.code === 'outside_scope');
  assert.throws(() => validateTarEntryPath('.//D:/bar'), (err) => err.code === 'outside_scope');
  assert.throws(() => validateTarEntryPath('C:/baz'), (err) => err.code === 'outside_scope');

  // 4. Legacy type '0' entry ending in '/' extracted as a directory (zero size)
  const legacyDirTar = buildRawTar([
    { name: 'legacy-dir/', type: '0', data: '' },
    { name: 'legacy-dir/item.txt', type: '0', data: 'inside' },
  ]);
  const legacyDest = join(wsDir1, 'legacy-dest');
  const legacyRes = await extractTarStreamToWorkspace({
    stream: Readable.from([legacyDirTar]),
    workspaceRoot: wsDir1,
    destinationHostPath: legacyDest,
    isRoot: false,
    overwrite: false,
    maxBytes: 1024 * 1024,
    signal: new AbortController().signal,
  });
  assert.equal(legacyRes.files, 1);
  assert.equal(legacyRes.unpackedBytes, 6);
  assert.equal(lstatSync(join(legacyDest, 'legacy-dir')).isDirectory(), true);
  assert.equal(readFileSync(join(legacyDest, 'legacy-dir', 'item.txt'), 'utf8'), 'inside');

  // Legacy type '0' entry ending in '/' with non-zero size rejected
  const badLegacyTar = buildRawTar([{ name: 'bad-dir/', type: '0', data: 'nope' }]);
  await assert.rejects(
    () =>
      extractTarStreamToWorkspace({
        stream: Readable.from([badLegacyTar]),
        workspaceRoot: wsDir1,
        destinationHostPath: join(wsDir1, 'bad-legacy-dest'),
        isRoot: false,
        overwrite: false,
        maxBytes: 1024 * 1024,
        signal: new AbortController().signal,
      }),
    (err) => err.code === 'invalid_args'
  );
});

test('regression #66: deferred dir chmod handles legacy 0644 dirs and read-only 0555 POSIX dirs', async () => {
  // Legacy type '0' directory entry with mode 0o644 (lacks +x) promoted to 0o755
  const legacy0644Tar = buildRawTar([
    { name: 'legacy-0644/', type: '0', data: '', mode: 0o644 },
    { name: 'legacy-0644/item.txt', type: '0', data: 'ok-legacy', mode: 0o644 },
  ]);
  const legacyDest = join(wsDir1, 'reg66-legacy');
  const legacyRes = await extractTarStreamToWorkspace({
    stream: Readable.from([legacy0644Tar]),
    workspaceRoot: wsDir1,
    destinationHostPath: legacyDest,
    isRoot: false,
    overwrite: false,
    maxBytes: 1024 * 1024,
    signal: new AbortController().signal,
  });
  assert.equal(legacyRes.files, 1);
  assert.equal(readFileSync(join(legacyDest, 'legacy-0644', 'item.txt'), 'utf8'), 'ok-legacy');
  assert.equal(lstatSync(join(legacyDest, 'legacy-0644')).mode & 0o777, 0o755);

  // POSIX type '5' read-only directory (0o555) with child file succeeds and applies 0o555 deepest-first
  const roTar = buildRawTar([
    { name: 'ro-outer/', type: '5', data: '', mode: 0o555 },
    { name: 'ro-outer/ro-inner/', type: '5', data: '', mode: 0o555 },
    { name: 'ro-outer/ro-inner/file.txt', type: '0', data: 'ok-ro', mode: 0o444 },
  ]);
  const roDest = join(wsDir1, 'reg66-ro');
  try {
    const roRes = await extractTarStreamToWorkspace({
      stream: Readable.from([roTar]),
      workspaceRoot: wsDir1,
      destinationHostPath: roDest,
      isRoot: false,
      overwrite: false,
      maxBytes: 1024 * 1024,
      signal: new AbortController().signal,
    });
    assert.equal(roRes.files, 1);
    assert.equal(readFileSync(join(roDest, 'ro-outer', 'ro-inner', 'file.txt'), 'utf8'), 'ok-ro');
    assert.equal(lstatSync(join(roDest, 'ro-outer', 'ro-inner')).mode & 0o777, 0o555);
    assert.equal(lstatSync(join(roDest, 'ro-outer')).mode & 0o777, 0o555);
  } finally {
    // Restore writable bits so test cleanup succeeds even when running as non-root
    try {
      chmodSync(join(roDest, 'ro-outer'), 0o755);
      chmodSync(join(roDest, 'ro-outer', 'ro-inner'), 0o755);
    } catch {
      // ignore
    }
  }
});

test('regression #72: 20 sequential chunked PUT file 413 uploads with 2ms delay never throw ERR_STREAM_DESTROYED or leak temp files', async () => {
  const uncaughtErrors = [];
  const onUncaught = (err) => {
    uncaughtErrors.push(err);
  };
  process.on('uncaughtException', onUncaught);

  try {
    for (let i = 0; i < 20; i++) {
      const nestedDir = join(wsDir1, `nested-${i}`);
      const destFile = join(nestedDir, `over-${i}.bin`);
      const ul = createUploadTransferToken({
        userId: user1.id,
        deviceId: 'dev-1',
        conversationId: conv1.id,
        workspaceRoot: wsDir1,
        destinationHostPath: destFile,
        isRoot: false,
        overwrite: false,
        maxBytes: 1024,
      });

      const status = await new Promise((resolveStatus, rejectStatus) => {
        const req = http.request(
          `${baseUrl}${ul.url}`,
          {
            method: 'PUT',
            headers: {
              'X-Ensemble-Transfer-Kind': 'file',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolveStatus(res.statusCode));
          }
        );
        req.on('error', (err) => {
          if (err.code === 'ECONNRESET' || err.code === 'EPIPE') return;
          rejectStatus(err);
        });
        req.write(Buffer.alloc(512, 0x41));
        setTimeout(() => {
          if (!req.destroyed) {
            req.write(Buffer.alloc(1024, 0x42));
            req.end();
          }
        }, 2);
      });

      assert.equal(status, 413, `iteration ${i} should return 413`);
      assert.equal(existsSync(destFile), false, `iteration ${i} should not leave destination file`);
      assert.equal(existsSync(nestedDir), false, `iteration ${i} should clean up created parent dir`);
    }

    // Wait briefly so any late libuv fs.write callbacks settle before asserting zero uncaught errors
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(uncaughtErrors, []);
    assert.deepEqual(readdirSync(wsDir1), []);
  } finally {
    process.off('uncaughtException', onUncaught);
  }
});

test('regression #73: applyDeferredDirModesSafe refuses intermediate and leaf symlink escapes', () => {
  const outsideRoot = mkdtempSync(join(tmpdir(), 'ensemble-chmod-outside-'));
  const outsideTarget = join(outsideRoot, 'target');
  mkdirSync(outsideTarget, { mode: 0o755 });
  const dstDir = join(wsDir1, 'chmod-dst');
  mkdirSync(dstDir, { recursive: true });
  symlinkSync(outsideRoot, join(dstDir, 'mid-link'));
  symlinkSync(outsideTarget, join(dstDir, 'leaf-link'));

  try {
    applyDeferredDirModesSafe(wsDir1, dstDir, [
      { relPath: 'mid-link/target', mode: 0o555 },
      { relPath: 'leaf-link', mode: 0o555 },
      { relPath: '../escape', mode: 0o555 },
    ]);
    assert.equal(lstatSync(outsideTarget).mode & 0o777, 0o755);
  } finally {
    try {
      chmodSync(outsideTarget, 0o755);
    } catch {
      // ignore
    }
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});
