import {z} from 'zod';

const identifier=z.string().min(1).max(256).refine(s=>!s.includes('\0'));
export const accessTable=z.object({schema:identifier,name:identifier}).strict();
export type AccessTable=z.infer<typeof accessTable>;
export const tableKey=(t:AccessTable)=>JSON.stringify([t.schema,t.name]);
export type AccessStatus='pending'|'active'|'denied'|'revoked'|'expired';
export interface AccessGrant {
  id:string;purpose:string;connection:string;profileId:string;destination:string;database:string;requested:AccessTable[];approved:AccessTable[];
  role?:string;roleState?:'cleanupPending'|'ready'|'removed';roleError?:string;roleTarget?:string;
  status:AccessStatus;created:number;decided?:number;expires?:number;ended?:number;
}
export type AccessParam=string|number|boolean|null;
export interface AccessAudit {operation?:'describe'|'query';executedSql?:string;id:number;role?:string;outcome:'blocked'|'failed'|'success';started:number;elapsed:number;sql:string;params:AccessParam[];rows:number;error?:string}
export interface AccessResult {columns:string[];rows:(string|null)[][];more:boolean}
export const accessActions=z.discriminatedUnion('action',[
  z.object({action:z.enum(['state','stop','copyConfig'])}),
  z.object({action:z.literal('start'),profile:z.uuid()}),
  z.object({action:z.literal('approve'),id:z.uuid(),tables:z.array(accessTable).min(1).max(32),minutes:z.union([z.literal(15),z.literal(60)])}),
  z.object({action:z.enum(['deny','revoke','history','cleanup']),id:z.uuid()}),
  z.object({action:z.literal('result'),id:z.number().int().positive()}),
]);
export type AccessAction=z.infer<typeof accessActions>;
export type AccessReply=
  | {kind:'accessState';endpoint?:string;connection?:string;database?:string;grants:AccessGrant[]}
  | {kind:'accessHistory';entries:AccessAudit[]}
  | {kind:'accessResult';result:AccessResult};
