import {randomUUID} from 'node:crypto';
import {clipboard} from 'electron';
import {Client,escapeIdentifier,type ClientConfig} from 'pg';
import {tableKey,type AccessAction,type AccessGrant,type AccessReply,type AccessResult,type AccessTable} from '../contracts/database-access';
import {listenDatabaseMcp} from './database-access-mcp';
import {AccessStore} from './database-access-store';
import {readSqlPreview} from './database-sql';

export interface AccessTarget {
  connection:string;profileId:string;destination:string;database:string;client:Client;config:ClientConfig;close():void;
}
interface Lease {grant:AccessGrant;timer:ReturnType<typeof setTimeout>;clients:Set<Client>}
interface Endpoint {
  owner:number;session:string;target?:AccessTarget;tables:Map<string,{schema:string;name:string;oid:string}>;
  leases:Map<string,Lease>;listener?:Awaited<ReturnType<typeof listenDatabaseMcp>>;
}
export class DatabaseAccess {
  private current?:Endpoint;
  private store:AccessStore;
  constructor(file:string,private open:(owner:number,profile:string,session:string)=>Promise<AccessTarget>,private changed:(requestOwner?:number)=>void){
    this.store=new AccessStore(file);
  }
  release(owner:number){if(this.current?.owner===owner)this.stop();}
  disconnected(session:string){if(this.current?.session===session)this.stop();}
  private stop(){
    const ep=this.current;if(!ep)return;
    this.current=undefined;ep.listener?.close();
    for(const lease of ep.leases.values())if(['active','pending'].includes(lease.grant.status))this.end(lease,'revoked');
    ep.target?.close();this.changed();
  }
  private end(lease:Lease,status:'revoked'|'denied'|'expired'){
    clearTimeout(lease.timer);
    lease.grant={...lease.grant,status,ended:Date.now()};
    this.store.save(lease.grant);
    for(const client of lease.clients)void client.end().catch(()=>{});
    this.changed();
  }
  private timer(lease:Lease,until:number){return setTimeout(()=>this.end(lease,'expired'),Math.max(0,until-Date.now()));}
  private async start(owner:number,profile:string){
    if(this.current)throw new Error('请先停止当前 MCP 连接。');
    // Recover interrupted grants before creating any new ones.
    this.store.list();
    const ep:Endpoint={owner,session:randomUUID(),tables:new Map(),leases:new Map()};this.current=ep;
    const check=()=>{if(this.current!==ep)throw new Error('MCP 已停止。');};
    try{
      const target=await this.open(owner,profile,ep.session);
      ep.target=target;check();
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
          const lease:Lease={grant,clients:new Set(),timer:setTimeout(()=>this.end(lease,'expired'),15*60000)};
          ep.leases.set(grant.id,lease);this.changed(ep.owner);return grant;
        },
        status:id=>lookup(id).grant,
        read:(id,table,limit,filter)=>this.read(ep,lookup(id),table,limit,filter),
      });
      check();this.changed();
    }catch(e){if(this.current===ep)this.stop();else{ep.listener?.close();ep.target?.close();}throw e;}
  }
  private async read(ep:Endpoint,lease:Lease,table:AccessTable,limit:number,filter?:{column:string;value:string}){
    const key=tableKey(table),qualified=escapeIdentifier(table.schema)+'.'+escapeIdentifier(table.name);
    const values:(string|number)[]=[limit+1];
    let where='';
    if(filter){where=' WHERE r.'+escapeIdentifier(filter.column)+'::text = $2';values.push(filter.value);}
    const sql='SELECT r.* FROM '+qualified+' AS r'+where+' LIMIT $1';
    const started=Date.now();
    const authorize=()=>{
      if(lease.grant.status==='active' && Date.now()>=(lease.grant.expires??0))this.end(lease,'expired');
      if(ep!==this.current || lease.grant.status!=='active' || !lease.grant.approved.some(t=>tableKey(t)===key))
        throw new Error('没有此表的有效只读授权。');
    };
    let client:Client|undefined;
    let submitted=false;
    try{
      authorize();
      client=new Client({...ep.target!.config,application_name:'reiPanel MCP',statement_timeout:10000,options:'-c default_transaction_read_only=on -c search_path=pg_catalog'});
      lease.clients.add(client);client.on('error',()=>{});
      await client.connect();authorize();
      await client.query('BEGIN READ ONLY');
      await client.query('LOCK TABLE '+qualified+' IN ACCESS SHARE MODE');
      const identity=await client.query('SELECT to_regclass($1)::oid::text AS oid',[qualified]);
      if(identity.rows[0]?.oid!==ep.tables.get(key)?.oid)throw new Error('表已更换，请重新启用 MCP 并申请权限。');
      submitted=true;
      const data=await readSqlPreview(client,sql,limit,{cancelled:false},values);
      if(data.kind!=='sql')throw new Error('查询已取消。');
      await client.query('COMMIT');authorize();
      const result:AccessResult={columns:data.columns,rows:data.rows,more:data.more};
      this.store.add(lease.grant.id,{outcome:'success',started,elapsed:Date.now()-started,sql,params:values,rows:data.rows.length},result);
      this.changed();return result;
    }catch(e){
      const error=client && (lease.grant.status==='revoked' || lease.grant.status==='expired')
        ? '授权已结束，查询已中断。' : e instanceof Error?e.message:String(e);
      this.store.add(lease.grant.id,{outcome:submitted?'failed':'blocked',started,elapsed:Date.now()-started,sql,params:values,rows:0,error});this.changed();throw new Error(error);
    }finally{if(client){lease.clients.delete(client);void client.end().catch(()=>{});}}
  }
  async request(owner:number,op:AccessAction):Promise<AccessReply>{
    if(op.action==='history')return {kind:'accessHistory',entries:this.store.history(op.id)};
    if(op.action==='result')return {kind:'accessResult',result:this.store.result(op.id)};
    if(op.action==='start')await this.start(owner,op.profile);
    if(op.action==='stop')this.stop();
    const ep=this.current;
    if(op.action==='copyConfig'){
      if(!ep?.listener)throw new Error('MCP 未启用。');
      clipboard.writeText(JSON.stringify({mcpServers:{'rei-database':{type:'http',url:ep.listener.url,headers:{Authorization:'Bearer '+ep.listener.token}}}},null,2));
    }
    if(op.action==='approve' || op.action==='deny' || op.action==='revoke'){
      const lease=ep?.leases.get(op.id);
      if(!lease || lease.grant.status!==(op.action==='revoke'?'active':'pending'))throw new Error('此申请已失效或已处理。');
      if(op.action==='approve'){
        const allowed=new Set(lease.grant.requested.map(tableKey));
        if(op.tables.some(t=>!allowed.has(tableKey(t))))throw new Error('只能批准申请中的表。');
        const decided=Date.now(),expires=decided+op.minutes*60000;
        const grant={...lease.grant,approved:op.tables,status:'active' as const,decided,expires};
        this.store.save(grant);lease.grant=grant;clearTimeout(lease.timer);lease.timer=this.timer(lease,expires);this.changed();
      }else this.end(lease,op.action==='deny'?'denied':'revoked');
    }
    return {kind:'accessState',endpoint:ep?.listener?.url,connection:ep?.target?.connection,database:ep?.target?.database,
      grants:this.store.list().sort((a,b)=>b.created-a.created)};
  }
}
