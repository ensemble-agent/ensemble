import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-plan-features-'));
process.env.ENSEMBLE_DATA_DIR = dataDir;
const db = await import('../dist/server/db.js');
const { uploadConversationAttachment } = await import('../dist/server/workspace-files.js');
const { prepareAttachmentContextForPrompt } = await import('../dist/server/attachments.js');

test('images are sent with the type of their contents, not their file name', () => {
  const attachment = uploadConversationAttachment({
    userId: 'u1',
    conversationId: 'c1',
    filename: 'photo.png',
    mimeType: 'image/png',
    data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]),
    maxBytes: 1024,
  });
  const prepared = prepareAttachmentContextForPrompt({
    userId: 'u1',
    conversationId: 'c1',
    attachments: [attachment],
  });
  assert.equal(prepared.binaries[0].mimeType, 'image/jpeg');
});

test('scans leave edited models alone unless overwrite or protection off', () => {
  db.upsertProvider({ id: 'p1', name: 'Provider', kind: 'acp' });
  const input = { providerId: 'p1', rawModelId: 'claude-test', thinkingLevels: ['low'] };
  const stock = db.upsertScannedModel(input);
  assert.equal(Boolean(stock.customized), false);

  const visibility = db.markModelIfEdited(stock, db.upsertModelEntry({ ...stock, accessScope: 'admin_only' }));
  assert.equal(Boolean(visibility.customized), false, 'visibility alone is not an edit');

  const edited = db.markModelIfEdited(
    visibility,
    db.upsertModelEntry({ ...visibility, iconKey: 'spark', thinkingLevels: ['high'] })
  );
  assert.equal(edited.customized, true);
  assert.deepEqual(db.upsertScannedModel(input).thinkingLevels, ['high']);
  assert.equal(db.upsertScannedModel(input).iconKey, 'spark');
  assert.deepEqual(db.upsertScannedModel(input, { overwriteEdited: true }).thinkingLevels, ['low']);

  db.upsertModelEntry({ ...edited, thinkingLevels: ['high'] });
  db.updateSiteSettings({ protectEditedModels: false });
  assert.deepEqual(db.upsertScannedModel(input).thinkingLevels, ['low']);
  db.updateSiteSettings({ protectEditedModels: true });

  const reset = db.resetModelToStock(edited.id);
  assert.equal(reset.customized, false);
  assert.equal(reset.thinkingLevels, null);
  assert.equal(reset.accessScope, 'admin_only');
});

test('existing databases get edited models guessed once', async () => {
  const legacyDir = mkdtempSync(join(tmpdir(), 'ensemble-legacy-'));
  const run = (code) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
        env: { ...process.env, ENSEMBLE_DATA_DIR: legacyDir },
        stdio: 'inherit',
      });
      child.on('exit', (status) => (status === 0 ? done() : fail(new Error(`exit ${status}`))));
    });
  const url = JSON.stringify(new URL('../dist/server/db.js', import.meta.url).href);
  await run(`const db = await import(${url});
    db.upsertProvider({ id: 'p1', name: 'P', kind: 'acp' });
    db.upsertScannedModel({ providerId: 'p1', rawModelId: 'untouched-model' });
    db.upsertScannedModel({ providerId: 'p1', rawModelId: 'renamed-model' });`);
  const raw = new DatabaseSync(join(legacyDir, 'ensemble.db'));
  raw.exec("UPDATE models SET display_name = 'My Name' WHERE raw_model_id = 'renamed-model'");
  raw.exec('ALTER TABLE models DROP COLUMN customized');
  raw.close();
  await run(`await import(${url});`);
  const after = new DatabaseSync(join(legacyDir, 'ensemble.db'));
  const flags = Object.fromEntries(
    after
      .prepare("SELECT raw_model_id, customized FROM models WHERE provider_id = 'p1'")
      .all()
      .map((r) => [r.raw_model_id, r.customized])
  );
  after.close();
  assert.deepEqual(flags, { 'untouched-model': 0, 'renamed-model': 1 });
  rmSync(legacyDir, { recursive: true, force: true });
});

function freePort() {
  return new Promise((done) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => done(port));
    });
  });
}

test('client logs reach the central log redacted; logs and registry support are admin only', async () => {
  const serverDir = mkdtempSync(join(tmpdir(), 'ensemble-logs-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const child = spawn(process.execPath, [resolve('dist/server/index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      ENSEMBLE_DATA_DIR: serverDir,
      ENSEMBLE_DISABLE_DOCKER: '1',
      ENSEMBLE_SESSION_SECRET: 'test-logs-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  try {
    for (let i = 0; i < 150; i += 1) {
      if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const call = (path, cookie, method = 'GET', body) =>
      fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    const register = async (username) => {
      const res = await call('/api/auth/register', null, 'POST', {
        username,
        email: `${username}@example.com`,
        password: 'password123',
      });
      return res.headers.getSetCookie()[0].split(';')[0];
    };
    const admin = await register('admin_user');
    const user = await register('regular_user');

    const report = {
      source: 'web',
      entries: [{ level: 'error', message: 'boom Bearer abc.def.ghi', context: 'token=supersecret' }],
    };
    assert.equal((await call('/api/client-logs', null, 'POST', report)).status, 401);
    assert.equal((await call('/api/client-logs', user, 'POST', report)).status, 204);

    assert.equal((await call('/api/admin/logs', user)).status, 403);
    const logs = await (await call('/api/admin/logs?q=boom', admin)).json();
    assert.equal(logs.entries.length, 1);
    assert.equal(logs.entries[0].scope, 'client');

    const files = readdirSync(join(serverDir, 'logs'));
    const stored = files.map((f) => readFileSync(join(serverDir, 'logs', f), 'utf8')).join('');
    for (const text of [stored, output]) {
      assert.match(text, /boom/);
      assert.doesNotMatch(text, /supersecret|abc\.def\.ghi/);
    }

    // Regenerating the first message must replace it for connected clients, not append to it.
    const { default: WebSocket } = await import('ws');
    const { conversation } = await (await call('/api/conversations', admin, 'POST', {})).json();
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: admin } });
    let messages = [];
    let finished;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'messages_replaced') messages = msg.messages;
      if (msg.type === 'message_created') messages.push(msg.message);
      if (msg.type === 'turn_complete') finished?.();
    });
    await new Promise((done) => ws.once('open', done));
    ws.send(JSON.stringify({ type: 'subscribe', conversationId: conversation.id }));
    const turn = () => new Promise((done) => (finished = done));
    let completed = turn();
    ws.send(
      JSON.stringify({
        type: 'send_prompt',
        conversationId: conversation.id,
        content: 'hello',
        modelEntryId: conversation.modelEntryId,
      })
    );
    await completed;
    messages = messages.filter((m, i, all) => all.findIndex((o) => o.id === m.id) === i);
    assert.equal(messages.length, 2);
    completed = turn();
    const edit = await call(
      `/api/conversations/${conversation.id}/messages/${messages[0].id}/edit`,
      admin,
      'POST',
      { content: 'hello' }
    );
    assert.equal(edit.status, 200);
    await completed;
    ws.close();
    assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant']);

    const support = { tested: true };
    assert.equal((await call('/api/admin/registry/goose/support', user, 'PUT', support)).status, 403);
    assert.equal((await call('/api/admin/registry/goose/support', admin, 'PUT', support)).status, 200);
  } finally {
    child.kill('SIGKILL');
    rmSync(serverDir, { recursive: true, force: true });
  }
});

test.after(() => rmSync(dataDir, { recursive: true, force: true }));
