import {z} from 'zod';
import {mcpClientSetupInput, type McpClientSetupPreview} from './mcp-client-setup';

const identifier=z.string().min(1).max(256).refine(s=>!s.includes('\0'));
export const accessTable=z.object({schema:identifier,name:identifier}).strict();
export type AccessTable=z.infer<typeof accessTable>;
export const tablePermission=accessTable.extend({columns:z.array(identifier).min(1).max(1600).optional(),mode:z.enum(['read','propose_update']).optional()});
export const updateScope=accessTable.extend({columns:z.array(identifier).min(1).max(1600)});
export const savedUpdateTable=updateScope.extend({oid:z.string()});
export type SavedUpdateTable=z.infer<typeof savedUpdateTable>;
export const requestedTable=tablePermission.extend({reason:z.string().trim().min(1).max(500).optional()});
export type RequestedTable=z.infer<typeof requestedTable>;
export const tableKey=(t:AccessTable)=>JSON.stringify([t.schema,t.name]);
export type AccessStatus='pending'|'active'|'denied'|'revoked'|'released'|'expired';
export type ApprovedTable=z.infer<typeof tablePermission> & {updateColumns?:string[];oid?:string};
export interface AccessExtension {
  id:string;evidence:string;requested:RequestedTable[];approved:ApprovedTable[];created:number;decided?:number;
  status:'pending'|'approved'|'denied'|'closed';
}
export interface McpCredential {id:string;name:string}
export const defaultMcpCredentialId='00000000-0000-4000-8000-000000000001';
export interface AccessGrant {
  credential?:McpCredential;
  projectId?:string;projectName?:string;
  source?:'manual';
  projectReadonly?:boolean;
  requestedUpdates?:SavedUpdateTable[];
  readGrantId?:string;
  account?:string;
  renewals?:{at:number;previousExpires:number;expires:number}[];
  extensions?:AccessExtension[];initialApproved?:ApprovedTable[];
  id:string;purpose:string;connection:string;profileId:string;destination:string;database:string;requested:RequestedTable[];approved:ApprovedTable[];
  role?:string;roleState?:'cleanupPending'|'ready'|'removed';roleError?:string;roleTarget?:string;
  status:AccessStatus;created:number;decided?:number;expires?:number;ended?:number;
}
export interface AccessSessionIdentity {
  id:string;application:string;connected:number;
}
export interface AccessClientSession extends AccessSessionIdentity {
  sql?:string;executionId?:string;
}
export type AccessParam=string|number|boolean|null;
export interface AccessAudit {session?:AccessSessionIdentity;scriptRunId?:string;operation?:'describe'|'query'|'update'|'transaction';decision?:string;proposalId?:string;comparison?:{column:string;before:string|null;after:AccessParam}[];executedSql?:string;id:number;role?:string;outcome:'running'|'blocked'|'failed'|'cancelled'|'success';started:number;elapsed:number;sql:string;params:AccessParam[];rows:number;error?:string}
export const updateFields=z.array(z.object({column:identifier,value:z.union([z.string().max(8192),z.number(),z.boolean(),z.null()])}).strict()).min(1).max(32);
export type UpdateFields=z.infer<typeof updateFields>;
export interface UpdateProposal {
  account?:string;client?:AccessSessionIdentity;clientSql?:string;clientParams?:(string|null)[];
  id:string;grantId:string;table:AccessTable;key:UpdateFields;changes:UpdateFields;before:(string|null)[];
  version:string;revision:number;sql:string;params:AccessParam[];status:'pending'|'executing'|'committed'|'closed';message?:string;
}
export interface ScriptRunAudit {
  created:number;decision?:'approved'|'denied';started?:number;
  id:string;grantId:string;cwd:string;script:string;args:string[];
  status:'pending'|'denied'|'running'|'stopping'|'stopped'|'finished'|'failed'|'cancelled';
  exitCode?:number|null;sourceHash?:string;
}
export interface ScriptRun extends ScriptRunAudit {
  stdout?:string;stderr?:string;
}
export interface ScriptReview {revision:number;source:string;previousSource?:string}
export type ScriptRunCard=ScriptRun & {review?:ScriptReview};
export interface AccessResult {columns:string[];rows:(string|null)[][];more:boolean;offset?:number;total?:number}
const credentialProfiles=z.array(z.uuid()).nullable();
export const accessActions=z.discriminatedUnion('action',[
  z.object({action:z.literal('state')}),
  z.object({action:z.literal('rememberMcp'),enabled:z.boolean(),profiles:z.array(z.uuid())}),
  z.object({action:z.literal('stop')}),
  z.object({action:z.literal('copyProjectRules'),credentialId:z.uuid()}),
  z.object({action:z.literal('setupClient'),credentialId:z.uuid(),projectId:z.uuid(),setup:mcpClientSetupInput}),
  z.object({action:z.literal('copyConfig'),credentialId:z.uuid().optional()}),
  z.object({action:z.literal('createCredential'),name:z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u),profiles:credentialProfiles.optional()}),
  z.object({action:z.literal('setCredentialProfiles'),credentialId:z.uuid(),profiles:credentialProfiles}),
  z.object({action:z.literal('disableCredential'),credentialId:z.uuid()}),
  z.object({action:z.enum(['shareDatabase','unshareDatabase','loadPolicies']),profile:z.uuid()}),
  z.object({action:z.literal('writePolicy'),target:z.string(),table:accessTable,confirm:z.boolean()}),
  z.object({action:z.enum(['approveUpdate','denyUpdate']),id:z.uuid(),revision:z.number().int().positive()}),
  z.object({action:z.literal('approveScript'),id:z.uuid(),revision:z.number().int().positive()}),
  z.object({action:z.literal('denyScript'),id:z.uuid()}),
  z.object({action:z.literal('stopScript'),id:z.uuid()}),
  z.object({action:z.literal('start'),profiles:z.array(z.uuid())}),
  z.object({action:z.literal('previewAccountScope'),target:z.union([
    z.object({profile:z.uuid(),identity:z.string()}).strict(),z.object({grant:z.uuid()}).strict()])}).strict(),
  z.object({action:z.literal('manualWritePolicy'),profile:z.uuid(),identity:z.string(),table:accessTable,oid:z.string(),confirm:z.boolean()}).strict(),
  z.object({action:z.literal('readonlyCatalog'),profile:z.uuid()}),
  z.object({action:z.literal('issueReviewedAccount'),profile:z.uuid(),identity:z.string(),purpose:z.string().trim().min(1).max(500),
    tables:z.array(savedUpdateTable).min(1).max(32),
    minutes:z.union([z.literal(15),z.literal(60)])}).strict(),
  z.object({action:z.literal('issueSavedAccount'),profile:z.uuid(),identity:z.string(),purpose:z.string().trim().min(1).max(500),
    minutes:z.union([z.literal(15),z.literal(60)])}).strict(),
  z.object({action:z.literal('issueReadonly'),profile:z.uuid(),identity:z.string(),purpose:z.string().trim().min(1).max(500),
    tables:z.array(accessTable.extend({oid:z.string(),mode:z.enum(['read','propose_update']).optional(),columns:z.array(identifier).min(1).max(1600).optional()})).min(1).max(32),
    minutes:z.union([z.literal(15),z.literal(60)])}),
  z.object({action:z.literal('renewReadonly'),id:z.uuid(),minutes:z.union([z.literal(15),z.literal(60)])}),
  z.object({action:z.literal('approveUpdateScope'),id:z.uuid(),tables:z.array(savedUpdateTable).min(1).max(32),minutes:z.union([z.literal(15),z.literal(60)])}).strict(),
  z.object({action:z.literal('approveAccount'),id:z.uuid(),minutes:z.union([z.literal(15),z.literal(60)])}),
  z.object({action:z.literal('approveExtension'),id:z.uuid(),extension:z.uuid(),tables:z.array(tablePermission).min(1).max(32)}),
  z.object({action:z.literal('denyExtension'),id:z.uuid(),extension:z.uuid()}),
  z.object({action:z.literal('approve'),id:z.uuid(),tables:z.array(tablePermission).min(1).max(32),minutes:z.union([z.literal(15),z.literal(60)])}),
  z.object({action:z.enum(['deny','revoke','history','sessions','cleanup','copyReadonlyUri','copyReviewedUri']),id:z.uuid()}),
  z.object({action:z.literal('cancelClientQuery'),id:z.uuid(),clientId:z.uuid(),executionId:z.uuid()}),
  z.object({action:z.literal('result'),id:z.number().int().positive(),offset:z.number().int().nonnegative().optional()}),
]);
export type AccessAction=z.infer<typeof accessActions>;
export interface McpConnectionState {
  profile:string;connection:string;database:string;destination:string;target?:string;
  policies:{table:AccessTable;columns?:string[];confirm:boolean}[];
}
export type AccessReply=
  | {kind:'clientSetup';preview:McpClientSetupPreview}
  | {kind:'accessState';credentials:(McpCredential & {enabled:boolean;profiles:string[]|null})[];rememberMcp:boolean;restoreError?:string;shared:string[];endpoints:McpConnectionState[];endpoint?:string;connection?:string;database?:string;target?:string;updateNotice?:{message:string;failed:boolean};policies:McpConnectionState['policies'];scripts:ScriptRunCard[];updates:UpdateProposal[];grants:AccessGrant[]}
  | {kind:'accountScope';relations:{schema:string;name:string;kind:'r'|'p'|'v'|'m'|'f';columnNames:string[]}[]}
  | {kind:'readonlyCatalog';account?:string;accountUpdateTables:{schema:string;name:string;oid:string;columnNames:string[];reviewable:boolean}[];identity:string;connection:string;database:string;destination:string;tables:{schema:string;name:string;oid:string;columnNames:string[];reviewable?:boolean;canUpdate?:boolean}[]}
  | {kind:'accessSessions';sessions:AccessClientSession[]}
  | {kind:'clientQueryCancellation';status:'requested'|'finished'}
  | {kind:'accessHistory';entries:AccessAudit[];scripts:ScriptRunAudit[]}
  | {kind:'accessResult';result:AccessResult};
