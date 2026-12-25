import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-links-'));
process.env.ENSEMBLE_DATA_DIR = dataDir;
const db = await import('../dist/server/db.js');
const files = await import('../dist/server/workspace-files.js');
const { parseWorkspaceLinkHref } = await import('../src/lib/workspaceLinks.ts');

after(() => rmSync(dataDir, { recursive: true, force: true }));

test('chat links resolve to the file they mean, without leaving the workspace', () => {
  const root = db.getUserWorkspaceDir('u1', 'c1');
  mkdirSync(join(root, 'app/src'), { recursive: true });
  writeFileSync(join(root, 'app/src/main.py'), 'main');
  writeFileSync(join(root, 'app/zażółć notes.md'), 'notes');
  writeFileSync(join(dataDir, 'secret.txt'), 'secret');
  symlinkSync(dataDir, join(root, 'escape'));

  const read = (path) => files.readWorkspaceFileContent('u1', 'c1', path);
  for (const link of [
    'main.py',
    'src/main.py:12',
    '/workspace/src/main.py',
    'sandbox:/workspace/app/src/main.py',
    '/home/me/project/app/src/main.py',
  ]) {
    assert.equal(read(link).path, 'app/src/main.py', link);
  }
  assert.equal(read('za%C5%BC%C3%B3%C5%82%C4%87%20notes.md').content, 'notes');
  assert.equal(files.resolveWorkspaceDownloadFile('u1', 'c1', 'main.py').name, 'main.py');
  assert.throws(() => read('secret.txt'), /File not found/);
  assert.throws(() => read('escape/secret.txt'), /escapes/);
  assert.throws(() => read('..%2F..%2Fsecret.txt'), /escapes/);
});

test('link parser accepts the forms models write', () => {
  const path = (href) => parseWorkspaceLinkHref(href)?.path ?? null;
  assert.equal(path('file:///workspace/a.txt'), 'a.txt');
  assert.equal(path('sandbox:/workspace/a.txt'), 'a.txt');
  assert.equal(path('My%20Report%20(v2).pdf'), 'My Report (v2).pdf');
  assert.equal(path('/home/u/a.txt'), 'home/u/a.txt');
  assert.deepEqual(parseWorkspaceLinkHref('src/a.ts:42'), { path: 'src/a.ts', line: 42 });
  for (const href of ['https://x.dev/a.txt', '/api/x', '/share/abc', '#top', 'vscode:extension/x']) {
    assert.equal(path(href), null, href);
  }
});

test('link parser resolves relative image/file paths against basePath without escaping workspace', () => {
  const path = (href, base) => parseWorkspaceLinkHref(href, base)?.path ?? null;
  assert.equal(path('./chart.png', '/workspace/docs/report.md'), 'docs/chart.png');
  assert.equal(path('chart.png', '/workspace/docs/report.md'), 'docs/chart.png');
  assert.equal(path('../assets/logo.svg', '/workspace/docs/report.md'), 'assets/logo.svg');
  assert.equal(path('/workspace/root.png', '/workspace/docs/report.md'), 'root.png');
  assert.equal(path('file:///workspace/root.png', '/workspace/docs/report.md'), 'root.png');
  assert.equal(path('../../etc/passwd', '/workspace/docs/report.md'), null);
  assert.equal(path('https://example.com/pic.png', '/workspace/docs/report.md'), null);
  assert.equal(path('data:image/png;base64,AAAA', '/workspace/docs/report.md'), null);
});
