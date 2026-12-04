import { z } from 'zod';

export const mcpClients = ['codex', 'cursor', 'antigravity', 'vscode', 'claude'] as const;
export const mcpClientLabels: Record<typeof mcpClients[number], string> = {
  codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity', vscode: 'VS Code', claude: 'Claude Code',
};
const client = z.enum(mcpClients);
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
