import { z } from 'zod';

export interface ChatAccount {
  clientId: string;
  label: string;
  connected: boolean;
}

export const reasoningEfforts = ['none','minimal','low','medium','high','xhigh','max','ultra'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export interface AiModelChoice { id: string; efforts: ReasoningEffort[] }

export interface AiSettings {
  accounts: ChatAccount[];
  activeClientId?: string;
  provider?: { baseUrl: string; hasKey: boolean };
}

export interface BlockDirectory { cwd: string; trusted: boolean; rules: string[] }
const blockSchema = z.object({ command: z.string(), cwd: z.string().min(1), status: z.number().int(), output: z.string().nullable() });
export type AiBlock = z.infer<typeof blockSchema>;

const turnSchema = z.object({ question: z.string(), answer: z.string() });
export type AiTurn = z.infer<typeof turnSchema>;

const clientId = z.string().min(1);
const generation = {requestId:z.uuid(), model:z.string().trim().min(1).optional(),
  effort:z.enum(reasoningEfforts).optional(), question:z.string().trim().min(1), clientId:clientId.optional()};
export const aiActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['status', 'cancel', 'usage', 'removeProvider', 'testProvider']) }),
  z.object({ kind: z.enum(['inspectBlockDirectory', 'trustBlockDirectory']), cwd: z.string().min(1) }),
  z.object({ kind: z.literal('askBlock'), ...generation, history: z.array(turnSchema).optional(), block: blockSchema }),
  z.object({ kind: z.literal('draftCommand'), ...generation, cwd: z.string().min(1) }),
  z.object({ kind: z.literal('generateSample'), requestId: z.uuid(), model: z.string().trim().min(1), clientId: clientId.optional() }),
  z.object({ kind: z.enum(['cancelSample','cancelGeneration']), requestId: z.uuid() }),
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
  modelChoices?: AiModelChoice[];
  accessedPaths?: string[];
  directory?: BlockDirectory;
}
export interface AiDelta { requestId: string; text: string }
export interface AiClient {
  request(action: AiAction): Promise<AiReply>;
  onText(listener: (delta: AiDelta) => void): () => void;
}
