import { readFileSync } from 'node:fs';
import net from 'node:net';

const SANDBOX_UID = 10002;
const ACP_UID = 10001;

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('Invalid port\n');
  process.exit(1);
}

if (port === 18080 || port === 22) {
  process.stderr.write(`Refused: port ${port} is a reserved internal port\n`);
  process.exit(1);
}

function isLoopbackHexIp(hexIp: string, isV6: boolean): boolean {
  if (!isV6) {
    const n = parseInt(hexIp, 16);
    const a = n & 0xff;
    const b = (n >>> 8) & 0xff;
    const c = (n >>> 16) & 0xff;
    const d = (n >>> 24) & 0xff;
    return `${a}.${b}.${c}.${d}` === '127.0.0.1';
  }
  const normalized = hexIp.toUpperCase();
  return (
    normalized === '00000000000000000000000001000000' ||
    normalized === '0000000000000000FFFF00000100007F'
  );
}

// When running inside the sandbox container as SANDBOX_UID (10002), allow sockets owned by
// SANDBOX_UID (10002), or user-facing ACP_UID (10001) listeners (non-loopback or standard ports < 32768),
// while refusing root/system sockets and ephemeral loopback ACP RPC ports.
const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
if (currentUid === SANDBOX_UID) {
  let sawListener = false;
  let sawAllowedListener = false;
  let sawV4 = false;
  let sawV6 = false;
  for (const [procPath, isV6] of [
    ['/proc/net/tcp', false],
    ['/proc/net/tcp6', true],
  ] as const) {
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
        if (isV6) sawV6 = true;
        else sawV4 = true;
        const uid = Number(cols[7]);
        if (uid === SANDBOX_UID) {
          sawAllowedListener = true;
        } else if (uid === ACP_UID) {
          const loopbackOnly = isLoopbackHexIp(cols[1].slice(0, idx), isV6);
          if (!loopbackOnly || port < 32768) {
            sawAllowedListener = true;
          }
        }
      }
    } catch {
      // ignore unreadable proc table
    }
  }
  if (sawListener && !sawAllowedListener) {
    process.stderr.write(`Refused: port ${port} belongs to an internal service\n`);
    process.exit(1);
  }
  if (!sawListener) {
    process.stderr.write(`Nothing is listening on port ${port} (checked 127.0.0.1 and ::1)\n`);
    process.exit(1);
  }

  const hosts = sawV6 && !sawV4 ? ['::1', '127.0.0.1'] : ['127.0.0.1', '::1'];
  dialSequential(hosts);
} else {
  dialSequential(['127.0.0.1', '::1']);
}

function dialSequential(hosts: string[], tried: string[] = []): void {
  const [host, ...rest] = hosts;
  const nextTried = [...tried, host];
  const sock = net.connect({ host, port });

  const onInitialError = (err: NodeJS.ErrnoException) => {
    if ((err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL') && rest.length > 0) {
      sock.destroy();
      dialSequential(rest, nextTried);
      return;
    }
    if (err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL') {
      process.stderr.write(
        `Nothing is listening on port ${port} (tried ${nextTried.join(' and ')})\n`
      );
      process.exit(1);
    }
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  };

  sock.once('error', onInitialError);

  sock.once('connect', () => {
    sock.off('error', onInitialError);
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
  });
}
