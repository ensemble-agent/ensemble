import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import type { WebSocket } from 'ws';
import { buildSafeBaseProcessEnv } from './acp-auth.js';
import {
  AcpManager,
  SANDBOX_GID,
  SANDBOX_UID,
  isDockerAvailable,
  markConversationTerminalActive,
  recordConversationContainerActivity,
} from './acp-manager.js';
import {
  getSiteSettings,
  getUserConversation,
  getUserWorkspaceDir,
  resolveModelOrAgentForUser,
} from './db.js';

const PTY_BRIDGE_PY = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

cols = max(20, int(os.environ.get('COLUMNS', '100')))
rows = max(8, int(os.environ.get('LINES', '28')))
shell = '/bin/bash' if os.path.exists('/bin/bash') else '/bin/sh'

def set_winsize(fd, r, c):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
    except Exception:
        pass

pid, master_fd = pty.fork()
if pid == 0:
    os.execvp(shell, [shell, '-i'])
    os._exit(127)

set_winsize(master_fd, rows, cols)
stdin_fd = sys.stdin.fileno()
flags = fcntl.fcntl(stdin_fd, fcntl.F_GETFL)
fcntl.fcntl(stdin_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)
in_buf = b''
stdin_open = True

def emit(obj):
    sys.stdout.write(json.dumps(obj) + '\n')
    sys.stdout.flush()

while True:
    rlist = [master_fd] + ([stdin_fd] if stdin_open else [])
    try:
        readable, _, _ = select.select(rlist, [], [], 0.25)
    except InterruptedError:
        continue

    if master_fd in readable:
        try:
            data = os.read(master_fd, 8192)
            if not data:
                break
            emit({'t': 'out', 'd': base64.b64encode(data).decode('ascii')})
        except OSError as e:
            if e.errno in (errno.EIO, errno.EBADF):
                break

    if stdin_fd in readable:
        try:
            chunk = os.read(stdin_fd, 8192)
            if not chunk:
                stdin_open = False
            else:
                in_buf += chunk
                while b'\n' in in_buf:
                    line, in_buf = in_buf.split(b'\n', 1)
                    text = line.decode('utf-8', 'ignore').strip()
                    if not text:
                        continue
                    try:
                        msg = json.loads(text)
                    except Exception:
                        continue
                    t = msg.get('t')
                    if t == 'in':
                        raw = base64.b64decode(msg.get('d', ''))
                        if raw:
                            os.write(master_fd, raw)
                    elif t == 'resize':
                        c = max(20, min(400, int(msg.get('cols', 100))))
                        r = max(8, min(150, int(msg.get('rows', 28))))
                        set_winsize(master_fd, r, c)
                        try:
                            os.kill(pid, signal.SIGWINCH)
                        except ProcessLookupError:
                            pass
                    elif t == 'sig':
                        sig_name = msg.get('s')
                        if sig_name == 'SIGINT':
                            os.write(master_fd, b'\x03')
                        elif sig_name == 'SIGTERM':
                            try:
                                os.kill(pid, signal.SIGTERM)
                            except ProcessLookupError:
                                pass
        except BlockingIOError:
            pass
        except OSError:
            stdin_open = False

    wpid, status = os.waitpid(pid, os.WNOHANG)
    if wpid == pid:
        while True:
            try:
                tail = os.read(master_fd, 8192)
                if not tail:
                    break
                emit({'t': 'out', 'd': base64.b64encode(tail).decode('ascii')})
            except OSError:
                break
        code = os.waitstatus_to_exitcode(status)
        emit({'t': 'exit', 'code': code})
        sys.exit(0)

try:
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
except Exception:
    code = 0
emit({'t': 'exit', 'code': code})
`;

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

export async function handleWorkspaceTerminalWs(
  req: IncomingMessage,
  ws: WebSocket,
  user: { id: string; role: 'admin' | 'user' },
  acpManager: AcpManager
): Promise<void> {
  const settings = getSiteSettings();
  if (!settings.workspaceExplorerEnabled) {
    sendJson(ws, { type: 'error', message: 'Workspace terminal is disabled by an administrator.' });
    ws.close(1008, 'Disabled');
    return;
  }

  let conversationId = '';
  let initialCols = 100;
  let initialRows = 28;
  try {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    conversationId = parsed.searchParams.get('conversationId')?.trim() || '';
    const colsParam = Number(parsed.searchParams.get('cols'));
    const rowsParam = Number(parsed.searchParams.get('rows'));
    if (Number.isFinite(colsParam) && colsParam >= 20) initialCols = Math.min(400, Math.round(colsParam));
    if (Number.isFinite(rowsParam) && rowsParam >= 8) initialRows = Math.min(150, Math.round(rowsParam));
  } catch {
    sendJson(ws, { type: 'error', message: 'Invalid workspace terminal URL.' });
    ws.close(1008, 'Invalid URL');
    return;
  }

  const conv = getUserConversation(conversationId, user.id);
  if (!conv) {
    sendJson(ws, { type: 'error', message: 'Conversation not found.' });
    ws.close(1008, 'Forbidden');
    return;
  }

  let dockerMode = false;
  let containerName: string | null = null;
  const workspaceHostDir = getUserWorkspaceDir(user.id, conv.id);

  if (isDockerAvailable()) {
    const resolved = resolveModelOrAgentForUser(conv.modelEntryId, user.id, user.role);
    const provider = resolved?.provider;
    if (provider) {
      try {
        const ensured = await acpManager.ensureChatContainer({
          conversationId: conv.id,
          userId: user.id,
          provider,
          account: null,
          standalone: true,
        });
        dockerMode = ensured.dockerMode;
        containerName = ensured.containerName;
      } catch (err) {
        sendJson(ws, {
          type: 'error',
          message: err instanceof Error ? err.message : 'Failed to start workspace container.',
        });
        ws.close(1011, 'Container startup failed');
        return;
      }
    }
  }

  if (ws.readyState !== 1) return;

  let child: ChildProcessWithoutNullStreams;
  let useFramedPty = true;

  if (dockerMode && containerName) {
    child = spawn(
      'docker',
      [
        'exec',
        '-i',
        '--user',
        `${SANDBOX_UID}:${SANDBOX_GID}`,
        '-w',
        '/workspace',
        '-e',
        'HOME=/home/sandbox',
        '-e',
        'PATH=/home/sandbox/.local/npm/bin:/home/sandbox/.local/bin:/home/sandbox/.local/apt/root/usr/local/bin:/home/sandbox/.local/apt/root/usr/bin:/home/sandbox/.local/apt/root/bin:/usr/local/bin:/usr/bin:/bin',
        '-e',
        'LD_LIBRARY_PATH=/home/sandbox/.local/apt/root/usr/lib:/home/sandbox/.local/apt/root/usr/lib/x86_64-linux-gnu:/home/sandbox/.local/apt/root/usr/lib/aarch64-linux-gnu',
        '-e',
        'NPM_CONFIG_PREFIX=/home/sandbox/.local/npm',
        '-e',
        'PYTHONUSERBASE=/home/sandbox/.local',
        '-e',
        'PIP_BREAK_SYSTEM_PACKAGES=1',
        '-e',
        'PYTHONPATH=/home/sandbox/.local/apt/root/usr/lib/python3/dist-packages',
        '-e',
        'TERM=xterm-256color',
        '-e',
        'COLORTERM=truecolor',
        '-e',
        `COLUMNS=${initialCols}`,
        '-e',
        `LINES=${initialRows}`,
        containerName,
        'python3',
        '-u',
        '-c',
        PTY_BRIDGE_PY,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
  } else if (existsSync('/usr/bin/python3')) {
    child = spawn('/usr/bin/python3', ['-u', '-c', PTY_BRIDGE_PY], {
      cwd: workspaceHostDir,
      env: {
        ...buildSafeBaseProcessEnv(),
        HOME: workspaceHostDir,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        COLUMNS: String(initialCols),
        LINES: String(initialRows),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } else {
    useFramedPty = false;
    const hasScript = existsSync('/usr/bin/script');
    child = spawn(
      hasScript ? '/usr/bin/script' : 'bash',
      hasScript ? ['-qfc', 'exec bash -i', '/dev/null'] : ['-i'],
      {
        cwd: workspaceHostDir,
        env: {
          ...buildSafeBaseProcessEnv(),
          HOME: workspaceHostDir,
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  }

  let cleanedUp = false;
  let lineBuffer = '';
  const utf8Decoder = new StringDecoder('utf8');
  markConversationTerminalActive(conv.id, 1);

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    markConversationTerminalActive(conv.id, -1);
    try {
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            if (!child.killed && child.exitCode === null) {
              child.kill('SIGKILL');
            }
          } catch {
            // ignore
          }
        }, 800).unref();
      }
    } catch {
      // ignore
    }
  };

  sendJson(ws, {
    type: 'ready',
    cwd: '/workspace',
    dockerMode,
    containerName,
  });

  if (useFramedPty) {
    child.stdout.on('data', (chunk: Buffer) => {
      lineBuffer += chunk.toString('utf8');
      let nl = lineBuffer.indexOf('\n');
      while (nl >= 0) {
        const line = lineBuffer.slice(0, nl).trim();
        lineBuffer = lineBuffer.slice(nl + 1);
        if (line) {
          try {
            const evt = JSON.parse(line) as { t?: string; d?: string; code?: number };
            if (evt.t === 'out' && typeof evt.d === 'string') {
              const decoded = utf8Decoder.write(Buffer.from(evt.d, 'base64'));
              if (decoded) sendJson(ws, { type: 'output', data: decoded });
            } else if (evt.t === 'exit') {
              sendJson(ws, { type: 'exit', exitCode: evt.code ?? 0 });
            }
          } catch {
            sendJson(ws, { type: 'output', data: `${line}\r\n` });
          }
        }
        nl = lineBuffer.indexOf('\n');
      }
    });
  } else {
    child.stdout.on('data', (chunk: Buffer) => {
      sendJson(ws, { type: 'output', data: chunk.toString('utf8') });
    });
  }

  child.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    if (text) {
      sendJson(ws, { type: 'output', data: text.replace(/\n/g, '\r\n') });
    }
  });

  child.stdin.on('error', () => {
    // ignore broken pipe
  });

  child.on('error', (err) => {
    sendJson(ws, { type: 'error', message: err.message });
    cleanup();
  });

  child.on('exit', (code) => {
    const tail = utf8Decoder.end();
    if (tail) sendJson(ws, { type: 'output', data: tail });
    sendJson(ws, { type: 'exit', exitCode: code ?? 0 });
    cleanup();
    if (ws.readyState === 1) {
      ws.close(1000, 'Terminal exited');
    }
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
        signal?: 'SIGINT' | 'SIGTERM';
      };
      if (!child.stdin.writable) return;
      recordConversationContainerActivity(conv.id);

      if (useFramedPty) {
        if (msg.type === 'input' && typeof msg.data === 'string') {
          const b64 = Buffer.from(msg.data, 'utf8').toString('base64');
          child.stdin.write(`${JSON.stringify({ t: 'in', d: b64 })}\n`);
        } else if (msg.type === 'resize') {
          child.stdin.write(
            `${JSON.stringify({ t: 'resize', cols: msg.cols ?? 100, rows: msg.rows ?? 28 })}\n`
          );
        } else if (msg.type === 'signal' && (msg.signal === 'SIGINT' || msg.signal === 'SIGTERM')) {
          child.stdin.write(`${JSON.stringify({ t: 'sig', s: msg.signal })}\n`);
        }
      } else {
        if (msg.type === 'input' && typeof msg.data === 'string') {
          child.stdin.write(msg.data);
        } else if (msg.type === 'signal' && msg.signal === 'SIGINT') {
          child.stdin.write('\x03');
        }
      }
    } catch {
      // ignore malformed messages
    }
  });

  ws.on('close', cleanup);
  ws.on('error', cleanup);
}
