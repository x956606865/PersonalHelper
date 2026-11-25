import {randomUUID} from 'node:crypto';
import {clipboard} from 'electron';
import {Client,escapeIdentifier,type ClientConfig} from 'pg';
import {tableKey,type AccessAction,type AccessGrant,type AccessReply,type AccessResult,type AccessTable,type AccessParam} from '../contracts/database-access';
import {listenDatabaseMcp} from './database-access-mcp';
import {createAccessRole,removeAccessRole,roleName,roleApplication} from './database-access-role';
import {compileAccessSelect} from './database-access-select';
import {foreignKeyColumns} from './database-schema';
import {AccessStore} from './database-access-store';
import {readSqlPreview} from './database-sql';

export interface AccessTarget {
  connection:string;identity:string;profileId:string;destination:string;database:string;client:Client;config:ClientConfig;close():void;
}
interface Lease {provision?:Promise<void>;ending?:Promise<void>;grant:AccessGrant;timer:ReturnType<typeof setTimeout>;clients:Set<Client>}
interface Endpoint {
  owner:number;session:string;target?:AccessTarget;tables:Map<string,{schema:string;name:string;oid:string}>;
  leases:Map<string,Lease>;listener?:Awaited<ReturnType<typeof listenDatabaseMcp>>;
}
const describeColumns=`WITH rel AS (SELECT $1::oid AS oid), fk AS (${foreignKeyColumns})
  SELECT a.attname AS column_name,format_type(a.atttypid,a.atttypmod) AS data_type,NOT a.attnotnull AS nullable,
    EXISTS(SELECT FROM pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary
      AND a.attnum=ANY((i.indkey::smallint[])[0:i.indnkeyatts-1])) AS primary_key,
    (SELECT json_agg(json_build_object('key',conname,'schema',nspname,'table',relname,'column',target,'position',pos)
      ORDER BY conname,pos) FROM fk WHERE source=a.attname AND confrelid=ANY($2::oid[])) AS foreign_keys
  FROM pg_attribute a WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`;
export class DatabaseAccess {
  private current?:Endpoint;
  private store:AccessStore;
  private stopping?:Promise<void>;
  constructor(file:string,private open:(owner:number,profile:string,session:string)=>Promise<AccessTarget>,private changed:(requestOwner?:number)=>void){
    this.store=new AccessStore(file);
  }
  release(owner:number){return this.current?.owner===owner?this.stop():this.stopping;}
  shutdown(){return this.stop();}
  disconnected(session:string){if(this.current?.session===session)void this.stop();}
  private stop(){
    const ep=this.current;if(!ep)return this.stopping;
    this.current=undefined;ep.listener?.close();
    const endings=[...ep.leases.values()].map(lease=>['active','pending'].includes(lease.grant.status)
      ? this.end(ep,lease,'revoked') : lease.ending);
    this.stopping=Promise.all(endings).then(()=>{}).finally(()=>{ep.target?.close();this.stopping=undefined;this.changed();});
    return this.stopping;
  }
  private async clean(target:AccessTarget,grant:AccessGrant){
    try{await removeAccessRole(target.config,grant);grant.roleState='removed';delete grant.roleError;}
    catch(e){grant.roleState='cleanupPending';grant.roleError=e instanceof Error?e.message:String(e);}
    this.store.save(grant);this.changed();
  }
  private end(ep:Endpoint,lease:Lease,status:'revoked'|'denied'|'expired'){
    if(lease.ending)return lease.ending;
    clearTimeout(lease.timer);
    lease.grant.status=status;lease.grant.ended=Date.now();
    if(lease.grant.role)lease.grant.roleState='cleanupPending';
    this.store.save(lease.grant);
    for(const client of lease.clients)void client.end().catch(()=>{});
    this.changed();
    lease.ending=(async()=>{
      await lease.provision?.catch(()=>{});
      if(ep.target && lease.grant.role)await this.clean(ep.target,lease.grant);
    })();
    return lease.ending;
  }
  private async start(owner:number,profile:string){
    if(this.current || this.stopping)throw new Error('请先停止当前 MCP 连接。');
    // Recover interrupted grants before creating any new ones.
    this.store.list();
    const ep:Endpoint={owner,session:randomUUID(),tables:new Map(),leases:new Map()};this.current=ep;
    const check=()=>{if(this.current!==ep)throw new Error('MCP 已停止。');};
    try{
      const target=await this.open(owner,profile,ep.session);
      ep.target=target;check();
      for(const grant of this.store.list()){
        if(grant.roleState==='cleanupPending' && grant.profileId===profile && grant.roleTarget===target.identity)
          await this.clean(target,grant);
      }
      check();
      const tables=await target.client.query<{schema:string;name:string;oid:string}>(`SELECT n.nspname AS schema,c.relname AS name,c.oid::text AS oid
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT') ORDER BY 1,2`);
      check();
      for(const row of tables.rows)ep.tables.set(tableKey(row),row);
      const lookup=(id:string)=>{check();const lease=ep.leases.get(id);if(!lease)throw new Error('未知的访问申请。');return lease;};
      ep.listener=await listenDatabaseMcp({
        catalog:()=>{check();return {connection:target.connection,database:target.database,tables:tables.rows.map(({schema,name})=>({schema,name}))};},
        request:(purpose,requested)=>{
          check();
          if(requested.some(t=>!ep.tables.has(tableKey(t))))throw new Error('所申请的表不在此连接目录中。');
          const grant:AccessGrant={id:randomUUID(),purpose,requested:[...new Map(requested.map(t=>[tableKey(t),t])).values()],approved:[],
            connection:target.connection,profileId:target.profileId,destination:target.destination,database:target.database,created:Date.now(),status:'pending'};
          this.store.save(grant);
          const lease:Lease={grant,clients:new Set(),timer:setTimeout(()=>void this.end(ep,lease,'expired'),15*60000)};
          ep.leases.set(grant.id,lease);this.changed(ep.owner);return grant;
        },
        status:id=>lookup(id).grant,
        describe:(id,table)=>{
          const lease=lookup(id);
          const refs=lease.grant.approved.map(t=>ep.tables.get(tableKey(t))!.oid);
          return this.execute(ep,lease,describeColumns,[ep.tables.get(tableKey(table))?.oid??'0','{'+refs.join(',')+'}'],1600,[table],'describe');
        },
        query:(id,sql,params,limit)=>this.execute(ep,lookup(id),sql,params,limit,[],'query'),
        read:(id,table,limit,filter)=>this.read(ep,lookup(id),table,limit,filter),
      });
      check();this.changed();
    }catch(e){if(this.current===ep)await this.stop();else{ep.listener?.close();ep.target?.close();}throw e;}
  }
  private async read(ep:Endpoint,lease:Lease,table:AccessTable,limit:number,filter?:{column:string;value:string}){
    const qualified=escapeIdentifier(table.schema)+'.'+escapeIdentifier(table.name);
    const values:(string|number)[]=[limit+1];
    let where='';
    if(filter){where=' WHERE r.'+escapeIdentifier(filter.column)+'::text = $2';values.push(filter.value);}
    const sql='SELECT r.* FROM '+qualified+' AS r'+where+' LIMIT $1';
    return this.execute(ep,lease,sql,values,limit,[table]);
  }
  private async execute(ep:Endpoint,lease:Lease,sql:string,values:AccessParam[],limit:number,tables:AccessTable[],operation?:'describe'|'query'){
    let statement=sql;
    const started=Date.now();
    const authorize=()=>{
      if(lease.grant.status==='active' && Date.now()>=(lease.grant.expires??0))void this.end(ep,lease,'expired');
      if(ep!==this.current || lease.grant.status!=='active' || tables.some(table=>!lease.grant.approved.some(t=>tableKey(t)===tableKey(table))))
        throw new Error('没有此表的有效只读授权。');
    };
    let client:Client|undefined;
    let submitted=false,actualRole:string|undefined;
    try{
      authorize();
      if(operation==='query'){
        const compiled=compileAccessSelect(sql,lease.grant.approved);
        statement=compiled.sql;tables=compiled.tables;
      }
      client=new Client({...ep.target!.config,application_name:roleApplication(lease.grant.id),statement_timeout:10000,options:'-c default_transaction_read_only=on -c search_path=pg_catalog'});
      lease.clients.add(client);client.on('error',()=>{});
      await client.connect();authorize();
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL ROLE '+escapeIdentifier(roleName(lease.grant.id)));
      actualRole=(await client.query('SELECT current_user AS role')).rows[0].role;
      if(actualRole!==lease.grant.role)throw new Error('数据库角色与授权不符。');
      for(const table of tables){
        const qualified=escapeIdentifier(table.schema)+'.'+escapeIdentifier(table.name);
        await client.query('LOCK TABLE '+qualified+' IN ACCESS SHARE MODE');
        const identity=await client.query('SELECT to_regclass($1)::oid::text AS oid',[qualified]);
        if(identity.rows[0]?.oid!==ep.tables.get(tableKey(table))?.oid)throw new Error('表已更换，请重新启用 MCP 并申请权限。');
      }
      submitted=true;
      const data=await readSqlPreview(client,statement,limit,{cancelled:false},values);
      if(data.kind!=='sql')throw new Error('查询已取消。');
      await client.query('COMMIT');authorize();
      const result:AccessResult={columns:data.columns,rows:data.rows,more:data.more};
      this.store.add(lease.grant.id,{operation,executedSql:statement!==sql?statement:undefined,role:actualRole,outcome:'success',started,elapsed:Date.now()-started,sql,params:values,rows:data.rows.length},result);
      this.changed();return result;
    }catch(e){
      const error=client && (lease.grant.status==='revoked' || lease.grant.status==='expired')
        ? '授权已结束，查询已中断。' : e instanceof Error?e.message:String(e);
      this.store.add(lease.grant.id,{operation,executedSql:submitted && statement!==sql?statement:undefined,role:actualRole,outcome:submitted?'failed':'blocked',started,elapsed:Date.now()-started,sql,params:values,rows:0,error});this.changed();throw new Error(error);
    }finally{if(client){lease.clients.delete(client);void client.end().catch(()=>{});}}
  }
  async request(owner:number,op:AccessAction):Promise<AccessReply>{
    if(op.action==='history')return {kind:'accessHistory',entries:this.store.history(op.id)};
    if(op.action==='result')return {kind:'accessResult',result:this.store.result(op.id)};
    if(op.action==='start')await this.start(owner,op.profile);
    if(op.action==='stop')await this.stop();
    const ep=this.current;
    if(op.action==='copyConfig'){
      if(!ep?.listener)throw new Error('MCP 未启用。');
      clipboard.writeText(JSON.stringify({mcpServers:{'rei-database':{type:'http',url:ep.listener.url,headers:{Authorization:'Bearer '+ep.listener.token}}}},null,2));
    }
    if(op.action==='cleanup'){
      const grant=this.store.list().find(g=>g.id===op.id);
      if(!ep?.target || !grant || grant.roleState!=='cleanupPending' || !['expired','revoked','denied'].includes(grant.status)
        || grant.roleTarget!==ep.target.identity || grant.profileId!==ep.target.profileId)throw new Error('请在原数据库连接启用 MCP 后重试。');
      await this.clean(ep.target,grant);
    }
    if(op.action==='approve' || op.action==='deny' || op.action==='revoke'){
      const lease=ep?.leases.get(op.id);
      if(!lease || lease.grant.status!==(op.action==='revoke'?'active':'pending'))throw new Error('此申请已失效或已处理。');
      if(op.action==='approve'){
        const allowed=new Set(lease.grant.requested.map(tableKey));
        if(op.tables.some(t=>!allowed.has(tableKey(t))))throw new Error('只能批准申请中的表。');
        const decided=Date.now(),expires=decided+op.minutes*60000;
        if(!ep?.target || lease.provision)throw new Error('此申请正在处理。');
        const grant=lease.grant,target=ep.target;
        const tables=op.tables.map(t=>ep.tables.get(tableKey(t))!);
        grant.role=roleName(grant.id);grant.roleTarget=target.identity;grant.roleState='cleanupPending';
        this.store.save(grant);
        lease.provision=createAccessRole(target.config,grant.id,tables);
        try{await lease.provision;}
        catch(e){
          if(grant.status==='pending')await this.clean(target,grant);
          throw new Error('无法签发只读角色。连接账号需要 CREATEROLE、Schema USAGE 和所选表 SELECT 的转授权能力。'
            +(e instanceof Error?e.message:String(e)));
        }finally{lease.provision=undefined;}
        if(this.current!==ep || grant.status!=='pending')throw new Error('申请已结束。');
        delete grant.roleError;Object.assign(grant,{approved:op.tables,status:'active',decided,expires,roleState:'ready'});
        this.store.save(grant);clearTimeout(lease.timer);lease.timer=setTimeout(()=>void this.end(ep,lease,'expired'),Math.max(0,expires-Date.now()));this.changed();
      }else await this.end(ep!,lease,op.action==='deny'?'denied':'revoked');
    }
    return {kind:'accessState',endpoint:ep?.listener?.url,connection:ep?.target?.connection,database:ep?.target?.database,
      grants:this.store.list().sort((a,b)=>b.created-a.created)};
  }
}
