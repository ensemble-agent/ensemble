import net from 'node:net';

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('Invalid port\n');
  process.exit(1);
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
