import { z } from 'zod';

// OpenSSH resolves aliases, IdentityFile and ProxyJump from the selected config.
export const sshHostSchema = z.object({
  target:z.string().trim().max(255).regex(/^(?:[\w.][\w.-]*@)?[\w:\[][\w.:\[\]-]*$/),
  port:z.number().int().min(1).max(65535).optional(),
  config:z.string().startsWith('/').regex(/^[^\x00\r\n]+$/).optional(),
});
export type SshHost = z.infer<typeof sshHostSchema>;
export function sshLabel(host:SshHost) { return host.target + (host.port ? ':' + host.port : ''); }
