import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function cookieFromResponse(res) {
  const raw =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()[0]
      : res.headers.get('set-cookie');
  assert.ok(raw, 'expected Set-Cookie header');
  return raw.split(';')[0];
}

async function waitForServer(baseUrl, child, getLogs) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early (${child.exitCode}): ${getLogs()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/models`);
      if (res.status === 401 || res.status === 200) return;
    } catch {
      // retry until listening
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start in time: ${getLogs()}`);
}

test('admin settings endpoint enforces admin auth and persists Antigravity AppArmor relaxation toggle', async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-admin-settings-test-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = '';
  const child = spawn(process.execPath, [resolve('dist/server/index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      ENSEMBLE_DATA_DIR: tempDataDir,
      ENSEMBLE_DISABLE_DOCKER: '1',
      ENSEMBLE_SESSION_SECRET: 'test-admin-settings-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForServer(baseUrl, child, () => logs);

    const register = async (username) => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          email: `${username}@example.com`,
          password: 'password123',
        }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      return { cookie: cookieFromResponse(res), user: body.user };
    };

    const admin = await register('admin_user');
    const regular = await register('regular_user');
    assert.equal(admin.user.role, 'admin');
    assert.equal(regular.user.role, 'user');

    // Unauthenticated request is rejected
    const unauth = await fetch(`${baseUrl}/api/admin/settings`);
    assert.equal(unauth.status, 401);

    // Non-admin cannot read or mutate admin settings
    const nonAdminGet = await fetch(`${baseUrl}/api/admin/settings`, {
      headers: { Cookie: regular.cookie },
    });
    assert.equal(nonAdminGet.status, 403);

    const nonAdminPatch = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: regular.cookie },
      body: JSON.stringify({ allowAntigravityAppArmorUnconfined: false }),
    });
    assert.equal(nonAdminPatch.status, 403);

    // Admin can read default (true) and toggle off/on with persistence
    const adminGetDefault = await fetch(`${baseUrl}/api/admin/settings`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(adminGetDefault.status, 200);
    const defaultBody = await adminGetDefault.json();
    assert.equal(defaultBody.settings.allowAntigravityAppArmorUnconfined, true);

    const patchOff = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ allowAntigravityAppArmorUnconfined: false }),
    });
    assert.equal(patchOff.status, 200);
    assert.equal((await patchOff.json()).settings.allowAntigravityAppArmorUnconfined, false);

    const adminGetOff = await fetch(`${baseUrl}/api/admin/settings`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal((await adminGetOff.json()).settings.allowAntigravityAppArmorUnconfined, false);

    // Non-boolean payloads must be rejected with 400 and never flip the setting back on
    for (const method of ['PATCH', 'PUT']) {
      for (const invalidValue of ['false', 0, 1, null, {}, []]) {
        const invalidRes = await fetch(`${baseUrl}/api/admin/settings`, {
          method,
          headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
          body: JSON.stringify({ allowAntigravityAppArmorUnconfined: invalidValue }),
        });
        assert.equal(
          invalidRes.status,
          400,
          `${method} with ${JSON.stringify(invalidValue)} must return 400`
        );
        const invalidBody = await invalidRes.json();
        assert.match(invalidBody.error, /allowAntigravityAppArmorUnconfined.*boolean/);
      }
    }
    const adminGetStillOff = await fetch(`${baseUrl}/api/admin/settings`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(
      (await adminGetStillOff.json()).settings.allowAntigravityAppArmorUnconfined,
      false,
      'invalid payloads must leave the disabled setting unchanged'
    );

    const patchOn = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ allowAntigravityAppArmorUnconfined: true }),
    });
    assert.equal(patchOn.status, 200);
    assert.equal((await patchOn.json()).settings.allowAntigravityAppArmorUnconfined, true);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveExit();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
