import { readFileSync } from 'node:fs';
import net from 'node:net';

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('Invalid port\n');
  process.exit(1);
}

if (port === 18080 || port === 22) {
  process.stderr.write(`Refused: port ${port} is a reserved internal port\n`);
  process.exit(1);
}

// When running inside the sandbox container as SANDBOX_UID (10002), refuse to dial
// sockets owned by non-sandbox UIDs (e.g. ACP harness UID 10001 or root 0).
const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
if (currentUid === 10002) {
  let sawListener = false;
  let sawSandboxListener = false;
  for (const procPath of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try {
      const lines = readFileSync(procPath, 'utf8').split('\n').slice(1);
      for (const line of lines) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 10 || cols[3] !== '0A') continue;
        const idx = cols[1].indexOf(':');
        if (idx <= 0) continue;
        const listenPort = parseInt(cols[1].slice(idx + 1), 16);
        if (listenPort !== port) continue;
        sawListener = true;
        if (Number(cols[7]) === 10002) {
          sawSandboxListener = true;
        }
      }
    } catch {
      // ignore unreadable proc table
    }
  }
  if (sawListener && !sawSandboxListener) {
    process.stderr.write(`Refused: port ${port} belongs to an internal service\n`);
    process.exit(1);
  }
}

const sock = net.connect({ host: '127.0.0.1', port });

sock.on('error', (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});

process.stdin.pipe(sock, { end: false });
process.stdin.on('end', () => {
  sock.end();
});

sock.pipe(process.stdout);
sock.on('end', () => {
  process.stdout.end(() => process.exit(0));
});
