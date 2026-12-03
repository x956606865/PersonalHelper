import { z } from 'zod';

const client = z.enum(['codex', 'cursor']);
export const mcpClientSetupInput = z.discriminatedUnion('action', [
  z.strictObject({ client, action: z.literal('inspect') }),
  z.strictObject({ client, action: z.literal('install'), revision: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
export type McpClientSetupInput = z.infer<typeof mcpClientSetupInput>;
export type McpClientName = McpClientSetupInput['client'];
export interface McpClientSetupPreview {
  file: string;
  server: string;
  shared?: boolean;
  status: 'add' | 'update' | 'configured';
  revision: string;
  globalFile: string;
  globalServers: string[];
}
