import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-proxy-errors-test-'));
process.env.ENSEMBLE_DATA_DIR = dataDir;
process.env.ENSEMBLE_SESSION_SECRET = 'test-proxy-errors-secret-123456';

const { createConversation, createUser } = await import('../dist/server/db.js');
const { createMcpSessionToken } = await import('../dist/server/auth.js');
const { handleEnsembleMcpHttp } = await import('../dist/server/ensemble-mcp.js');

test.after(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

test('port-dial reports clearly when neither 127.0.0.1 nor ::1 is listening', () => {
  // Port 1 is almost certainly unused; dialSequential should try both loopback families and summarize cleanly.
  const res = spawnSync(process.execPath, [resolve('dist/server/port-dial.js'), '59997'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Nothing is listening on port 59997/);
  assert.match(res.stderr, /127\.0\.0\.1/);
  assert.match(res.stderr, /::1/);
});

test('expose_port tool description instructs setsid -f and warns against nohup/IsDaemon', async () => {
  const user = createUser({
    username: 'pf_guide_user',
    email: 'pf_guide_user@example.com',
    passwordHash: 'hash',
    role: 'user',
  });
  const conv = createConversation({
    id: 'conv_pf_guide',
    userId: user.id,
    title: 'Port Forward Test',
    modelEntryId: 'model_test',
    permissionPolicy: 'ask',
  });
  const token = createMcpSessionToken(conv.id, user.id);

  let payload = null;
  await handleEnsembleMcpHttp(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    },
    {
      status() {
        return this;
      },
      json(data) {
        payload = data;
      },
      end() {},
    },
    () => {}
  );

  const exposePort = payload.result.tools.find((t) => t.name === 'expose_port');
  assert.ok(exposePort, 'expected expose_port tool');
  assert.match(exposePort.description, /setsid -f/);
  assert.match(exposePort.description, /do NOT use `nohup/i);
  assert.match(exposePort.description, /IsDaemon/);
  assert.match(exposePort.description, /separate command/i);
});
