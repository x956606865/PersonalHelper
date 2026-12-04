import { createConnection, createServer, type Server, type Socket } from 'node:net';

export type ProxyUpstream =
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'unix'; socketPath: string };

/** Allow only loopback and private/Docker bridge addresses to reach the ephemeral dump proxy. */
function isLocalOrPrivateAddress(address?: string): boolean {
  if (!address) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (normalized === '::1' || normalized === '127.0.0.1' || normalized.startsWith('127.')) return true;
  if (normalized.startsWith('10.') || normalized.startsWith('192.168.')) return true;
  if (normalized.startsWith('172.')) {
    const second = Number(normalized.split('.')[1]);
    if (Number.isInteger(second) && second >= 16 && second <= 31) return true;
  }
  const lower = normalized.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
}

export interface EphemeralSandboxProxy {
  port: number;
  close(): Promise<void>;
}

/**
 * Ephemeral TCP forwarder so a local Docker container can run `pg_dump --schema-only`
 * against a direct or SSH-tunneled upstream PostgreSQL server without exposing SSH keys
 * or persisting upstream credentials inside the container.
 */
export async function startSandboxDumpProxy(upstream: ProxyUpstream): Promise<EphemeralSandboxProxy> {
  const activeSockets = new Set<Socket>();
  const server: Server = createServer(client => {
    if (!isLocalOrPrivateAddress(client.remoteAddress)) {
      client.destroy();
      return;
    }
    const target = upstream.kind === 'unix'
      ? createConnection({ path: upstream.socketPath })
      : createConnection({ host: upstream.host, port: upstream.port });
    activeSockets.add(client);
    activeSockets.add(target);
    const cleanup = () => {
      activeSockets.delete(client);
      activeSockets.delete(target);
      if (!client.destroyed) client.destroy();
      if (!target.destroyed) target.destroy();
    };
    client.on('error', cleanup);
    target.on('error', cleanup);
    client.on('close', cleanup);
    target.on('close', cleanup);
    client.pipe(target);
    target.pipe(client);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const info = server.address();
  if (!info || typeof info === 'string') {
    server.close();
    throw new Error('无法启动本地结构克隆临时转发端口。');
  }

  return {
    port: info.port,
    close: () => new Promise<void>(resolve => {
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      server.close(() => resolve());
    }),
  };
}
