import {dirname} from 'node:path';
import {setupMcpClient} from './mcp-client-setup';
import {databaseProjectRules} from './database-project-rules';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import Cursor from 'pg-cursor';
import type {WireParameters} from './database-access-parameters';
import type {WireStream} from './database-access-stream';
import {clipboard} from 'electron';
import {Client,escapeIdentifier,type ClientConfig,type FieldDef} from 'pg';
import {defaultMcpCredentialId,type McpCredential,tableKey,type McpConnectionState,type AccessAction,type AccessAudit,type AccessSessionIdentity,type ScriptRun,type ScriptReview,type AccessGrant,type AccessExtension,type ApprovedTable,type SavedUpdateTable,type RequestedTable,type AccessReply,type AccessResult,type AccessTable,type AccessParam,type UpdateFields,type UpdateProposal} from '../contracts/database-access';
import {runDatabaseScript,scriptSnapshot} from './database-access-script';
import {listenReadonlyPostgres,type ClientSessions} from './database-access-wire';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {listenDatabaseMcp,registerDatabaseTools,type McpDirectory,type RecoverableGrant,type AccessTools,type SharedDatabase,type SandboxMcpTools} from './database-access-mcp';
import {grantAccessTables,removeAccessRole,verifyColumnPrivileges,roleName,roleApplication} from './database-access-role';
import {compileAccessSelect} from './database-access-select';
import {accessCatalog,psqlCatalogQuery} from './database-access-catalog';
import {accountUpdateCatalog,parseReviewedUpdate,inspectUpdate,updateStatement,qualifiedTable} from './database-access-update';
import {AccessStore} from './database-access-store';
import {readSqlPreview} from './database-sql';

export interface AccessTarget {
  connection:string;identity:string;profileId:string;account?:string;destination:string;database:string;client:Client;config:ClientConfig;close():void;
}
interface Lease {decisions?:EventTarget;reviewedWire?:ReturnType<typeof listenReadonlyPostgres>;sessions:ClientSessions;wire?:ReturnType<typeof listenReadonlyPostgres>;provision?:Promise<void>;ending?:Promise<void>;grant:AccessGrant;timer:ReturnType<typeof setTimeout>;clients:Set<Client>}
interface WireRead {stream?:WireStream;disconnected?:boolean;pid?:number;cancelled:boolean;cancelSource?:'workbench';signalSent?:Promise<unknown>}
interface ScriptExecution {run:ScriptRun;review?:ScriptReview;controller:AbortController;backends:Set<number>;completion?:Promise<void>}
interface Endpoint {
  scope?:string;owner:number;session:string;profile:string;stopping?:Promise<void>;target?:AccessTarget;accountTables?:Awaited<ReturnType<typeof accountUpdateCatalog>>;tables:Map<string,{schema:string;name:string;oid:string;columnNames:string[]}>;
  scripts:Map<string,ScriptExecution>;updates:Map<string,UpdateProposal>;leases:Map<string,Lease>;tools?:AccessTools;ready?:Promise<AccessTools>;
}
function endpointKey(profile:string,scope?:string){return scope?scope+'/'+profile:profile;}
function approvedUpdates(tables:SavedUpdateTable[]):ApprovedTable[]{
  return tables.map(({schema,name,oid,columns})=>({schema,name,oid,mode:'propose_update',updateColumns:columns}));
}
function updateOid(ep:Endpoint,lease:Lease,table:AccessTable){
  return lease.grant.approved.find(t=>tableKey(t)===tableKey(table))?.oid??ep.tables.get(tableKey(table))?.oid;
}
function addsReadAccess(current:ApprovedTable,next:ApprovedTable){
  const existing=current.columns;
  return !!existing && (!next.columns || next.columns.some(c=>!existing.includes(c)));
}
function proposalStatus(u:UpdateProposal){
  const summaries:Record<UpdateProposal['status'],string>={
    pending:'本次修改提议等待逐条确认，尚未执行。',
    executing:'本次修改已获确认，正在等待数据库返回提交结果。',
    committed:'PostgreSQL 已提交本次更新。回读目标行后再报告核实的当前值。',
    closed:u.message==='用户拒绝'?'用户已取消本次修改，提议未执行。若需报告当前值可回读目标行。':u.message??'修改提议已关闭。',
  };
  return {status:u.status,revision:u.revision,message:u.message,summary:summaries[u.status]};
}

const policyIdentity=(target:AccessTarget)=>JSON.stringify([target.profileId,target.identity,target.database]);
const relationIdentity=(table:AccessTable,oid:string|undefined)=>JSON.stringify([table.schema,table.name,oid]);
async function readAccessCatalog(target:AccessTarget){
  return target.client.query<{schema:string;name:string;oid:string;columnNames:string[];canUpdate:boolean}>(`SELECT n.nspname AS schema,c.relname AS name,c.oid::text AS oid,
        has_any_column_privilege(c.oid,'UPDATE WITH GRANT OPTION') AS "canUpdate",
        ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped ORDER BY attnum) AS "columnNames"
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT') ORDER BY 1,2`);
}
interface ReadScope {approved:ApprovedTable[];tables:Endpoint['tables']}
type AccountRelation=Extract<AccessReply,{kind:'accountScope'}>['relations'][number];
async function readAccountRelations(target:AccessTarget){
  // Both preview and execution follow the account's current PostgreSQL ACLs.
  const {rows}=await target.client.query<AccountRelation & {oid:string;whole:boolean}>(`SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind,c.oid::text AS oid,
    has_table_privilege(c.oid,'SELECT') AS whole,ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid
      AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(c.oid,a.attnum,'SELECT') ORDER BY a.attnum) AS "columnNames"
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f')
      AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(n.oid,'USAGE')
      AND has_any_column_privilege(c.oid,'SELECT') ORDER BY 1,2`);
  return rows;
}
async function readScope(ep:Endpoint,lease:Lease):Promise<ReadScope>{
  if(lease.grant.readGrantId)throw new Error('此授权仅用于逐条更新，请用原只读授权查询。');
  if(!lease.grant.account)return {approved:lease.grant.approved,tables:ep.tables};
  const rows=await readAccountRelations(ep.target!);
  return {tables:new Map(rows.map(t=>[tableKey(t),t])),approved:rows.map(t=>({schema:t.schema,name:t.name,columns:t.whole?undefined:t.columnNames}))};
}
const pendingApprovalMs=15*60_000;
interface Gateway {
  owner:number;shared:Set<string>;listener?:Awaited<ReturnType<typeof listenDatabaseMcp>>;
}
export class DatabaseAccess {
  private gateway?:Gateway;
  private restoreError?:string;
  async restore(owner:number){
    try{
      const saved=this.store.mcpRestore();
      if(saved?.running && !this.gateway)await this.start(owner,saved.profiles);
    }catch(e){
      this.restoreError='恢复本地 MCP 失败：'+(e instanceof Error?e.message:String(e));
      this.changed();
    }
  }
  private rememberRunning(gateway:Gateway,running:boolean){
    if(this.store.mcpRestore())this.store.rememberMcp({running,profiles:[...gateway.shared]});
  }
  private manual=new Map<string,Endpoint>();
  private mcp=new Map<string,Endpoint>();
  private live(ep:Endpoint){return !ep.stopping && (this.mcp.get(endpointKey(ep.profile,ep.scope))===ep || this.manual.get(ep.session)===ep);}
  private wireUpdateSignals=new WeakMap<UpdateProposal,AbortSignal>();
  private updateWaiters=new Map<string,()=>void>();
  private endpoints(){return [...this.mcp.values(),...this.manual.values()];}
  private grantEndpoint(id:string){return this.manual.get(id)??[...this.mcp.values()].find(ep=>ep.leases.has(id));}
  private store:AccessStore;
  private sandboxToolsFactory?:(owner:()=>number,check:()=>void,visibleProfiles:(credential:McpCredential)=>string[]|Promise<string[]>,permits:(credential:McpCredential,id:string)=>boolean,scope?:string)=>SandboxMcpTools;
  constructor(private file:string,private open:(owner:number,profile:string,session:string)=>Promise<AccessTarget>,private changed:(requestOwner?:number,requestId?:string)=>void,private metadata:(id:string)=>Promise<SharedDatabase>,private projectDirectory?:(id:string)=>Promise<string|undefined>, grantsChanged?:()=>void){
    this.store=new AccessStore(file,grantsChanged);
  }
  setSandboxTools(factory:(owner:()=>number,check:()=>void,visibleProfiles:(credential:McpCredential)=>string[]|Promise<string[]>,permits:(credential:McpCredential,id:string)=>boolean,scope?:string)=>SandboxMcpTools){
    this.sandboxToolsFactory=factory;
  }
  grantTableRows(){return this.store.list();}
  grantTableStats(){return this.store.grantTableStats();}
  pendingApprovals(){
    return this.endpoints().flatMap(ep=>{
      if(!ep.target)return [];
      const target={owner:ep.owner,connection:ep.target.connection,database:ep.target.database};
      const grants=[...ep.leases.values()].filter(l=>l.grant.status==='pending' && !l.provision)
        .map(l=>({...target,id:l.grant.id,revision:0,title:'数据库任务授权待审批'}));
      const updates=[...ep.updates.values()].filter(u=>u.status==='pending').map(u=>({...target,id:u.id,revision:u.revision,title:'数据库更新待审批'}));
      const extensions=[...ep.leases.values()].flatMap(l=>(l.grant.extensions??[]).filter(e=>e.status==='pending')
        .map(e=>({...target,id:e.id,revision:0,title:'数据库追加权限待审批'})));
      const scripts=[...ep.scripts.values()].filter(({run})=>run.status==='pending')
        .map(({run,review})=>({...target,id:run.id,revision:review!.revision,title:'数据库脚本待审批'}));
      return [...grants,...extensions,...updates,...scripts];
    });
  }
  private async closeManual(ep:Endpoint){
    const lease=ep.leases.get(ep.session);
    if(lease)await this.end(ep,lease,'revoked');
    else{this.manual.delete(ep.session);ep.target?.close();}
  }
  async profileChanged(id:string){
    const affected=[...this.mcp.values()].filter(ep=>ep.profile===id);
    const saved=this.store.mcpRestore();
    if(saved?.profiles.includes(id))this.store.rememberMcp({...saved,profiles:saved.profiles.filter(p=>p!==id)});
    if(this.gateway?.shared.delete(id))this.changed();
    await Promise.all([...affected.map(ep=>this.stop(ep)),
      ...[...this.manual.values()].filter(ep=>ep.profile===id && ep.leases.get(ep.session)?.grant.account).map(ep=>this.closeManual(ep))]);
  }
  async release(owner:number){
    if(this.gateway?.owner===owner)await this.stopGateway();
    await Promise.all(this.endpoints().filter(ep=>ep.owner===owner).map(ep=>this.closeEndpoint(ep)));
  }
  async shutdown(){await this.stopGateway();await Promise.all(this.endpoints().map(ep=>this.closeEndpoint(ep)));}
  disconnected(session:string){
    const ep=this.endpoints().find(e=>e.session===session);
    if(ep)void this.closeEndpoint(ep);
  }
  private closeEndpoint(ep:Endpoint){return this.manual.has(ep.session)?this.closeManual(ep):this.stop(ep);}
  private stop(ep:Endpoint){
    if(ep.stopping)return ep.stopping;
    const endings=[...ep.leases.values()].map(lease=>['active','pending'].includes(lease.grant.status)
      ? this.end(ep,lease,'revoked') : lease.ending);
    ep.stopping=Promise.all(endings).then(()=>{}).finally(()=>{
      this.mcp.delete(endpointKey(ep.profile,ep.scope));ep.target?.close();this.changed();
    });
    return ep.stopping;
  }
  private async clean(target:AccessTarget,grant:AccessGrant){
    try{await removeAccessRole(target.config,grant);grant.roleState='removed';delete grant.roleError;}
    catch(e){grant.roleState='cleanupPending';grant.roleError=e instanceof Error?e.message:String(e);}
    this.store.save(grant);this.changed();
  }
  private end(ep:Endpoint,lease:Lease,status:'revoked'|'released'|'denied'|'expired'){
    if(lease.ending)return lease.ending;
    clearTimeout(lease.timer);
    lease.grant.status=status;lease.grant.ended=Date.now();
    for(const e of lease.grant.extensions??[])if(e.status==='pending'){e.status='closed';e.decided=lease.grant.ended;}
    if(lease.grant.role)lease.grant.roleState='cleanupPending';
    this.store.save(lease.grant);lease.decisions?.dispatchEvent(new Event('decision'));
    for(const u of ep.updates.values())if(u.grantId===lease.grant.id && u.status==='pending')this.closeUpdate(u,'授权已结束');
    for(const entry of ep.scripts.values()){
      const {run,controller}=entry;
      if(run.grantId===lease.grant.id && (run.status==='pending'||run.status==='running')){
        run.status='cancelled';delete entry.review;this.store.saveScript(run);controller.abort();
      }
    }
    for(const client of lease.clients)void client.end().catch(()=>{});
    this.changed();
    lease.ending=(async()=>{
      await Promise.all([lease.wire,lease.reviewedWire].map(w=>w?.then(server=>server.close(),()=>{})));
      await lease.provision?.catch(()=>{});
      // Closing the client socket alone can leave a statement waiting on a server lock.
      if(ep.target && (lease.grant.role || lease.grant.account))await ep.target.client.query(
        'SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename=session_user AND application_name=$1',
        [roleApplication(lease.grant.id)]).catch(()=>{});
      if(this.manual.delete(ep.session))ep.target?.close();
    })();
    return lease.ending;
  }
  private availableProfiles(credential:McpCredential){
    return this.sharedProfiles(this.store.credentialProfiles(credential.id));
  }
  private sharedProfiles(allowed:string[]|null) {
    return [...(this.gateway?.shared??[])].filter(profile=>allowed===null || allowed.includes(profile));
  }
  private checkRequestProfile(credential:McpCredential,ep:Endpoint){
    if(ep.scope){
      if(credential.id!==ep.scope || !this.live(ep))throw new Error('该项目的数据库访问已停用。');
      return;
    }
    const profile=ep.profile;
    if(!this.availableProfiles(credential).includes(profile))throw new Error('此数据库不在该客户端可申请的范围内。');
  }
  private async pendingGrant(ep:Endpoint,credential:McpCredential,purpose:string,requested:RequestedTable[],account?:string,requestedUpdates?:SavedUpdateTable[],readGrantId?:string){
    const target=ep.target!;
    const metadata=await this.metadata(ep.profile);
    if(!this.live(ep))throw new Error('数据库连接已关闭。');
    this.checkRequestProfile(credential,ep);
    if(ep.scope && ep.scope!==metadata.projectId)throw new Error('连接已移出该项目。');
    const grant:AccessGrant={id:randomUUID(),credential,account,purpose,requested,requestedUpdates,readGrantId,approved:[],connection:metadata.name,
      projectId:metadata.projectId,projectName:metadata.projectName,
      profileId:target.profileId,destination:target.destination,database:target.database,created:Date.now(),status:'pending'};
    const lease:Lease={grant,clients:new Set(),sessions:new Map(),timer:setTimeout(()=>void this.end(ep,lease,'expired'),pendingApprovalMs)};
    ep.leases.set(grant.id,lease);
    if(ep.scope && account && account===target.account && !requestedUpdates && !requested.length){
      grant.projectReadonly=true;
      this.approveAccount(ep,lease,15);
    }else{
      this.store.save(grant);
      this.changed(ep.owner,grant.id);
    }
    return grant;
  }
  private async validateUpdateScope(target:AccessTarget,tables:(AccessTable & {oid?:string;columns:string[]})[]){
    if(!target.config.user)throw new Error('找不到此连接的数据库账号。');
    const catalog=await accountUpdateCatalog(target.client);
    const seen=new Set<string>();
    return tables.map(t=>{
      const key=tableKey(t),relation=catalog.find(r=>tableKey(r)===key);
      if(!relation || (t.oid!==undefined && relation.oid!==t.oid) || seen.has(key) ||
        !this.store.allows(policyIdentity(target),relationIdentity(t,relation.oid)) || t.columns.some(c=>!relation.columnNames.includes(c)))
        throw new Error('申请的表或字段不可更新，请核对账号权限和表写入策略。');
      seen.add(key);
      return {schema:t.schema,name:t.name,oid:relation.oid,columns:[...new Set(t.columns)]};
    });
  }
  private async stopGateway(){
    const gateway=this.gateway;
    if(!gateway)return;
    this.gateway=undefined;
    gateway.listener?.close();
    await Promise.all([...this.mcp.values()].filter(ep=>!ep.scope).map(ep=>this.stop(ep)));
    this.changed();
  }
  private async start(owner:number,profiles:string[]){
    if(this.gateway)throw new Error('本地 MCP 已启用。');
    const gateway:Gateway={owner,shared:new Set()};this.gateway=gateway;
    const check=()=>{if(this.gateway!==gateway)throw new Error('本地 MCP 已停止。');};
    try{
      for(const id of new Set(profiles)){await this.metadata(id);gateway.shared.add(id);}
      check();
      const saved=this.store.mcpConfig();
      gateway.listener=await listenDatabaseMcp({
        authenticate:token=>this.store.credentialForToken(token),
        ...this.toolDirectory(()=>gateway.owner,check,credential=>this.availableProfiles(credential),(credential,id)=>this.availableProfiles(credential).includes(id)),
      },saved?.port);
      check();
      if(!saved)this.store.saveMcpPort(gateway.listener.port);
      this.rememberRunning(gateway,true);this.restoreError=undefined;
      this.changed();
    }catch(e){
      gateway.listener?.close();if(this.gateway===gateway)this.gateway=undefined;
      throw e;
    }
  }
  private toolDirectory(owner:()=>number,check:()=>void,visibleProfiles:(credential:McpCredential)=>string[]|Promise<string[]>,
    permits:(credential:McpCredential,id:string)=>boolean,scope?:string):Omit<McpDirectory,'authenticate'>{
    const task=(credential:McpCredential,id:string)=>{
      check();
      const ep=this.grantEndpoint(id);
      if(!ep?.tools || !this.live(ep) || ep.scope!==scope || !permits(credential,ep.profile) || ep.leases.get(id)?.grant.credential?.id!==credential.id)throw new Error('未知的访问申请。');
      return ep;
    };
    return {
        list:async credential=>{
          check();
          const ids=await visibleProfiles(credential);
          const rows=await Promise.all(ids.map(id=>this.metadata(id)));
          check();
          return rows.filter(row=>permits(credential,row.connectionId) && (!scope || row.projectId===scope));
        },
        recoverableGrants:(credential,status)=>{
          check();
          const grants:RecoverableGrant[]=[],now=Date.now();
          for(const ep of this.mcp.values()){
            if(!this.live(ep) || ep.scope!==scope || !permits(credential,ep.profile))continue;
            for(const {grant} of ep.leases.values()){
              if(grant.credential?.id!==credential.id || grant.status!==status)continue;
              const expires=status==='pending'?grant.created+pendingApprovalMs:grant.expires;
              if(!expires || expires<=now)continue;
              grants.push({id:grant.id,connectionId:ep.profile,name:grant.connection,projectName:grant.projectName,
                database:grant.database,purpose:grant.purpose,expires,created:grant.created});
            }
          }
          return grants.sort((a,b)=>b.created-a.created);
        },
        task:(credential,id)=>task(credential,id).tools!,
        resolve:async(credential,connectionId,id)=>{
          check();
          if(id){
            const ep=task(credential,id);
            if(connectionId && ep.profile!==connectionId)throw new Error('任务属于另一个数据库连接。');
            return ep.tools!;
          }
          const visible=await visibleProfiles(credential);
          check();
          if(!connectionId && visible.length===1)connectionId=visible[0];
          if(!connectionId)throw new Error('请通过 list_connections 选择目标数据库并传入 connectionId。');
          if(!visible.includes(connectionId))throw new Error('此数据库不在该客户端可申请的范围内。');
          return this.openTools(owner(),connectionId,scope);
        },
        ...(this.sandboxToolsFactory ? {sandboxes:this.sandboxToolsFactory(owner,check,visibleProfiles,permits,scope)} : {}),
    };
  }
  registerProject(server:McpServer,owner:()=>number,projectId:string,name:string,profiles:()=>Promise<string[]>,allowed:string[]|undefined,check:()=>void){
    registerDatabaseTools(server,this.toolDirectory(owner,check,profiles,(_,id)=>!allowed || allowed.includes(id),projectId),{id:projectId,name});
  }
  async restrictProject(projectId:string,keep:string[]=[]){
    await Promise.all([...this.mcp.values()].filter(ep=>ep.scope===projectId && !keep.includes(ep.profile)).map(ep=>this.stop(ep)));
  }
  private databaseTools(gateway:Gateway,profile:string){
    if(this.gateway!==gateway || !gateway.shared.has(profile))throw new Error('此数据库未开放 MCP 访问。');
    return this.openTools(gateway.owner,profile);
  }
  private openTools(owner:number,profile:string,scope?:string){
    const key=endpointKey(profile,scope);
    const current=this.mcp.get(key);
    if(current?.stopping)throw new Error('数据库正在断开，请稍后重试。');
    if(current?.ready)return current.ready;
    const ep:Endpoint={owner,scope,profile,session:randomUUID(),tables:new Map(),leases:new Map(),updates:new Map(),scripts:new Map()};
    this.mcp.set(key,ep);
    ep.ready=this.loadTools(ep);
    return ep.ready;
  }
  private async loadTools(ep:Endpoint):Promise<AccessTools>{
    const {owner,profile}=ep;
    const check=()=>{if(!this.live(ep))throw new Error('MCP 已停止。');};
    try{
      const target=await this.open(owner,profile,ep.session);
      ep.target=target;check();
      const tables=target.account?{rows:[]}:await readAccessCatalog(target);
      check();
      ep.accountTables=await accountUpdateCatalog(target.client);
      check();
      for(const row of tables.rows)ep.tables.set(tableKey(row),row);
      const lookup=(id:string)=>{check();const lease=ep.leases.get(id);if(!lease)throw new Error('未知的访问申请。');return lease;};
      function checkReadGrant(id?:string){
        if(!id)throw new Error('请先申请只读访问，再用获批的只读授权 id 申请更新字段。');
        const lease=lookup(id);
        if(lease.grant.account!==target.account || lease.grant.requestedUpdates)
          throw new Error('请使用此连接原有的只读授权 id。');
        return lease;
      }
      ep.tools={
        account:target.account,
        catalog:async(table,id,updates)=>{check();
          if(updates){
            if(target.account)this.requireActive(ep,checkReadGrant(id));
            else if(id)this.requireActive(ep,lookup(id));
            const rows=(await accountUpdateCatalog(target.client)).filter(t=>this.store.allows(policyIdentity(target),relationIdentity(t,t.oid)));
            check();
            return {connection:target.connection,database:target.database,tables:rows.filter(t=>!table || tableKey(table)===tableKey(t))
              .map(({schema,name,columnNames})=>({schema,name,columns:columnNames}))};
          }
          const lease=id?lookup(id):undefined;
          if(target.account && !lease)throw new Error('请先通过 request_access 说明用途，获批后查看账号可读范围。');
          if(lease)this.requireActive(ep,lease);
          const scope=lease?await readScope(ep,lease):{approved:tables.rows as ApprovedTable[],tables:ep.tables};
          if(lease)this.requireActive(ep,lease);
          if(table){
            const relation=scope.tables.get(tableKey(table)),permission=scope.approved.find(t=>tableKey(t)===tableKey(table));
            if(!relation || !permission)throw new Error('此表不在可见目录中。');
            return {...table,columns:permission.columns??relation.columnNames};
          }
          return {connection:target.connection,database:target.database,tables:scope.approved.map(({schema,name})=>({schema,name}))};},
        request:(credential,purpose,requested,id)=>{
          check();
          if(target.account && (id || requested.length))throw new Error('此连接按现有账号批准读取，请仅提交用途。');
          for(const table of requested){
            const relation=ep.tables.get(tableKey(table));
            if(!relation)throw new Error('所申请的表不在此连接目录中。');
            if(table.columns?.some(c=>!relation.columnNames.includes(c)))throw new Error('所申请的字段不在此表中。');
          }
          if(id){
            this.checkRequestProfile(credential,ep);
            const {grant}=lookup(id);
            if(grant.requestedUpdates)throw new Error('已有账号的更新连接不能追加角色权限。');
            if(grant.status!=='active'||Date.now()>=(grant.expires??0))throw new Error('任务授权已结束。');
            if(grant.extensions?.some(e=>e.status==='pending'))throw new Error('已有待审批的追加申请，请查看 access_status。');
            const tables=[...new Map(requested.map(t=>[tableKey(t),t])).values()];
            for(const table of tables){
              const current=grant.approved.find(t=>tableKey(t)===tableKey(table));
              if(!current)continue;
              const upgrade=table.mode==='propose_update' && current.mode!=='propose_update';
              if(!upgrade && !addsReadAccess(current,table))throw new Error('此表已拥有所申请的权限。');
              if(upgrade && !this.store.allows(this.policyTarget(ep),this.relation(ep,table)))throw new Error('此表禁止写入，当前读取权限仍然有效。');
            }
            const extension:AccessExtension={id:randomUUID(),evidence:purpose,requested:tables,approved:[],created:Date.now(),status:'pending'};
            (grant.extensions??=[]).push(extension);this.store.save(grant);this.changed(ep.owner,extension.id);
            return {id:grant.id,extension,approved:grant.approved};
          }
          return this.pendingGrant(ep,credential,purpose,[...new Map(requested.map(t=>[tableKey(t),{...t,mode:t.mode??'read'}])).values()],target.account);
        },
        requestUpdateConnection:async(credential,purpose,tables,id)=>{
          check();
          const read=target.account ? checkReadGrant(id) : undefined;
          if(read)this.requireActive(ep,read);
          const scope=await this.validateUpdateScope(target,tables);
          check();
          if(read)this.requireActive(ep,read);
          return this.pendingGrant(ep,credential,purpose,[],target.config.user,scope,read?.grant.id);
        },
        requestScript:async(id,cwd,script,args)=>{
          const lease=lookup(id);
          this.requireActive(ep,lease);
          const {source,...location}=await scriptSnapshot(cwd,script,args);
          this.requireActive(ep,lease);
          const run:ScriptRun={id:randomUUID(),grantId:id,...location,args,status:'pending',created:Date.now()};
          this.store.saveScript(run);
          ep.scripts.set(run.id,{run,review:{source,revision:1},controller:new AbortController(),backends:new Set()});
          this.changed(ep.owner,run.id);
          return {run:run.id,status:run.status};
        },
        scriptStatus:(id,runId)=>{
          lookup(id);
          const entry=ep.scripts.get(runId);
          if(entry?.run.grantId!==id)throw new Error('本任务没有此脚本申请。');
          return entry.run.status==='stopped'?{...entry.run,summary:'用户已停止此次脚本运行。'}:entry.run;
        },
        scriptEvidence:(id,runId,query,offset)=>{
          this.requireActive(ep,lookup(id));
          const run=ep.scripts.get(runId)?.run;
          if(run?.grantId!==id)throw new Error('本任务没有此脚本申请。');
          if(!['stopped','finished','failed'].includes(run.status))throw new Error('只能查看已结束运行的脚本结果。');
          return {status:run.status,...this.store.scriptEvidence(id,runId,query,offset)};
        },
        queryEvidence:(id,queryRef,row)=>{
          this.requireActive(ep,lookup(id));
          return this.store.queryEvidence(id,queryRef,row);
        },
        connection:(id,reviewed)=>{
          const lease=lookup(id);
          if(reviewed && !lease.grant.requestedUpdates)throw new Error('请先通过 request_update_connection 申请字段范围。');
          return this.connectionUri(ep,lease,reviewed);
        },
        release:async id=>{
          const lease=lookup(id),grant=lease.grant;
          if(grant.status==='released')await lease.ending;
          else{
            this.requireActive(ep,lease);
            await this.end(ep,lease,'released');
          }
          return {id,status:grant.status,ended:grant.ended,credential:grant.credential};
        },
        status:async(id,waitSeconds,signal)=>{
          const lease=lookup(id),grant=lease.grant;
          if(waitSeconds && (grant.status==='pending' || grant.extensions?.some(e=>e.status==='pending'))){
            const timeout=AbortSignal.timeout(waitSeconds*1000);
            lease.decisions??=new EventTarget();
            try{await once(lease.decisions,'decision',{signal:AbortSignal.any([signal,timeout])});}
            catch(e){if(signal.aborted || !timeout.aborted)throw e;}
          }
          if(grant.requestedUpdates && grant.status==='active')return {...grant,scopeSummary:'用此授权 id 调用 propose_update 提交单行修改，或用 get_reviewed_connection 领取临时连接。每条修改仍须单独确认。'};
          if(grant.account && grant.status==='active')return {...grant,scopeSummary:'按账号已有读取权限访问。需要改记录时，用此 id 调用 request_update_connection 单独申请表和字段，再用新授权逐条提交修改。'};
          if(grant.status==='active' && grant.approved.some(t=>t.mode==='propose_update')){
            return {...grant,scopeSummary:'仅获得提议资格。向用户说明：现在可以提交修改建议供你确认。此次授权本身没有改动数据，每条修改仍须单独确认。'};
          }
          return grant;
        },
        propose:(id,table,key,changes)=>this.propose(ep,lookup(id),table,key,changes),
        updateStatus:(id,proposal)=>{lookup(id);const u=ep.updates.get(proposal);if(u?.grantId!==id)throw new Error('未知的修改申请。');return proposalStatus(u);},
        describe:async(id,table)=>{
          const lease=lookup(id);
          this.requireActive(ep,lease);
          const scope=await readScope(ep,lease),catalog=accessCatalog(scope.approved,scope.tables);
          return this.execute(ep,lease,catalog.describe,[scope.tables.get(tableKey(table))?.oid??'0'],1600,[table],'describe',undefined,scope);
        },
        query:(id,sql,params,limit)=>this.execute(ep,lookup(id),sql,params,limit,[],'query'),
        read:(id,table,limit,filter)=>this.read(ep,lookup(id),table,limit,filter),
      };
      check();this.changed();return ep.tools;
    }catch(e){if(this.live(ep))await this.stop(ep);else ep.target?.close();throw e;}
  }
  private scheduleExpiry(ep:Endpoint,lease:Lease){
    clearTimeout(lease.timer);
    lease.timer=setTimeout(()=>void this.end(ep,lease,'expired'),Math.max(0,lease.grant.expires!-Date.now()));
  }
  private async approveReadScope(ep:Endpoint,lease:Lease,approved:ApprovedTable[],minutes:number){
    this.validateApproval(ep,lease.grant.requested,approved);
    const decided=Date.now(),expires=decided+minutes*60000;
    if(!ep?.target || lease.provision)throw new Error('此申请正在处理。');
    const grant=lease.grant,target=ep.target;
    const tables=approved.map(t=>({...t,oid:ep.tables.get(tableKey(t))!.oid}));
    grant.role=roleName(grant.id);grant.roleTarget=target.identity;grant.roleState='cleanupPending';
    this.store.save(grant);
    lease.provision=grantAccessTables(target.config,grant.id,tables);
    try{await lease.provision;}
    catch(e){
      // Uncertain outcomes remain visible for manual cleanup.
      const role=await target.client.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=$1',[grant.role]).catch(()=>undefined);
      if(role?.rowCount===0){
        delete grant.role;delete grant.roleTarget;delete grant.roleState;this.store.save(grant);
      }
      throw new Error('无法签发只读角色。连接账号需要 CREATEROLE、Schema USAGE 和所选表 SELECT 的转授权能力。'
        +(e instanceof Error?e.message:String(e)));
    }finally{lease.provision=undefined;}
    if(!this.live(ep) || grant.status!=='pending')throw new Error('申请已结束。');
    delete grant.roleError;Object.assign(grant,{approved,status:'active',decided,expires,roleState:'ready'});
    this.store.save(grant);this.scheduleExpiry(ep,lease);this.changed();
    lease.decisions?.dispatchEvent(new Event('decision'));
  }
  private approveAccount(ep:Endpoint,lease:Lease,minutes:number){
    if(lease.grant.requestedUpdates || !lease.grant.account || lease.grant.account!==ep.target?.account)throw new Error('此连接未启用已有只读账号。');
    this.activateAccount(ep,lease,minutes);
  }
  private activateAccount(ep:Endpoint,lease:Lease,minutes:number){
    const decided=Date.now(),expires=decided+minutes*60000;
    this.store.save({...lease.grant,status:'active',decided,expires});
    Object.assign(lease.grant,{status:'active',decided,expires});
    this.scheduleExpiry(ep,lease);this.changed();
    lease.decisions?.dispatchEvent(new Event('decision'));
  }
  private async issueReadonly(owner:number,op:Extract<AccessAction,{action:'issueReadonly'|'issueSavedAccount'|'issueReviewedAccount'}>){
    const id=randomUUID();
    const ep:Endpoint={owner,profile:op.profile,session:id,tables:new Map(),leases:new Map(),updates:new Map(),scripts:new Map()};
    this.manual.set(id,ep);
    try{
      const target=ep.target=await this.open(owner,op.profile,id);
      if(target.identity!==op.identity)throw new Error('连接配置已变更，请重新选择范围。');
      const requested:RequestedTable[]=[];
      const approved:ApprovedTable[]=[];
      let account=target.account;
      if(op.action==='issueReviewedAccount'){
        if(target.account)throw new Error('请通过 MCP 从只读授权单独申请更新范围。');
        account=target.config.user;
        approved.push(...approvedUpdates(await this.validateUpdateScope(target,op.tables)));
      }else if(op.action==='issueReadonly'){
        const catalog=await readAccessCatalog(target);
        for(const t of catalog.rows)ep.tables.set(tableKey(t),t);
        for(const {oid,...table} of op.tables){
          const relation=ep.tables.get(tableKey(table));
          if(!relation || relation.oid!==oid || table.columns?.some(c=>!relation.columnNames.includes(c)))
            throw new Error('所选表或字段已变更，请重新选择范围。');
          if(table.mode==='propose_update' && (target.account || !catalog.rows.find(t=>t.oid===oid)?.canUpdate))throw new Error('已有只读账号不能签发更新连接。');
          requested.push({...table,mode:table.mode??'read'});
        }
      }else if(!target.account)throw new Error('此连接未启用已有只读账号。');
      const metadata=await this.metadata(op.profile);
      if(!this.live(ep))throw new Error('连接已关闭。');
      const grant:AccessGrant={id,projectId:metadata.projectId,projectName:metadata.projectName,source:'manual',purpose:op.purpose,requested,approved,connection:target.connection,
        account:op.action==='issueReadonly'?undefined:account,
        profileId:op.profile,destination:target.destination,database:target.database,created:Date.now(),status:'pending'};
      const lease:Lease={grant,clients:new Set(),sessions:new Map(),timer:setTimeout(()=>void this.end(ep,lease,'expired'),pendingApprovalMs)};
      ep.leases.set(id,lease);
      if(op.action==='issueReviewedAccount')this.activateAccount(ep,lease,op.minutes);
      else if(op.action==='issueSavedAccount')this.approveAccount(ep,lease,op.minutes);
      else await this.approveReadScope(ep,lease,requested,op.minutes);
      await this.connectionUri(ep,lease);
    }catch(e){
      await this.closeManual(ep);
      throw e;
    }
  }
  private validateApproval(ep:Endpoint|undefined,requested:RequestedTable[],approved:ApprovedTable[]){
    const allowed=new Map(requested.map(t=>[tableKey(t),t]));
    for(const table of approved){
      const wanted=allowed.get(tableKey(table));
      if(!wanted)throw new Error('只能批准申请中的表。');
      const available=ep?.tables.get(tableKey(table))?.columnNames??[];
      if((wanted.columns && !table.columns) || table.columns?.some(c=>!(wanted.columns??available).includes(c)))
        throw new Error('只能批准申请范围内的字段。');
      if(table.mode==='propose_update'){
        if(table.columns)throw new Error('按列授权只支持读取。');
        if(wanted.mode!==table.mode)throw new Error('不能扩大任务申请的操作权限。');
        if(!ep?.target || !this.store.allows(this.policyTarget(ep),this.relation(ep,table)))throw new Error('此表禁止写入，只能批准读取。');
      }
    }
  }
  private async decideExtension(ep:Endpoint|undefined,op:Extract<AccessAction,{action:'approveExtension'|'denyExtension'}>){
    const lease=ep?.leases.get(op.id),grant=lease?.grant;
    const extension=grant?.extensions?.find(e=>e.id===op.extension);
    if(!ep?.target||!lease||!grant||grant.status!=='active'||Date.now()>=(grant.expires??0)||extension?.status!=='pending'||lease.provision)
      throw new Error('追加申请已失效或正在处理。');
    if(op.action==='approveExtension'){
      this.validateApproval(ep,extension.requested,op.tables);
      const scopes=new Map(grant.approved.map(t=>[tableKey(t),t]));
      const previous=grant.approved.map(t=>({...t,oid:ep.tables.get(tableKey(t))!.oid}));
      const additions=[];
      for(const t of op.tables){
        const key=tableKey(t),current=scopes.get(key);
        const addRead=!current || addsReadAccess(current,t);
        const merged={...t};
        if(current){
          if(!addRead && !(t.mode==='propose_update' && current.mode!=='propose_update'))
            throw new Error('此表已拥有所申请的权限。');
          if(current.columns && t.columns)merged.columns=[...new Set([...current.columns,...t.columns])];
          else delete merged.columns;
          if(current.mode==='propose_update')merged.mode=current.mode;
        }
        scopes.set(key,merged);
        if(addRead)additions.push({...merged,oid:ep.tables.get(key)!.oid});
      }
      if(additions.length){
        lease.provision=grantAccessTables(ep.target.config,grant.id,additions,previous);
        try{await lease.provision;}finally{lease.provision=undefined;}
      }
      if(!this.live(ep)||grant.status!=='active'||Date.now()>=(grant.expires??0))throw new Error('任务授权已结束。');
      grant.initialApproved??=[...grant.approved];
      grant.approved=[...scopes.values()];
      extension.approved=op.tables;extension.status='approved';
    }else extension.status='denied';
    extension.decided=Date.now();this.store.save(grant);this.changed();
    lease.decisions?.dispatchEvent(new Event('decision'));
  }
  private policyTarget(ep:Endpoint){return policyIdentity(ep.target!);}
  private relation(ep:Endpoint,table:AccessTable){return relationIdentity(table,ep.tables.get(tableKey(table))?.oid);}
  private setWritePolicy(target:string,table:AccessTable,oid:string|undefined,confirm:boolean){
    const relation=relationIdentity(table,oid);
    this.store.policy(target,relation,confirm);
    if(!confirm)for(const ep of this.endpoints()){
      if(ep.target && this.policyTarget(ep)===target)
        for(const u of ep.updates.values())if(u.status==='pending' && relationIdentity(u.table,updateOid(ep,ep.leases.get(u.grantId)!,u.table))===relation)this.closeUpdate(u,'表已禁止写入');
    }
    this.changed();
  }
  private allowUpdate(ep:Endpoint,lease:Lease,table:AccessTable,changes:UpdateFields){
    const permission=lease.grant.approved.find(t=>tableKey(t)===tableKey(table));
    if(!this.live(ep) || lease.grant.status!=='active' || Date.now()>=(lease.grant.expires??0) || !permission)throw new Error('此表没有有效授权。');
    if(!this.store.allows(this.policyTarget(ep),relationIdentity(table,updateOid(ep,lease,table))))throw new Error('此表禁止写入。');
    if(permission.mode!=='propose_update')throw new Error('本任务对此表仅有读取权限。');
    if(lease.grant.account && (!permission.updateColumns || changes.some(c=>!permission.updateColumns!.includes(c.column))))
      throw Object.assign(new Error('此字段未获更新授权。'),{code:'42501'});
  }
  private logUpdate(u:UpdateProposal,decision:string,outcome:'blocked'|'failed'|'success',result?:AccessResult,started=Date.now()){
    this.store.add(u.grantId,{operation:'update',proposalId:u.id,comparison:u.before.length?u.changes.map((f,i)=>({column:f.column,before:u.before[i]??null,after:f.value})):undefined,decision,outcome,sql:u.clientSql??u.sql,params:u.clientParams??u.params,role:u.account??roleName(u.grantId),
      started,elapsed:Date.now()-started,session:u.client,executedSql:u.clientSql && result?u.sql:undefined,rows:result?.rows.length??0,error:result?undefined:decision},result);
  }
  private closeUpdate(u:UpdateProposal,message:string){
    u.status='closed';u.message=message;this.logUpdate(u,'未执行 · '+message,'blocked');this.updateWaiters.get(u.id)?.();
  }
  private async updateClient<T>(ep:Endpoint,lease:Lease,fn:(c:Client)=>Promise<T>){
    const c=new Client({...ep.target!.config,application_name:roleApplication(lease.grant.id),statement_timeout:10000,options:'-c search_path=pg_catalog'});
    lease.clients.add(c);c.on('error',()=>{});
    try{
      await c.connect();
      if(lease.grant.account && (await c.query('SELECT current_user AS role')).rows[0]?.role!==lease.grant.account)
        throw new Error('数据库角色与授权不符。');
      return await fn(c);
    }finally{lease.clients.delete(c);await c.end().catch(()=>{});}
  }
  private async propose(ep:Endpoint,lease:Lease,table:AccessTable,key:UpdateFields,changes:UpdateFields,wire?:{client:AccessSessionIdentity;clientSql:string;clientParams:(string|null)[];signal:AbortSignal}){
    const u:UpdateProposal={id:randomUUID(),grantId:lease.grant.id,table,key,changes,revision:1,status:'pending',
      account:lease.grant.account,client:wire?.client,clientSql:wire?.clientSql,clientParams:wire?.clientParams,before:[],version:'',sql:updateStatement(table,key,changes,!lease.grant.account),params:[...changes,...key].map(f=>f.value)};
    try{
      this.allowUpdate(ep,lease,table,changes);
      const row=await this.updateClient(ep,lease,async c=>{
        await c.query('BEGIN READ ONLY');
        if(!lease.grant.account)await c.query('SET LOCAL ROLE '+escapeIdentifier(roleName(lease.grant.id)));
        return inspectUpdate(c,table,updateOid(ep,lease,table)!,key,changes,false,!lease.grant.account);
      });
      this.allowUpdate(ep,lease,table,changes);
      wire?.signal.throwIfAborted();
      Object.assign(u,row);if(!lease.grant.account)u.params.push(row.version);
      if(wire)this.wireUpdateSignals.set(u,wire.signal);
      ep.updates.set(u.id,u);this.logUpdate(u,'等待审批','blocked');this.changed(ep.owner,u.id);
      return {proposal:u.id,...proposalStatus(u)};
    }catch(e){this.closeUpdate(u,e instanceof Error?e.message:String(e));throw e;}
  }
  private async decideUpdate(ep:Endpoint,id:string,revision:number,approve:boolean){
    const u=ep.updates.get(id);
    if(!u || u.status!=='pending' || u.revision!==revision)throw new Error('这版修改已处理或已过期。');
    if(!approve){this.closeUpdate(u,'用户拒绝');this.changed();return;}
    const lease=ep.leases.get(u.grantId)!;
    this.allowUpdate(ep,lease,u.table,u.changes);
    const checkApproval=()=>{
      if(this.wireUpdateSignals.get(u)?.aborted)throw new Error('客户端已取消更新。');
      this.allowUpdate(ep,lease,u.table,u.changes);
    };
    u.status='executing';this.logUpdate(u,'已批准 · 等待数据库确认','blocked');this.changed();
    const started=Date.now();
    let committing=false,rolledBack=false;
    try{
      await this.updateClient(ep,lease,async c=>{
        const role=escapeIdentifier(roleName(u.grantId)),name=qualifiedTable(u.table),cols=u.changes.map(f=>escapeIdentifier(f.column)).join(', ');
        await c.query('BEGIN READ WRITE');
        try{
          if(!lease.grant.account){
            await c.query('LOCK TABLE ONLY '+name+' IN ROW EXCLUSIVE MODE');
            await c.query('GRANT UPDATE ('+cols+') ON '+name+' TO '+role);
            await c.query('SET LOCAL ROLE '+role);
          }
          const row=await inspectUpdate(c,u.table,updateOid(ep,lease,u.table)!,u.key,u.changes,true,!lease.grant.account);
          checkApproval();
          if(row.version!==u.version || JSON.stringify(row.before)!==JSON.stringify(u.before)){
            await c.query('ROLLBACK');checkApproval();
            this.logUpdate(u,'未执行 · 原值已变化','blocked');
            Object.assign(u,row,{status:'pending',revision:u.revision+1,message:'原值已变化，请核对后重新批准。'});
            u.params=[...u.changes,...u.key].map(f=>f.value).concat(lease.grant.account?[]:[row.version]);this.changed(ep.owner,u.id);return;
          }
          const data=await c.query({text:u.sql,values:u.params,rowMode:'array'});
          if(data.rowCount!==1)throw new Error('目标记录已改变，更新未提交。');
          if(!lease.grant.account){await c.query('RESET ROLE');await c.query('REVOKE UPDATE ('+cols+') ON '+name+' FROM '+role);}
          checkApproval();committing=true;await c.query('COMMIT');
          u.status='committed';u.message='已提交';
          this.logUpdate(u,'已提交','success',{columns:u.changes.map(f=>f.column),rows:data.rows,more:false},started);
          this.updateWaiters.get(id)?.();
        }catch(e){
          if(!committing)rolledBack=await c.query('ROLLBACK').then(()=>true,()=>false);
          throw e;
        }
      });
    }catch(e){
      u.status='closed';u.message=(committing?'提交结果待核实':rolledBack?'已回滚':'未提交')+' · '+(e instanceof Error?e.message:String(e));
      this.logUpdate(u,u.message,'failed',undefined,started);
      this.updateWaiters.get(id)?.();
    }finally{this.changed();}
  }
  private async read(ep:Endpoint,lease:Lease,table:AccessTable,limit:number,filter?:{column:string;value:string}){
    const qualified=escapeIdentifier(table.schema)+'.'+escapeIdentifier(table.name);
    const values:(string|number)[]=[limit+1];
    let where='';
    if(filter){where=' WHERE r.'+escapeIdentifier(filter.column)+'::text = $2';values.push(filter.value);}
    this.requireActive(ep,lease);
    const readable=await readScope(ep,lease);
    const scope=readable.approved.find(t=>tableKey(t)===tableKey(table));
    const projection=scope?.columns?.map(c=>'r.'+escapeIdentifier(c)).join(', ')??'r.*';
    const sql='SELECT '+projection+' FROM '+qualified+' AS r'+where+' LIMIT $1';
    return this.execute(ep,lease,sql,values,limit,[table],undefined,undefined,readable);
  }
  private requireActive(ep:Endpoint,lease:Lease){
    if(lease.grant.status==='active' && Date.now()>=(lease.grant.expires??0))void this.end(ep,lease,'expired');
    if(!this.live(ep)||lease.grant.status!=='active')throw new Error('需要有效的任务授权。');
  }
  private readClient(ep:Endpoint,lease:Lease){
    const client=new Client({...ep.target!.config,application_name:roleApplication(lease.grant.id),statement_timeout:10000,options:'-c default_transaction_read_only=on -c search_path=pg_catalog'});
    lease.clients.add(client);client.on('error',()=>{});
    return client;
  }
  private releaseReadClient(lease:Lease,client:Client){
    lease.clients.delete(client);
    void client.end().catch(()=>{});
  }
  private async beginRead(client:Client,lease:Lease,statement:string){
    await client.connect();
    await client.query(statement);
    if(!lease.grant.account)await client.query('SET LOCAL ROLE '+escapeIdentifier(roleName(lease.grant.id)));
  }
  private async openReadonlyWire(ep:Endpoint,lease:Lease,script?:ScriptExecution,reviewed=false){
    const active=()=>!script?.controller.signal.aborted && this.live(ep) && lease.grant.status==='active' && Date.now()<(lease.grant.expires??0);
    const version=await ep.target!.client.query('SHOW server_version');
    return listenReadonlyPostgres(lease.grant.database,version.rows[0].server_version,lease.sessions,active,client=>{
      // Startup parameters are available once the wire handshake has completed.
      const identity=():AccessSessionIdentity=>({id:client.id,application:client.application,connected:client.connected});
      let pendingUpdate:AbortController|undefined;
      let transaction:Client|undefined;
      let currentRead:WireRead|undefined;
      const release=()=>{
        if(transaction)this.releaseReadClient(lease,transaction);
        transaction=undefined;
      };
      return {
        update:reviewed?async(sql,params)=>{
          let update:ReturnType<typeof parseReviewedUpdate>;
          try{
            if(transaction)throw new Error('审批更新需要在显式事务外执行。');
            update=parseReviewedUpdate(sql,params.updateValues(),lease.grant.approved);
          }catch(e){
            this.store.add(lease.grant.id,{session:identity(),operation:'update',sql,params:params.auditValues(),started:Date.now(),
              elapsed:0,rows:0,outcome:'blocked',error:e instanceof Error?e.message:String(e)});
            this.changed();throw e;
          }
          const {table,key,changes}=update;
          const controller=new AbortController();
          pendingUpdate=controller;client.executionId=randomUUID();
          let u:UpdateProposal|undefined;
          const cancel=()=>{
            if(u?.status==='pending'){this.closeUpdate(u,'客户端已取消');this.changed();}
          };
          try{
            const {proposal}=await this.propose(ep,lease,table,key,changes,{client:identity(),clientSql:sql,clientParams:params.auditValues(),signal:controller.signal});
            u=ep.updates.get(proposal)!;
            controller.signal.addEventListener('abort',cancel);
            if(controller.signal.aborted)cancel();
            if(u.status==='pending'||u.status==='executing')await new Promise<void>(resolve=>this.updateWaiters.set(proposal,resolve));
            if(u.status!=='committed')throw Object.assign(new Error(u.message??'更新未执行。'),{code:controller.signal.aborted?'57014':'42501'});
          }finally{
            if(u)this.updateWaiters.delete(u.id);
            controller.signal.removeEventListener('abort',cancel);pendingUpdate=undefined;delete client.executionId;
          }
        }:undefined,
        close:()=>{
          pendingUpdate?.abort();
          if(currentRead){currentRead.disconnected=true;currentRead.cancelled=true;currentRead.stream?.interrupt();}
          release();
        },
        cancel:async(source)=>{
          pendingUpdate?.abort();
          const read=currentRead;
          if(!read || read.cancelled)return;
          read.cancelled=true;
          read.cancelSource=source;
          read.stream?.interrupt();
          if(read.pid!==undefined){
            read.signalSent=ep.target!.client.query(
              'SELECT pg_catalog.pg_cancel_backend(pid) FROM pg_catalog.pg_stat_activity WHERE pid=$1 AND datname=current_database() AND usename=session_user AND application_name=$2',
              [read.pid,roleApplication(lease.grant.id)]);
            await read.signalSent;
          }
        },
        rejectAborted:(sql,params,fieldsOnly)=>{
          const error='事务已失败，请先 ROLLBACK。';
          this.store.add(lease.grant.id,{session:identity(),scriptRunId:script?.run.id,operation:fieldsOnly?'describe':'query',
            sql,params,started:Date.now(),elapsed:0,rows:0,outcome:'blocked',error});
          this.changed();
          throw Object.assign(new Error(error),{code:'25P02'});
        },
        control:async(command,sql)=>{
          const started=Date.now();
          const sentToDatabase=command.startsWith('BEGIN') || transaction!==undefined;
          try{
            if(!active())throw new Error('需要有效的任务授权。');
            if(command.startsWith('BEGIN')){
              transaction=this.readClient(ep,lease);
              await this.beginRead(transaction,lease,command);
            }else if(transaction){
              await transaction.query(command);
              release();
            }
            this.store.add(lease.grant.id,{session:identity(),operation:'transaction',scriptRunId:script?.run.id,sql,executedSql:sentToDatabase?command:undefined,params:[],started,elapsed:Date.now()-started,rows:0,outcome:'success',decision:command});
          }catch(e){
            release();
            this.store.add(lease.grant.id,{session:identity(),operation:'transaction',scriptRunId:script?.run.id,sql,params:[],started,elapsed:Date.now()-started,rows:0,outcome:'failed',error:e instanceof Error?e.message:String(e)});
            throw e;
          }finally{this.changed();}
        },
        query:async(sql,params,fieldsOnly,stream)=>{
          let fields:FieldDef[]=[];
          const read:WireRead={cancelled:false,stream};
          currentRead=read;
          client.executionId=randomUUID();
          try{
            const result=await this.execute(ep,lease,sql,params.auditValues(),100,[],'query',{bindings:params,session:identity(),transaction,fieldsOnly,script,read,onFields:value=>{fields=value;}});
            return {fields,rows:result.rows};
          }finally{
            delete client.executionId;
            currentRead=undefined;
            await read.signalSent?.catch(()=>{});
          }
        },
      };
    });
  }
  private async decideScript(owner:number,ep:Endpoint|undefined,op:Extract<AccessAction,{action:'approveScript'|'denyScript'}>){
    const entry=ep?.scripts.get(op.id);
    if(!ep || ep.owner!==owner || !entry?.review || entry.run.status!=='pending')throw new Error('此脚本申请已处理或已失效。');
    const {run,review}=entry;
    const lease=ep.leases.get(run.grantId)!;
    this.requireActive(ep,lease);
    if(op.action==='approveScript'){
      if(op.revision!==review.revision)throw new Error('脚本版本已更新，请查看最新差异。');
      const latest=await scriptSnapshot(run.cwd,run.script,run.args);
      this.requireActive(ep,lease);
      if(entry.review!==review || run.status!=='pending')throw new Error('此版本已处理或已失效。');
      if(latest.cwd!==run.cwd || latest.script!==run.script)throw new Error('脚本位置已改变，请重新申请。');
      if(latest.sourceHash!==run.sourceHash){
        entry.review={revision:review.revision+1,previousSource:review.source,source:latest.source};
        run.sourceHash=latest.sourceHash;
        this.store.saveScript(run);this.changed(owner,run.id);return;
      }
    }
    delete entry.review;
    const approved=op.action==='approveScript';
    run.decision=approved?'approved':'denied';
    run.status=approved?'running':'denied';
    this.store.saveScript(run);
    if(approved)entry.completion=this.executeScript(ep,lease,entry);
    this.changed();
  }
  private async executeScript(ep:Endpoint,lease:Lease,entry:ScriptExecution){
    const {run,controller:{signal}}=entry;
    try{
      const wire=await this.openReadonlyWire(ep,lease,entry);
      try{
        this.requireActive(ep,lease);
        const result=await runDatabaseScript(run,wire.uri,signal,()=>{
          run.started=Date.now();this.store.saveScript(run);
        });
        if(!signal.aborted)Object.assign(run,result,{status:result.exitCode===0?'finished':'failed'});
      }finally{wire.close();}
    }catch(error){
      if(!signal.aborted)Object.assign(run,{status:'failed',exitCode:null,stderr:error instanceof Error?error.message:'脚本未能运行。'});
    }finally{this.store.saveScript(run);this.changed();}
  }
  private async connectionUri(ep:Endpoint,lease:Lease,reviewed=false){
    const grant=lease.grant;
    this.requireActive(ep,lease);
    if(!reviewed && grant.readGrantId)throw new Error('请用原只读授权领取只读连接。');
    if(reviewed && ((ep.target?.account && !grant.readGrantId) || !grant.approved.some(t=>(!grant.account || !!t.updateColumns?.length) && t.mode==='propose_update' && this.store.allows(this.policyTarget(ep),relationIdentity(t,updateOid(ep,lease,t))))))
      throw new Error('此授权未启用逐条更新审批。');
    const key=reviewed?'reviewedWire':'wire';
    lease[key]??=this.openReadonlyWire(ep,lease,undefined,reviewed).catch(err=>{lease[key]=undefined;throw err;});
    const server=await lease[key];
    this.requireActive(ep,lease);
    return {uri:server.uri,expires:grant.expires,maxRows:100};
  }
  private async execute(ep:Endpoint,lease:Lease,sql:string,values:AccessParam[],limit:number,tables:AccessTable[],operation?:'describe'|'query',wire?:{bindings:WireParameters;session:AccessSessionIdentity;transaction?:Client;script?:ScriptExecution;read:WireRead;fieldsOnly:boolean;onFields:(fields:FieldDef[])=>void},scope?:ReadScope){
    let statement=sql;
    const started=Date.now();
    const authorize=()=>{
      if(lease.grant.status==='active' && Date.now()>=(lease.grant.expires??0))void this.end(ep,lease,'expired');
      if(wire?.script?.controller.signal.aborted)throw new Error('脚本运行已中断。');
      if(!this.live(ep) || lease.grant.status!=='active')
        throw new Error('没有此表的有效只读授权。');
      if(wire?.read.cancelled)throw new Error('客户端已取消查询。');
    };
    let client:Client|undefined;
    let submitted=false,actualRole:string|undefined,backend:number|undefined;
    let archive:number|undefined,delivered=0;
    const stream=wire?.read.stream;
    const summary=(outcome:AccessAudit['outcome'],error?:string):Omit<AccessAudit,'id'>=>({
      session:wire?.session,scriptRunId:wire?.script?.run.id,operation:wire?.fieldsOnly?'describe':operation,
      executedSql:submitted && statement!==sql?statement:undefined,role:actualRole,outcome,started,elapsed:Date.now()-started,
      sql,params:values,rows:delivered,error,
    });
    try{
      authorize();
      scope??=await readScope(ep,lease);
      if(tables.some(table=>!scope!.approved.some(t=>tableKey(t)===tableKey(table))))throw new Error('没有此表的有效只读授权。');
      if(operation==='query'){
        let catalog:ReturnType<typeof accessCatalog>|undefined;
        const metadata=()=>catalog??=accessCatalog(scope!.approved,scope!.tables);
        const native=wire && /pg_catalog\./i.test(sql)?psqlCatalogQuery(sql,metadata()):undefined;
        if(native)statement=native;
        else{
          const compiled=compileAccessSelect(sql,scope.approved,name=>metadata().info(name),wire?.bindings.types);
          statement=compiled.sql;tables=compiled.tables;
        }
        if(wire?.fieldsOnly)statement='SELECT * FROM ('+statement+') AS description LIMIT 0';
      }
      client=wire?.transaction??this.readClient(ep,lease);
      if(!wire?.transaction)await this.beginRead(client,lease,'BEGIN READ ONLY');
      authorize();
      const identity=(await client.query<{role:string;pid:number}>('SELECT current_user AS role, pg_backend_pid() AS pid')).rows[0]!;
      actualRole=identity.role;backend=identity.pid;wire?.script?.backends.add(backend);
      if(wire)wire.read.pid=backend;
      authorize();
      if(actualRole!==(lease.grant.account??lease.grant.role))throw new Error('数据库角色与授权不符。');
      if(!lease.grant.account)for(const table of tables){
        const qualified=escapeIdentifier(table.schema)+'.'+escapeIdentifier(table.name);
        const scope=lease.grant.approved.find(t=>tableKey(t)===tableKey(table))!;
        if(scope.columns){
          // A column-only role can acquire the query's relation lock with a zero-row projection.
          await client.query('SELECT '+escapeIdentifier(scope.columns[0]!)+' FROM '+qualified+' LIMIT 0');
          await verifyColumnPrivileges(client,ep.tables.get(tableKey(table))!.oid,scope.columns);
        }else await client.query('LOCK TABLE '+qualified+' IN ACCESS SHARE MODE');
        const identity=await client.query('SELECT to_regclass($1)::oid::text AS oid',[qualified]);
        if(identity.rows[0]?.oid!==ep.tables.get(tableKey(table))?.oid)throw new Error('表已更换，请重新启用 MCP 并申请权限。');
      }
      authorize();
      if(wire)values=await wire.bindings.textValues(client);
      authorize();submitted=true;
      if(stream && wire){
        const cursor=client.query(new Cursor<(string|null)[]>(statement,values,{rowMode:'array',types:{getTypeParser:()=>(value:string)=>value}}));
        let columns:string[]=[];
        for(;;){
          const size=await stream.batchSize();
          if(!size){
            wire.read.cancelled=true;
            // A suspended portal must release its locks even inside an explicit transaction.
            if(lease.grant.status==='active' && !wire.read.disconnected)await cursor.close();
          }
          authorize();
          const batch=await new Promise<{fields:FieldDef[];rows:(string|null)[][]}>((resolve,reject)=>{
            cursor.read(size,(err,rows,result)=>err?reject(err):resolve({fields:result.fields,rows}));
          });
          authorize();
          if(archive===undefined){
            columns=batch.fields.map(f=>f.name);
            archive=this.store.add(lease.grant.id,summary('running'),{columns,rows:[],total:0,more:true});
          }
          try{
            if(batch.rows.length)await this.store.append(archive,delivered,batch.rows);
            authorize();
            await stream.deliver(batch.fields,batch.rows);
            delivered+=batch.rows.length;
          }catch(error){await cursor.close().catch(()=>{});throw error;}
          if(batch.rows.length<size)break;
        }
        if(!wire.transaction)await client.query('COMMIT');
        authorize();
        this.store.finish(archive!,summary('success'));
        this.changed();
        return {columns,rows:[],more:false};
      }
      const data=await readSqlPreview(client,statement,limit,wire?.read??{cancelled:false},values,wire?.onFields);
      if(data.kind!=='sql')throw new Error('查询已取消。');
      if(!wire?.transaction)await client.query('COMMIT');
      authorize();
      const result:AccessResult={columns:data.columns,rows:data.rows,more:data.more};
      const queryRef=this.store.add(lease.grant.id,{session:wire?.session,scriptRunId:wire?.script?.run.id,operation:wire?.fieldsOnly?'describe':operation,executedSql:statement!==sql?statement:undefined,role:actualRole,outcome:'success',started,elapsed:Date.now()-started,sql,params:values,rows:data.rows.length},result);
      this.changed();return wire || operation==='describe'?result:{...result,queryRef};
    }catch(e){
      const ended=['revoked','released','expired'].includes(lease.grant.status);
      const cancelled=wire?.read.cancelled && !ended;
      let error=cancelled?(wire?.read.cancelSource==='workbench'?'工作台已取消查询。':'客户端已取消查询。'):client && ended?'授权已结束，查询已中断。':e instanceof Error?e.message:String(e);
      if(e instanceof Error && 'code' in e && e.code==='42501' && !ended && !cancelled){
        const allowed=(scope?.approved??lease.grant.approved).filter(t=>t.columns && tables.some(used=>tableKey(used)===tableKey(t)));
        if(allowed.length)error+='。本次可读字段：'+allowed.map(t=>t.schema+'.'+t.name+'（'+t.columns!.join('、')+'）').join('，');
      }
      const outcome=cancelled?'cancelled':submitted?'failed':'blocked';
      if(archive===undefined)this.store.add(lease.grant.id,summary(outcome,error));
      else this.store.finish(archive,summary(outcome,error));
      this.changed();
      if(cancelled)throw Object.assign(new Error(error),{code:'57014'});
      if(e instanceof Error && 'code' in e && e.code==='42501')throw Object.assign(new Error(error),{code:'42501'});
      throw new Error(error);
    }finally{
      if(backend!==undefined)wire?.script?.backends.delete(backend);
      if(client && !wire?.transaction)this.releaseReadClient(lease,client);
    }
  }
  async request(owner:number,op:AccessAction):Promise<AccessReply>{
    if(op.action==='sessions'){
      const ep=this.grantEndpoint(op.id);
      const sessions=ep?.leases.get(op.id)?.sessions;
      return {kind:'accessSessions',sessions:sessions?[...sessions.keys()]:[]};
    }
    if(op.action==='cancelClientQuery'){
      const ep=this.grantEndpoint(op.id);
      const lease=ep?.leases.get(op.id);
      if(ep && lease && lease.grant.status==='active'){
        if(ep.owner!==owner)throw new Error('请在签发授权的窗口中取消查询。');
        for(const [client,cancel] of lease.sessions){
          if(client.id===op.clientId && client.executionId===op.executionId){
            await cancel('workbench');
            return {kind:'clientQueryCancellation',status:'requested'};
          }
        }
      }
      return {kind:'clientQueryCancellation',status:'finished'};
    }
    if(op.action==='history')return {kind:'accessHistory',entries:this.store.history(op.id),scripts:this.store.scripts(op.id)};
    if(op.action==='result')return {kind:'accessResult',result:this.store.result(op.id,op.offset)};
    if(op.action==='previewAccountScope'){
      const preview=async(target:AccessTarget):Promise<AccessReply>=>{
        const relations=await readAccountRelations(target);
        return {kind:'accountScope',relations:relations.map(({schema,name,kind,columnNames})=>({schema,name,kind,columnNames}))};
      };
      if('grant' in op.target){
        const ep=this.grantEndpoint(op.target.grant),grant=ep?.leases.get(op.target.grant)?.grant;
        if(!ep?.target || ep.owner!==owner || !grant || !['pending','active'].includes(grant.status) || (!grant.account || grant.account!==(grant.requestedUpdates?ep.target.config.user:ep.target.account)))
          throw new Error('此账号申请已结束或不在当前窗口。');
        return preview(ep.target);
      }
      const target=await this.open(owner,op.target.profile,randomUUID());
      try{
        if(target.identity!==op.target.identity)throw new Error('连接配置已变更，请重新打开签发表单。');
        if(!target.account)throw new Error('此连接未启用已有只读账号。');
        return await preview(target);
      }finally{target.close();}
    }
    if(op.action==='readonlyCatalog'||op.action==='manualWritePolicy'){
      const target=await this.open(owner,op.profile,randomUUID());
      try{
        const {rows}=await readAccessCatalog(target);
        const accountTables=target.account?[]:await accountUpdateCatalog(target.client);
        const key=policyIdentity(target);
        if(op.action==='manualWritePolicy'){
          const relation=[...rows,...accountTables].find(t=>tableKey(t)===tableKey(op.table));
          const writable=accountTables.some(t=>t.oid===op.oid) || rows.some(t=>t.oid===op.oid && t.canUpdate);
          if(target.account || target.identity!==op.identity || !relation || relation.oid!==op.oid || (op.confirm&&!writable))
            throw new Error('连接、目标表或写入权限已改变，请重新打开签发表单。');
          this.setWritePolicy(key,relation,relation.oid,op.confirm);
        }
        const policies=this.store.policies(key);
        return {kind:'readonlyCatalog',identity:target.identity,connection:target.connection,database:target.database,
          destination:target.destination,account:target.account,
          accountUpdateTables:accountTables.map(t=>({...t,reviewable:policies.has(relationIdentity(t,t.oid))})),tables:rows.map(t=>({...t,
            reviewable:!target.account && t.canUpdate && policies.has(relationIdentity(t,t.oid))}))};
      }finally{target.close();}
    }
    if(op.action==='issueReadonly' || op.action==='issueSavedAccount' || op.action==='issueReviewedAccount')await this.issueReadonly(owner,op);
    if(op.action==='rememberMcp'){
      if(this.gateway && this.gateway.owner!==owner)throw new Error('请在启用本地 MCP 的窗口中操作。');
      this.store.rememberMcp(op.enabled?{running:!!this.gateway?.listener,profiles:[...new Set(this.gateway?.shared??op.profiles)]}:undefined);
      this.restoreError=undefined;this.changed();
    }
    if(op.action==='start')await this.start(owner,op.profiles);
    if(op.action==='stop'||op.action==='copyProjectRules'||op.action==='copyConfig'||op.action==='setupClient'||op.action==='createCredential'||op.action==='setCredentialProfiles'||op.action==='disableCredential'||op.action==='shareDatabase'||op.action==='unshareDatabase'||op.action==='loadPolicies'){
      const gateway=this.gateway;
      if(!gateway?.listener || gateway.owner!==owner)throw new Error('请在启用本地 MCP 的窗口中操作。');
      if(op.action==='stop'){this.rememberRunning(gateway,false);await this.stopGateway();}
      if(op.action==='copyProjectRules')clipboard.writeText(databaseProjectRules('rei-database'));
      if(op.action==='copyConfig'||op.action==='setupClient'){
        const {url}=gateway.listener,token=this.store.credentialToken(op.credentialId??defaultMcpCredentialId);
        const config=JSON.stringify({mcpServers:{'rei-database':{type:'http',url,headers:{Authorization:'Bearer '+token}}}},null,2);
        if(op.action==='setupClient'){
          const directory=await this.projectDirectory?.(op.projectId);
          if(!directory)throw new Error('请先为所选项目绑定仓库目录。');
          return {kind:'clientSetup',preview:await setupMcpClient(config,op.setup,{directory,userData:dirname(this.file)})};
        }
        clipboard.writeText(config);
      }
      if(op.action==='createCredential'||op.action==='setCredentialProfiles'){
        const profiles=op.profiles?Array.from(new Set(op.profiles)):null;
        if(profiles?.some(id=>!gateway.shared.has(id)))throw new Error('请选择当前已共享的数据库。');
        if(op.action==='createCredential')this.store.addCredential(op.name,profiles);
        else this.store.setCredentialProfiles(op.credentialId,profiles);
      }
      if(op.action==='disableCredential'){
        this.store.disableCredential(op.credentialId);
        const endings=[...this.mcp.values()].flatMap(ep=>[...ep.leases.values()]
          .filter(l=>l.grant.credential?.id===op.credentialId && (l.grant.status==='active'||l.grant.status==='pending'))
          .map(l=>this.end(ep,l,'revoked')));
        await Promise.all(endings);
      }
      if(op.action==='shareDatabase'){await this.metadata(op.profile);gateway.shared.add(op.profile);this.rememberRunning(gateway,true);}
      if(op.action==='unshareDatabase'){
        gateway.shared.delete(op.profile);this.rememberRunning(gateway,true);
        const removed=this.mcp.get(op.profile);if(removed)await this.stop(removed);
      }
      if(op.action==='loadPolicies')await this.databaseTools(gateway,op.profile);
      this.changed();
    }
    const id='id' in op && typeof op.id==='string'?op.id:undefined;
    const manual=id?this.manual.get(id):undefined;
    let ep=id?this.grantEndpoint(id):undefined;
    if(op.action==='writePolicy')ep=[...this.mcp.values()].find(e=>e.target && this.policyTarget(e)===op.target);
    if(op.action==='approveScript'||op.action==='denyScript'||op.action==='stopScript')
      ep=[...this.mcp.values()].find(e=>e.scripts.has(op.id));
    if(ep && ep.owner!==owner)throw new Error('请在启用此连接的窗口中操作。');
    let updateNotice:{message:string;failed:boolean}|undefined;
    if(op.action==='writePolicy'){
      const table=ep?.tables.get(tableKey(op.table))??ep?.accountTables?.find(t=>tableKey(t)===tableKey(op.table));
      if(!ep?.target || op.target!==this.policyTarget(ep) || !table)throw new Error('当前数据库或目标表已改变。');
      this.setWritePolicy(op.target,op.table,table.oid,op.confirm);
    }
    if(op.action==='stopScript'){
      const entry=ep?.scripts.get(op.id);
      if(!ep?.target||ep.owner!==owner||!entry||entry.run.status!=='running')throw new Error('此窗口没有对应的运行中脚本。');
      entry.run.status='stopping';this.store.saveScript(entry.run);
      entry.controller.abort();this.changed();
      const pids=[...entry.backends];
      try{
        if(pids.length)await ep.target.client.query(`SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity
          WHERE pid=ANY($1::int[]) AND datname=current_database() AND usename=session_user AND application_name=$2`,
          [pids,roleApplication(entry.run.grantId)]);
      }finally{
        await entry.completion;
        entry.run.status='stopped';this.store.saveScript(entry.run);this.changed();
      }
    }
    if(op.action==='approveScript'||op.action==='denyScript')await this.decideScript(owner,ep,op);
    if(op.action==='approveUpdate' || op.action==='denyUpdate'){
      const endpoint=this.endpoints().find(e=>e.owner===owner && e.updates.has(op.id));
      if(!endpoint)throw new Error('当前窗口没有对应的更新申请。');
      await this.decideUpdate(endpoint,op.id,op.revision,op.action==='approveUpdate');
      const u=endpoint.updates.get(op.id)!;
      if(u.status!=='pending')updateNotice={message:u.status==='committed'?'已提交 1 行更新':u.message!,failed:u.status==='closed' && op.action==='approveUpdate'};
    }
    if(op.action==='approveExtension'||op.action==='denyExtension')await this.decideExtension(ep,op);
    if(op.action==='renewReadonly'){
      const lease=manual?.leases.get(op.id);
      if(!manual || !lease)throw new Error('此临时只读连接已结束，无法续期。');
      this.requireActive(manual,lease);
      const grant=lease.grant,previousExpires=grant.expires!;
      const expires=previousExpires+op.minutes*60000;
      const renewals=[...(grant.renewals??[]),{at:Date.now(),previousExpires,expires}];
      this.store.save({...grant,expires,renewals});
      Object.assign(grant,{expires,renewals});
      this.scheduleExpiry(manual,lease);
      this.changed();
    }
    if(op.action==='copyReadonlyUri'||op.action==='copyReviewedUri'){
      const lease=ep?.leases.get(op.id);
      if(!ep||ep.owner!==owner||!lease)throw new Error('此窗口没有对应的任务授权。');
      const {uri}=await this.connectionUri(ep,lease,op.action==='copyReviewedUri');
      clipboard.writeText(uri);
    }
    if(op.action==='cleanup'){
      const grant=this.store.list().find(g=>g.id===op.id);
      if(!grant || grant.roleState!=='cleanupPending' || !['expired','revoked','released','denied'].includes(grant.status))
        throw new Error('没有需要清理的角色。');
      await ep?.leases.get(grant.id)?.ending;
      const target=await this.open(owner,grant.profileId,randomUUID());
      try{
        if(grant.roleTarget!==target.identity)throw new Error('数据库目标已改变，请使用签发角色时的连接。');
        await this.clean(target,grant);
      }finally{target.close();}
    }
    if(op.action==='approveUpdateScope' || op.action==='approveAccount' || op.action==='approve' || op.action==='deny' || op.action==='revoke'){
      const lease=ep?.leases.get(op.id);
      if(!lease || lease.grant.status!==(op.action==='revoke'?'active':'pending'))throw new Error('此申请已失效或已处理。');
      if(ep?.owner!==owner)throw new Error('请在启用连接的窗口中操作。');
      if(op.action==='approveUpdateScope'){
        const grant=lease.grant;
        if(!ep.target || !grant.requestedUpdates || ep.target.config.user!==grant.account ||
          op.tables.some(t=>!grant.requestedUpdates!.some(r=>tableKey(r)===tableKey(t) && r.oid===t.oid && t.columns.every(c=>r.columns.includes(c)))))
          throw new Error('只能批准本次申请中的字段。');
        const tables=await this.validateUpdateScope(ep.target,op.tables);
        if(!this.live(ep) || grant.status!=='pending')throw new Error('申请已结束。');
        grant.approved=approvedUpdates(tables);
        this.activateAccount(ep,lease,op.minutes);
      }else if(op.action==='approveAccount'){
        this.approveAccount(ep,lease,op.minutes);
      }else if(op.action==='approve'){
        if(lease.grant.account)throw new Error('此申请需要批准使用只读账号。');
        await this.approveReadScope(ep!,lease,op.tables,op.minutes);
      }else await this.end(ep!,lease,op.action==='deny'?'denied':'revoked');
    }
    return this.state(owner,updateNotice);
  }
  private endpointState(ep:Endpoint,related:Endpoint[]):McpConnectionState{
    const target=this.policyTarget(ep),policies=this.store.policies(target);
    // Only pending whole-table requests need a column picker in the renderer.
    const pickers=new Set<string>();
    for(const {grant} of related.flatMap(endpoint=>[...endpoint.leases.values()])){
      const pending=grant.status==='pending'?grant.requested:grant.extensions?.find(e=>e.status==='pending')?.requested;
      for(const table of pending??[])if(!table.columns)pickers.add(tableKey(table));
    }
    const policyTables=new Map(ep.tables);
    for(const t of ep.accountTables??[])if(!policyTables.has(tableKey(t)))policyTables.set(tableKey(t),t);
    return {profile:ep.profile,connection:ep.target!.connection,database:ep.target!.database,destination:ep.target!.destination,target,
      policies:[...policyTables.values()].map(({schema,name,oid,columnNames})=>({table:{schema,name},columns:pickers.has(tableKey({schema,name}))?columnNames:undefined,confirm:policies.has(relationIdentity({schema,name},oid))}))};
  }
  private state(owner:number,updateNotice?:{message:string;failed:boolean}):AccessReply{
    const active=[...this.mcp.values()].filter(ep=>ep.owner===owner && ep.tools && !ep.stopping);
    const byProfile=new Map<string,Endpoint[]>();
    for(const ep of active){
      const group=byProfile.get(ep.profile);
      if(group)group.push(ep);
      else byProfile.set(ep.profile,[ep]);
    }
    const endpoints=[...byProfile.values()].map(group=>this.endpointState(group[0]!,group));
    const single=endpoints.length===1?endpoints[0]:undefined;
    const gateway=this.gateway?.owner===owner?this.gateway:undefined;
    const saved=this.store.mcpRestore();
    return {kind:'accessState',credentials:gateway?.listener?this.store.credentials():[],rememberMcp:!!saved,restoreError:this.restoreError,shared:gateway?[...gateway.shared]:saved?.profiles??[],updateNotice,endpoints,endpoint:gateway?.listener?.url,connection:single?.connection,database:single?.database,target:single?.target,policies:single?.policies??[],
      scripts:active.flatMap(ep=>[...ep.scripts.values()].map(({run,review})=>({...run,review}))),
      updates:this.endpoints().flatMap(e=>[...e.updates.values()].filter(u=>['pending','executing'].includes(u.status))),grants:this.store.list().sort((a,b)=>b.created-a.created)};
  }
}
