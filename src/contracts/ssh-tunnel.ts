import { z } from 'zod';

const port = z.number().int().min(1).max(65535);
const scopedIpv6=z.string().max(253).refine(host=>{
  const parts=host.split('%');
  return parts.length===2 && z.ipv6().safeParse(parts[0]).success && /^[a-zA-Z0-9_.-]+$/.test(parts[1]!);
},'请输入有效的 IPv6 地址与网卡名称');
export const tunnelRuleSchema = z.object({
  localPort: port,
  host: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/).or(z.ipv6()).or(scopedIpv6),
  remotePort: port,
});
export type TunnelRule = z.infer<typeof tunnelRuleSchema>;
export interface SshTunnel extends TunnelRule { running:boolean }
export const tunnelRequestSchema = z.discriminatedUnion('action', [
  z.object({action:z.literal('list')}),
  z.object({action:z.literal('start'),rule:tunnelRuleSchema}),
  z.object({action:z.literal('stop'),localPort:port}),
  z.object({action:z.literal('remove'),localPort:port}),
]);
export type TunnelRequest = z.infer<typeof tunnelRequestSchema>;
