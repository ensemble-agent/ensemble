import { existsSync } from 'node:fs';
import net from 'node:net';

const GATEWAY_PORT = 18080;
const IPC_SOCKET = '/run/ensemble-ipc/gateway.sock';

const server = net.createServer((clientSocket) => {
  if (!existsSync(IPC_SOCKET)) {
    clientSocket.destroy();
    return;
  }
  const upstream = net.connect(IPC_SOCKET);
  clientSocket.pipe(upstream);
  upstream.pipe(clientSocket);

  const cleanup = () => {
    clientSocket.destroy();
    upstream.destroy();
  };
  clientSocket.on('error', cleanup);
  upstream.on('error', cleanup);
});

server.on('error', (err) => {
  process.stderr.write(`container-init gateway error: ${err.message}\n`);
});

server.listen(GATEWAY_PORT, '127.0.0.1');

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
