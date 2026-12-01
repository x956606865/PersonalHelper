import { z } from 'zod';

export interface ChatAccount {
  clientId: string;
  label: string;
  connected: boolean;
}

export const reasoningEfforts = ['none','minimal','low','medium','high','xhigh','max','ultra'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export interface AiModelChoice { id: string; efforts: ReasoningEffort[] }
export const searchProviders = ['Tavily', 'DeepSeek'] as const;
export type SearchProvider = typeof searchProviders[number];
export const capabilityNames = {image:'图像生成', decision:'快速决策'} as const;
export const capabilityProviders = {image:['OpenAI','Google Gemini','OpenAI 兼容'], decision:['TypeSafe','OpenAI']} as const;
export type ModelCapability = keyof typeof capabilityNames;
export type CapabilityProvider = typeof capabilityProviders[ModelCapability][number];
export type ImageBinding =
  | { provider: 'OpenAI' | 'Google Gemini'; model: string }
  | { provider: 'OpenAI 兼容'; model: string; baseUrl: string };
export type DecisionBinding = { provider: typeof capabilityProviders.decision[number]; model: string };
export type ModelBinding = ImageBinding | DecisionBinding;
export const capabilityDefaults = {
  image:{OpenAI:'gpt-image-2.5-flare', 'Google Gemini':'gemini-nano-banana-2.1', 'OpenAI 兼容':''},
  decision:{TypeSafe:'jev-latest', OpenAI:'gpt-6-luna'},
} satisfies { [C in ModelCapability]: Record<typeof capabilityProviders[C][number], string> };
export interface WebSearchRecord {
  provider: SearchProvider;
  query: string;
  sources: {title: string; url: string}[];
  error?: string;
}

export interface AiSettings {
  accounts: ChatAccount[];
  activeClientId?: string;
  provider?: { baseUrl: string; hasKey: boolean };
  searchProvider?: SearchProvider;
  image?: ImageBinding;
  decision?: DecisionBinding;
}

const sshRuleSourceSchema = z.enum(['remote','mac']);
export type SshRuleSource = z.infer<typeof sshRuleSourceSchema>;
export interface BlockDirectory { remoteKind?:'container'|'ssh'; localRules?:string[]; remoteHost?:string; cwd: string; trusted: boolean; rules: string[] }
const blockSchema = z.object({ remotePane:z.uuid().optional(), command: z.string(), cwd: z.string().min(1), status: z.number().int(), output: z.string().nullable() });
export type AiBlock = z.infer<typeof blockSchema>;

const turnSchema = z.object({ question: z.string(), accessedPaths:z.array(z.string()).optional(), projectFragments:z.array(z.string()).optional(), corrections:z.array(z.string()).optional(), answer: z.string() });
export type AiTurn = z.infer<typeof turnSchema>;

const clientId = z.string().min(1);
const generation = {conversationId:z.uuid().optional(), history:z.array(turnSchema).optional(), requestId:z.uuid(), model:z.string().trim().min(1).optional(),
  effort:z.enum(reasoningEfforts).optional(), question:z.string().trim().min(1), clientId:clientId.optional()};
const bindingSource = {capability:z.enum(['image','decision']), provider:z.enum([...capabilityProviders.image,'TypeSafe']),
  baseUrl:z.string().trim().optional(), key:z.string().trim()};

export const aiActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['status', 'cancel', 'usage', 'removeProvider', 'testProvider']) }),
  z.object({ kind: z.enum(['inspectBlockDirectory', 'trustBlockDirectory']), remotePane:z.uuid().optional(), sshRuleSource:sshRuleSourceSchema.optional(), cwd: z.string().min(1) }),
  z.object({kind:z.literal('askServiceJournal'), ...generation, pane:z.uuid(), revision:z.uuid()}),
  z.object({kind:z.literal('askPm2Log'), ...generation, pane:z.uuid(), revision:z.uuid()}),
  z.object({kind:z.literal('askDockerLog'), ...generation, pane:z.uuid(), token:z.uuid(), revision:z.uuid()}),
  z.object({ kind: z.literal('repairBlock'), ...generation, sshRuleSource:sshRuleSourceSchema.optional(), block: blockSchema.extend({status:z.number().int().refine(code => code !== 0)}) }),
  z.object({ kind: z.literal('askBlock'), ...generation, sshRuleSource:sshRuleSourceSchema.optional(), block: blockSchema }),
  z.object({ kind: z.literal('draftCommand'), ...generation, observeHost:z.boolean().optional(), paneId:z.uuid().optional(), cwd: z.string().min(1), remotePane:z.uuid().optional(), sshRuleSource:sshRuleSourceSchema.optional() }),
  z.object({ kind: z.literal('generateSample'), requestId: z.uuid(), model: z.string().trim().min(1), clientId: clientId.optional() }),
  z.object({
    kind: z.literal('generateCommitMessage'),
    requestId: z.uuid(),
    repositoryId: z.uuid(),
    amend: z.boolean().optional(),
    userHint: z.string().max(4000).optional(),
    model: z.string().trim().min(1).optional(),
    clientId: clientId.optional(),
  }),
  z.object({ kind: z.enum(['cancelSample','cancelGeneration']), requestId: z.uuid() }),
  z.object({ kind: z.literal('signIn'), clientId: clientId.optional() }),
  z.object({ kind: z.enum(['signOut', 'testChat']), clientId }),
  z.object({ kind: z.literal('saveProvider'), baseUrl: z.string(), key: z.string() }),
  z.object({ kind: z.literal('saveSearch'), provider: z.enum(searchProviders), key: z.string().trim().min(1) }),
  z.object({ kind: z.literal('disableSearch') }),
  z.object({kind:z.literal('generateSticker'), requestId:z.uuid(), description:z.string().trim().min(1).max(2000)}),
  z.object({kind:z.literal('cancelSticker'), requestId:z.uuid()}),
  z.object({ kind:z.literal('listCapabilityModels'), ...bindingSource }),
  z.object({ kind:z.literal('listProviderModels'), baseUrl:z.string().trim(), key:z.string().trim() }),
  z.object({ kind:z.literal('bindCapability'), ...bindingSource, model:z.string().trim().min(1) }),
  z.object({ kind:z.enum(['unbindCapability','testCapability']), capability:z.enum(['image','decision']) }),
  z.object({kind:z.literal('readLogCitation'), conversationId:z.uuid(), cwd:z.string().min(1), runId:z.number().int().positive(), line:z.number().int().positive()}),
  z.object({ kind: z.literal('stopCommand'), runId:z.uuid() }),
  z.object({kind:z.literal('redirectCommand'), ticket:z.uuid(), instruction:z.string().trim().min(1)}),
  z.object({ kind: z.literal('answerToolApproval'), ticket: z.uuid(), allow: z.boolean() }),
]);
export type AiAction = z.infer<typeof aiActionSchema>;

export interface LogCitation {snapshot?:LogContext;event?:import('./runtime-history').HistoryRow & {host:string};runId:number; command:string; line:number; source?:{file:string;line:number;column?:number}}
export interface LogContext {start:number; lines:string[]}

export interface Clarification {question:string; options:string[]}

export interface AiReply {
  stickerImage?: string;
  clarification?:Clarification;
  citations?:LogCitation[];
  logContext?:LogContext;
  settings: AiSettings;
  message?: string;
  firstSignIn?: boolean;
  models?: string[];
  imageModels?: string[];
  modelChoices?: AiModelChoice[];
  repairLog?: OperationStep[];
  blockReads?:string[];
  accessedPaths?: string[];
  projectFragments?: string[];
  searches?: WebSearchRecord[];
  directory?: BlockDirectory;
}
export type ApprovalDetails =
  | {kind:'search'; provider:SearchProvider; query:string}
  | {kind:'patch'; cwd:string; remoteHost?:string; path:string; diff:string}
  | {kind:'command'; cwd:string; remoteHost?:string; command:string; rerun:boolean; interactive?:boolean; logScope?:string};
export type ToolApproval = ApprovalDetails & {ticket:string};
export type ApprovalDecision = 'allow' | 'deny' | {instruction:string};
export interface PaneCommandExit {code:number; closed:boolean; interruptKey:boolean}
export type ToolDecision = ApprovalDecision | {inPane:Promise<PaneCommandExit>};
export type ConfirmTool = (details: ApprovalDetails, signal: AbortSignal) => Promise<ToolDecision>;
export interface RunningCommand { id:string; command:string; cwd:string; startedAt:number; output:string }
export type OperationStep = string | {instruction:string} | {summary:string; output:string};
export type AiDelta = { requestId: string; text: string } | {requestId:string; approvalEnded:string} | { requestId: string; approval: ToolApproval } | { requestId: string; repairStep: OperationStep } | { requestId:string; runningCommand:RunningCommand | null };
export interface AiClient {
  request(action: AiAction): Promise<AiReply>;
  onText(listener: (delta: AiDelta) => void): () => void;
}
