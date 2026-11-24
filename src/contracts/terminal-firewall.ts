import { z } from 'zod';

const rule = {
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']),
  source: z.union([z.literal('any'), z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]),
};
export const firewallRequestSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('status')}),
  z.object({action: z.enum(['allow', 'remove']), ...rule}),
]);
export type FirewallRequest = z.infer<typeof firewallRequestSchema>;
export type FirewallChange = Exclude<FirewallRequest, {action: 'status'}>;
export interface FirewallRow {
  destination: string;
  action: string;
  source: string;
  remove?: FirewallChange;
}
export interface FirewallSnapshot {
  installed: string[];
  backend: 'UFW' | 'firewalld' | 'nftables' | 'none';
  editable: boolean;
  policy: string;
  rows: FirewallRow[];
  details: string;
}
