import { z } from 'zod';
import { quoteShellArgument } from './terminal-shell-argument';

const port = z.number().int().min(1).max(65535);
const address = z.union([
  z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/).max(253),
  z.ipv6(),
]);
const file = z.string().max(1024).startsWith('/').regex(/^[^\x00-\x1f\x7f]+$/);
export const serviceTunnelSchema = z.strictObject({
  host: address, user: z.string().regex(/^[\w.][\w.-]*$/).max(128).optional(), port: port.optional(),
  config: file.optional(), identity: file.optional(),
  localPort: port, targetHost: address, targetPort: port,
});
export type ServiceTunnel = z.infer<typeof serviceTunnelSchema>;

export function tunnelLaunch(tunnel: ServiceTunnel) {
  const { host, user, port, config, identity, localPort, targetHost, targetPort } = tunnel;
  const args = ['ssh', '-NTv', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
  if (config) args.push('-F', quoteShellArgument(config));
  if (identity) args.push('-o', 'IdentitiesOnly=yes', '-i', quoteShellArgument(identity));
  if (port) args.push('-p', String(port));
  if (user) args.push('-l', user);
  const forwardHost = targetHost.includes(':') ? '[' + targetHost + ']' : targetHost;
  const forward = '127.0.0.1:' + localPort + ':' + forwardHost + ':' + targetPort;
  args.push('-L', quoteShellArgument(forward), host);
  return { startCommand: args.join(' '), ports: [localPort], kind: 'foreground' as const, stopCommand: null, statusCommand: null };
}

// Only the exact unmodified command and port produced by the old preset are unambiguous.
export function legacyServiceTunnel(command: string, ports: number[]): ServiceTunnel | undefined {
  const match = /^ssh -NTv -o BatchMode=yes -o ExitOnForwardFailure=yes -L 127\.0\.0\.1:(\d+):([\w.-]+):(\d+) (?:([\w.-]+)@)?([\w.-]+)$/.exec(command);
  if (!match || ports.length !== 1 || ports[0] !== Number(match[1])) return undefined;
  const result = serviceTunnelSchema.safeParse({ host: match[5], user: match[4], localPort: ports[0], targetHost: match[2], targetPort: Number(match[3]) });
  return result.data;
}
