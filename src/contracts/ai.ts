import { z } from 'zod';

export interface ChatAccount {
  clientId: string;
  label: string;
  connected: boolean;
}

export interface AiSettings {
  accounts: ChatAccount[];
  activeClientId?: string;
  provider?: { baseUrl: string; hasKey: boolean };
}

const clientId = z.string().min(1);
export const aiActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['status', 'cancel', 'usage', 'removeProvider', 'testProvider']) }),
  z.object({ kind: z.literal('generateSample'), requestId: z.uuid(), model: z.string().trim().min(1), clientId: clientId.optional() }),
  z.object({ kind: z.literal('cancelSample'), requestId: z.uuid() }),
  z.object({ kind: z.literal('signIn'), clientId: clientId.optional() }),
  z.object({ kind: z.enum(['signOut', 'testChat']), clientId }),
  z.object({ kind: z.literal('saveProvider'), baseUrl: z.string(), key: z.string() }),
]);
export type AiAction = z.infer<typeof aiActionSchema>;

export interface AiReply {
  settings: AiSettings;
  message?: string;
  firstSignIn?: boolean;
  models?: string[];
}
export interface AiDelta { requestId: string; text: string }
export interface AiClient {
  request(action: AiAction): Promise<AiReply>;
  onText(listener: (delta: AiDelta) => void): () => void;
}
