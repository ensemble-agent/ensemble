import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { WebSocket } from 'ws';
import {
  completeManualAccountAuth,
  deriveDefaultShellCommand,
  isCopilotProvider,
  resolveAccountHomeDir,
  resolveAuthShellEnv,
  resolveProviderCommandForHost,
  syncAccountHomePermissions,
} from './acp-auth.js';
import { DATA_DIR, getProvider, getProviderAccount } from './db.js';

const URL_REGEX = /https:\/\/[^\s"'<>]+/g;
const AUTH_URL_MARKER = '__ENSEMBLE_AUTH_URL__';

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

export function handleAdminAuthShellWs(req: IncomingMessage, ws: WebSocket): void {
  let accountId = '';
  let requestedCommand = '';
  let requestedCols = 96;
  let requestedRows = 24;
  try {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    accountId = parsed.searchParams.get('accountId')?.trim() || '';
    requestedCommand = parsed.searchParams.get('command')?.trim() || '';
    const colsRaw = Number(parsed.searchParams.get('cols'));
    const rowsRaw = Number(parsed.searchParams.get('rows'));
    if (Number.isFinite(colsRaw) && colsRaw >= 40) {
      requestedCols = Math.min(300, Math.floor(colsRaw));
    }
    if (Number.isFinite(rowsRaw) && rowsRaw >= 10) {
      requestedRows = Math.min(120, Math.floor(rowsRaw));
    }
  } catch {
    sendJson(ws, { type: 'error', message: 'Invalid auth shell URL parameters.' });
    ws.close(1008, 'Invalid URL');
    return;
  }

  const account = getProviderAccount(accountId, true);
  if (!account) {
    sendJson(ws, { type: 'error', message: 'Account not found.' });
    ws.close(1008, 'Account not found');
    return;
  }

  const provider = getProvider(account.providerId);
  if (!provider || provider.kind !== 'acp') {
    sendJson(ws, { type: 'error', message: 'ACP provider not found for this account.' });
    ws.close(1008, 'Provider not found');
    return;
  }

  const accountHome = resolveAccountHomeDir(account);
  const flowTmpDir = resolve(DATA_DIR, 'auth-flows');
  mkdirSync(flowTmpDir, { recursive: true });
  const token = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const urlFile = resolve(flowTmpDir, `shell_${token}.urls`);
  const statusFile = resolve(flowTmpDir, `shell_${token}.rc`);
  const runnerPath = resolve(flowTmpDir, `shell_${token}.sh`);
  writeFileSync(urlFile, '');

  let initCmd = requestedCommand || deriveDefaultShellCommand(provider);
  if (initCmd.startsWith('/opt/acp-tools/')) {
    try {
      const hostCmd = resolveProviderCommandForHost(provider).command;
      const firstSpace = initCmd.indexOf(' ');
      initCmd = firstSpace >= 0 ? `${hostCmd}${initCmd.slice(firstSpace)}` : hostCmd;
    } catch {
      initCmd = deriveDefaultShellCommand(provider);
    }
  }
  if (isCopilotProvider(provider)) {
    const firstSpace = initCmd.indexOf(' ');
    const binPart = firstSpace >= 0 ? initCmd.slice(0, firstSpace) : initCmd;
    if (binPart.includes('/_npx/') && !existsSync(binPart)) {
      initCmd = deriveDefaultShellCommand(provider);
    } else if (/\bcopilot(?:@[^\s]+)?\s+login\b/.test(initCmd) && !/--(device-code|web-flow|with-token)/.test(initCmd)) {
      initCmd = `${initCmd} --device-code`;
    }
  }
  const runnerScript = `#!/usr/bin/env bash
cd "$ENSEMBLE_ACCOUNT_HOME" || exit 1
stty cols "$ENSEMBLE_SHELL_COLS" rows "$ENSEMBLE_SHELL_ROWS" 2>/dev/null || true
if [ -n "$ENSEMBLE_SHELL_INIT_CMD" ] && [ "$ENSEMBLE_SHELL_INIT_CMD" != "bash" ]; then
  printf '\\033[90m$ %s\\033[0m\\r\\n' "$ENSEMBLE_SHELL_INIT_CMD"
  eval "$ENSEMBLE_SHELL_INIT_CMD"
  rc=$?
  printf '%s\\n' "$rc" > "$ENSEMBLE_SHELL_STATUS_FILE"
  printf '\\r\\n\\033[36m[CLI exited with code %s — shell ready; click "Save Connection" once signed in]\\033[0m\\r\\n' "$rc"
fi
exec bash -i
`;
  writeFileSync(runnerPath, runnerScript, { mode: 0o700 });
  try {
    chmodSync(runnerPath, 0o700);
  } catch {
    // ignore
  }

  const env = resolveAuthShellEnv(provider, account, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LINES: String(requestedRows),
    COLUMNS: String(requestedCols),
    ENSEMBLE_SHELL_ROWS: String(requestedRows),
    ENSEMBLE_SHELL_COLS: String(requestedCols),
    ENSEMBLE_ACCOUNT_HOME: accountHome,
    ENSEMBLE_SHELL_INIT_CMD: initCmd,
    ENSEMBLE_AUTH_URL_FILE: urlFile,
    ENSEMBLE_SHELL_STATUS_FILE: statusFile,
  });

  const hasScriptBinary = existsSync('/usr/bin/script');
  const spawnCmd = hasScriptBinary ? '/usr/bin/script' : 'bash';
  const spawnArgs = hasScriptBinary ? ['-qfc', runnerPath, '/dev/null'] : [runnerPath];

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(spawnCmd, spawnArgs, {
      cwd: accountHome,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    sendJson(ws, {
      type: 'error',
      message: err instanceof Error ? err.message : 'Failed to start interactive shell.',
    });
    ws.close(1011, 'Spawn failed');
    return;
  }

  let lastEmittedUrl = '';
  let accumulatedText = '';
  let statusReported = false;
  let cleanedUp = false;

  const emitAuthUrl = (rawUrl: string) => {
    const cleanUrl = rawUrl.trim().replace(/[),.;]+$/, '');
    if (!cleanUrl || cleanUrl === lastEmittedUrl) return;
    lastEmittedUrl = cleanUrl;
    sendJson(ws, { type: 'auth_url', url: cleanUrl });
  };

  const pollTimer = setInterval(() => {
    try {
      const content = readFileSync(urlFile, 'utf8');
      const urls = content
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('http://') || l.startsWith('https://'));
      const latest = urls[urls.length - 1];
      if (latest) emitAuthUrl(latest);
    } catch {
      // ignore
    }

    if (!statusReported && existsSync(statusFile)) {
      try {
        const rawRc = readFileSync(statusFile, 'utf8').trim();
        const code = Number.parseInt(rawRc, 10);
        if (Number.isFinite(code)) {
          statusReported = true;
          syncAccountHomePermissions(account);
          sendJson(ws, { type: 'cli_exited', exitCode: code });
        }
      } catch {
        // ignore
      }
    }
  }, 350);

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(pollTimer);
    try {
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
    try {
      rmSync(urlFile, { force: true });
      rmSync(statusFile, { force: true });
      rmSync(runnerPath, { force: true });
    } catch {
      // ignore
    }
    syncAccountHomePermissions(account);
  };

  sendJson(ws, {
    type: 'ready',
    accountId: account.id,
    providerId: provider.id,
    accountHome,
    command: initCmd,
  });

  const handleOutput = (buf: Buffer) => {
    const data = buf.toString('utf8');
    sendJson(ws, { type: 'output', data });
    accumulatedText = (accumulatedText + data).slice(-12_000);
    const stripped = stripVTControlCharacters(accumulatedText);
    const markerIdx = stripped.indexOf(AUTH_URL_MARKER);
    if (markerIdx >= 0) {
      const candidate = stripped.slice(markerIdx + AUTH_URL_MARKER.length).split(/\s/)[0];
      if (candidate && candidate.startsWith('http')) {
        emitAuthUrl(candidate);
      }
    }
    const matches = stripped.match(URL_REGEX);
    if (matches && matches.length > 0) {
      emitAuthUrl(matches[matches.length - 1]);
    }
  };

  child.stdout.on('data', handleOutput);
  child.stderr.on('data', handleOutput);
  child.stdin.on('error', () => {
    // ignore broken pipe
  });
  child.on('error', (err) => {
    sendJson(ws, { type: 'error', message: err.message });
    cleanup();
  });
  child.on('exit', async (code) => {
    syncAccountHomePermissions(account);
    sendJson(ws, { type: 'shell_exited', exitCode: code ?? 0 });
    if (code === 0 && !cleanedUp) {
      try {
        const updated = await completeManualAccountAuth(account.id);
        sendJson(ws, { type: 'auth_saved', account: updated });
      } catch {
        // leave manual save available if exit handler ran after WS closed
      }
    }
    cleanup();
    if (ws.readyState === 1) {
      ws.close(1000, 'Shell exited');
    }
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as {
        type?: string;
        data?: string;
        signal?: 'SIGINT' | 'SIGTERM';
      };
      if (msg.type === 'input' && typeof msg.data === 'string' && child.stdin.writable) {
        child.stdin.write(msg.data);
      } else if (msg.type === 'signal') {
        if (msg.signal === 'SIGINT' && child.stdin.writable) {
          child.stdin.write('\x03');
        } else if (msg.signal === 'SIGTERM' && !child.killed) {
          child.kill('SIGTERM');
        }
      }
    } catch {
      // ignore malformed messages
    }
  });

  ws.on('close', cleanup);
  ws.on('error', cleanup);
}
