import {accessActions,type AccessReply} from './database-access';
import {sandboxActions,type SandboxReply} from './database-sandbox';
import {z} from 'zod';
import {sshHostSchema} from './ssh';
import {taskIdSchema} from './result';

const text=z.string().min(1).max(256).refine(value=>!value.includes('\0'));
export const databaseProfile=z.object({
  projectId:taskIdSchema.optional(),
  managedSandboxId:z.uuid().optional(),
  id:z.uuid(),name:text,host:z.string().max(255).regex(/^[a-zA-Z0-9_.:-]+$/),port:z.number().int().min(1).max(65535),
  database:text,user:text,schema:text.optional(),aiReadonlyAccount:z.boolean().optional(),tls:z.union([z.boolean(),z.enum(['allow','prefer','require','verify-ca'])]),ssh:sshHostSchema.optional(),
});
export type DatabaseProfile=z.infer<typeof databaseProfile>;
const secret=z.string().max(8192).optional();
const filterValue=z.string().max(65536).refine(value=>!value.includes('\0'));
const recordIdentity = { schema: text, table: text, keys: z.array(z.object({ column: text, value: filterValue })).min(1).max(32) };
export const databaseRecordLink = z.strictObject({ profileId: z.uuid(), ...recordIdentity });
export type DatabaseRecordLink = z.infer<typeof databaseRecordLink>;
const tableFilter=z.discriminatedUnion('op',[
  z.object({column:text,op:z.enum(['equals','contains']),value:filterValue}),
  z.object({column:text,op:z.literal('isNull')}),
]);
const tableSort=z.object({column:text,direction:z.enum(['asc','desc'])});
export type TableFilter=z.infer<typeof tableFilter>;
export type TableSort=z.infer<typeof tableSort>;
const sqlRun={session:z.uuid(),run:z.uuid(),sql:z.string().max(262144).refine(value=>!!value.trim() && !value.includes('\0'))};
export const dbRequest=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('list')}),
  z.object({kind:z.literal('agentAccess'),operation:accessActions}),
  z.object({kind:z.literal('sandbox'),operation:sandboxActions}),
  z.object({kind:z.literal('exportCsv'),name:z.string().max(80),columns:z.array(z.string()),rows:z.array(z.array(z.string().nullable())).max(500)}),
  z.object({kind:z.literal('exportFullCsv'),...sqlRun,name:z.string().max(80)}),
  z.object({kind:z.enum(['save','test']),profile:databaseProfile,password:secret}),
  z.object({kind:z.literal('open'),id:z.uuid(),session:z.uuid()}),
  z.object({kind:z.literal('close'),session:z.uuid()}),
  z.object({kind:z.literal('sql'),...sqlRun,limit:z.union([z.literal(10),z.literal(50),z.literal(100),z.literal(500)])}),
  z.object({kind:z.literal('explain'),...sqlRun,values:z.array(filterValue).optional()}),
  z.object({kind:z.literal('sqlHistory'),session:z.uuid(),search:z.string().max(1024),from:z.number().int().optional(),
    until:z.number().int().optional(),page:z.number().int().nonnegative()}),
  z.object({kind:z.literal('cancelSql'),session:z.uuid(),run:z.uuid()}),
  z.object({kind:z.literal('observation'),session:z.uuid(),action:z.enum(['status','start','end'])}),
  z.object({kind:z.literal('statementStats'),session:z.uuid(),order:z.enum(['total','mean','calls']),search:z.string().max(256).optional(),mine:z.boolean().optional()}),
  z.object({kind:z.literal('cachedSchemas'),id:z.uuid()}),
  z.object({kind:z.literal('schema'),session:z.uuid(),schema:text,known:z.string().optional(),force:z.boolean().optional()}),
  z.object({kind:z.literal('tableSpace'),session:z.uuid()}),
  z.object({kind:z.literal('indexSpace'),session:z.uuid(),tableOid:z.number().int().positive().max(4294967295)}),
  z.object({kind:z.literal('activity'),session:z.uuid()}),
  z.object({kind:z.literal('record'),session:z.uuid(),...recordIdentity}),
  z.object({kind:z.literal('table'),session:z.uuid(),schema:text,table:text,page:z.number().int().min(0).max(10000000),filter:tableFilter.optional(),sort:tableSort.optional()}),
]);
export type DbRequest=z.infer<typeof dbRequest>;
export const dbPageSize=10;
export const databaseSessionPasswordRequired='连接已保存，请输入数据库密码以重新连接。';
export interface DbColumn {name:string;type:string;nullable:boolean;primary:boolean}
const foreignKey=z.object({name:z.string(),schema:z.string(),table:z.string(),
  columns:z.array(z.object({source:z.string(),target:z.string()})).min(1)});
export type ForeignKey=z.infer<typeof foreignKey>;
const namedDefinition=z.object({name:z.string(),definition:z.string()});
export type NamedDefinition=z.infer<typeof namedDefinition>;
export const schemaSnapshot=z.object({
  schema:z.string(),version:z.string(),updated:z.number(),
  tables:z.array(z.object({name:z.string(),ddl:z.string(),indexes:z.array(z.union([namedDefinition,z.string()])),
    constraints:z.array(namedDefinition).optional(),foreignKeys:z.array(foreignKey).default([]),
    columns:z.array(z.object({name:z.string(),type:z.string(),nullable:z.boolean(),primary:z.boolean(),definition:z.string().optional()}))})),
});
export type SchemaSnapshot=z.infer<typeof schemaSnapshot>;
export type TableDefinition=SchemaSnapshot['tables'][number];
export interface TableSpace {oid:number;schema:string;name:string;data:string;indexes:string;total:string}
export interface IndexSpace extends NamedDefinition {bytes:string}
export interface DbActivity {
  pid:number;application:string;state:string|null;seconds:number|null;
  waitType:string|null;waitEvent:string|null;blockers:number[];sql:string|null;
}
export type StatementOrder='total'|'mean'|'calls';
export interface StatementStat {role:string;sql:string|null;calls:string;total:number;mean:number}
export interface PlanStep {depth:number;type:string;relation?:string;schema?:string;index?:string;rows?:number}
export interface SqlHistoryEntry {id:number;sql:string;started:number;elapsed:number;status:'success'|'failed'|'cancelled'}
export type DbReply = AccessReply | SandboxReply
  | {kind:'csvExport';saved:boolean}
  | {kind:'fullCsv';rows:number;historyWarning?:string}
  | {kind:'sqlHistory';entries:SqlHistoryEntry[];more:boolean}
  | {kind:'schema';snapshot:SchemaSnapshot}
  | {kind:'cachedSchemas';items:SchemaSnapshot[]}
  | {kind:'planParameters';types:string[]}
  | {kind:'plan';steps:PlanStep[]}
  | {kind:'observation';started?:number;ended?:number;rows:StatementStat[];unavailable?:string}
  | {kind:'statementStats';rows:StatementStat[];unavailable?:string}
  | {kind:'tableSpace';tables:TableSpace[]}
  | {kind:'indexSpace';indexes:IndexSpace[]}
  | {kind:'activity';sessions:DbActivity[]}
  | {kind:'profiles';profiles:DatabaseProfile[];passwordForThisRun?:boolean}
  | {kind:'catalog';database:string;schemas:string[];tables:{schema:string;name:string}[]}
  | {kind:'data';columns:DbColumn[];rows:(string|null)[][];more:boolean}
  | {kind:'sql';command?:string;rowCount?:number;historyWarning?:string;sizeLimited?:boolean;columns:string[];rows:(string|null)[][];more:boolean}
  | {kind:'cancelled';historyWarning?:string}
  | {kind:'ok'};
export interface DatabaseClient {
  request(request:DbRequest):Promise<DbReply>;
  onAccessChanged(handler:(requestId?:string)=>void):()=>void;
  onDisconnect(handler:(session:string)=>void):()=>void;
}
