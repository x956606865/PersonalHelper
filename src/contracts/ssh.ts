import { z } from 'zod';

const filePath = z.string().startsWith('/').regex(/^[^\x00\r\n]+$/);
const sshProfile = z.object({
  id:z.uuid().optional(),
  target:z.string().trim().max(255).regex(/^(?:[\w.][\w.-]*@)?[\w:\[][\w.:\[\]-]*$/),
  port:z.number().int().min(1).max(65535).optional(),
  config:filePath.optional(),
  name:z.string().trim().max(100).optional(),
  projectId:z.uuid().optional(),
  environment:z.string().trim().min(1).max(40).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
  auth:z.discriminatedUnion('method', [
    z.object({method:z.literal('password'),credential:z.uuid()}),
    z.object({method:z.literal('key'),identity:filePath,certificate:filePath.optional()}),
  ]).optional(),
});
export const sshHostSchema=sshProfile.extend({jump:sshProfile.extend({jump:z.never().optional()}).optional()});
export type SshHost = z.infer<typeof sshHostSchema>;
export function sshLabel(host:SshHost) { return host.target + (host.port ? ':' + host.port : ''); }
export function sshEndpoint(host:SshHost) {
  const endpoint:unknown[]=[host.target,host.port ?? null,host.config ?? null];
  if(host.jump)endpoint.push([host.jump.target,host.jump.port ?? null,host.jump.config ?? null]);
  return JSON.stringify(endpoint);
}

export const sshFileKind=z.enum(['config','identity','certificate']);
export type SshFileKind=z.infer<typeof sshFileKind>;
export const sshFileLabels:Record<SshFileKind,string>={config:'SSH 配置文件',identity:'私钥文件',certificate:'OpenSSH 证书'};
