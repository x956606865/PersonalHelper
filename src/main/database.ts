import {spawn,type ChildProcess} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readdir,readFile} from 'node:fs/promises';
import {isIP,Socket} from 'node:net';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {BrowserWindow,safeStorage} from 'electron';
import {Client,escapeIdentifier,type ClientConfig} from 'pg';
import {z} from 'zod';
import {databaseProfile,databaseSessionPasswordRequired,dbPageSize,dbRequest,type DatabaseProfile,type DbActivity,type DbReply,type DbRequest} from '../contracts/database';
import {sshEndpoint,sshLabel,type SshHost} from '../contracts/ssh';
import {databaseSpace} from './database-space';
import {statementStats,StatementObservation} from './database-statement-stats';
import {DatabaseSchemaCache} from './database-schema';
import {DatabaseAccess} from './database-access';
import type {ProjectAgentDirectory} from '../contracts/project-agent';
import {DatabaseHistory} from './database-history';
import {DatabaseSql} from './database-sql';
import {chooseCsvPath,exportResultCsv} from './database-csv';
import {writeJsonFile} from './json-file';
import {SshPasswords} from './ssh-password';
import {SshConnection} from './terminal-ssh';
import {integrationHook} from './terminal-host';

const stored=databaseProfile.extend({secret:z.string().optional(),sessionPasswordId:z.uuid().optional()});
type Stored=z.infer<typeof stored>;
const endpoint=(p:DatabaseProfile)=>JSON.stringify([p.host,p.port,p.database,p.user,p.tls,p.ssh && sshEndpoint(p.ssh)]);

function directConnectionError(error:unknown, profile:DatabaseProfile) {
  const attempts=error instanceof AggregateError ? error.errors : [error];
  const codes=attempts.map(attempt=>(attempt as NodeJS.ErrnoException | null)?.code);
  const host=isIP(profile.host)===6 ? '['+profile.host+']' : profile.host;
  const target=host+':'+profile.port;
  if(codes.length && codes.every(code=>code==='ECONNREFUSED')){
    return new Error(target+' 拒绝了连接。请确认 PostgreSQL 已启动，并检查端口是否正确。如果使用 Docker，请填写映射到宿主机的端口。');
  }
  if(error instanceof AggregateError){
    const reasons=[...new Set(codes.filter(Boolean))].join('、');
    return new Error('无法连接到 '+target+'，已尝试的网络地址均连接失败。请检查地址、端口和网络连接。'+(reasons?'（'+reasons+'）':''));
  }
  return error;
}

function sslOptions(profile:DatabaseProfile):ClientConfig['ssl'][] {
  const mode=profile.tls;
  const tls={host:profile.host,...(!isIP(profile.host)?{servername:profile.host}:{}),rejectUnauthorized:mode===true || mode==='verify-ca',
    ...(mode==='verify-ca'?{checkServerIdentity:()=>undefined}:{})};
  if(mode==='prefer')return [tls,false];
  if(mode==='allow')return [false,tls];
  return [mode===false?false:tls];
}

// macOS Electron builds can lose the async key provider while the system-backed sync provider still works.
async function encryptDatabasePassword(password:string):Promise<string | undefined> {
  try {
    return (await safeStorage.encryptStringAsync(password)).toString('base64');
  } catch {
    if(process.platform==='darwin'){
      try {
        if(safeStorage.isEncryptionAvailable())return safeStorage.encryptString(password).toString('base64');
      } catch { /* Both providers are unavailable. Keep the password in memory for this run. */ }
    }
    return undefined;
  }
}

interface Session {
  accessSession:boolean;config?:ClientConfig;owner:number;target?:string;schemaCache?:DatabaseSchemaCache;client?:Client;sql?:DatabaseSql;ssh?:SshConnection;child?:ChildProcess;catalog?:Extract<DbReply,{kind:'catalog'}>;
}
export class DatabaseHost {
  private sessions=new Map<string,Session>();
  private observations=new Map<number,Map<string,StatementObservation>>();
  private sessionPasswords=new Map<string,string>();
  private directory:string;
  private passwords:SshPasswords;
  private history:DatabaseHistory;
  private access:DatabaseAccess;
  constructor(private root:string,private disconnected:(owner:number,session:string)=>void,
    private authorizeSshFiles:(owner:number,host:SshHost)=>Promise<void>,
    private storeSshKeys:(owner:number,host:SshHost)=>Promise<SshHost>, accessChanged:(owner?:number,requestId?:string)=>void, projectName:(id:string)=>Promise<string>, projectDirectory?:(id:string)=>Promise<string|undefined>,grantsChanged?:()=>void) {
    this.access=new DatabaseAccess(join(root,'database-agent-access.sqlite'),async(owner,id,session)=>{
      const profile=await this.load(id);if(!profile)throw new Error('连接已删除。');
      await this.open(owner,session,async()=>({profile,password:await this.password(profile)}),true);
      const s=this.sessions.get(session);
      if(!s?.client || !s.config)throw new Error('数据库已断连。');
      const destination=profile.host+':'+profile.port+(profile.ssh?' · SSH '+sshLabel(profile.ssh):'');
      return {connection:profile.name,profileId:profile.id,account:profile.aiReadonlyAccount?profile.user:undefined,identity:createHash('sha256').update(endpoint(profile)).digest('hex'),destination,database:profile.database,client:s.client,config:s.config,close:()=>this.close(session)};
    },accessChanged,async id=>{
      const profile=await this.load(id);if(!profile)throw new Error('数据库连接已删除。');
      return {connectionId:id,name:profile.name,database:profile.database,projectId:profile.projectId,
        projectName:profile.projectId?await projectName(profile.projectId):undefined,access:profile.aiReadonlyAccount?'account':'scoped'};
    },projectDirectory,grantsChanged);
    this.directory=join(root,'database-connections');
    this.history=new DatabaseHistory(join(root,'database-history.sqlite'));
    this.passwords=new SshPasswords(join(root,'ssh-credentials'));
  }
  grantTableRows(){return this.access.grantTableRows();}
  grantTableStats(){return this.access.grantTableStats();}
  pendingApprovals(){return this.access.pendingApprovals();}
  private async password(profile?:Stored):Promise<string> {
    if(profile?.sessionPasswordId){
      const value=this.sessionPasswords.get(profile.sessionPasswordId);
      if(value!==undefined)return value;
      throw new Error(databaseSessionPasswordRequired);
    }
    if(!profile?.secret)return '';
    const bytes=Buffer.from(profile.secret,'base64');
    try {
      return (await safeStorage.decryptStringAsync(bytes)).result;
    } catch {
      if(process.platform==='darwin'){
        try { return safeStorage.decryptString(bytes); } catch { /* Ask for a replacement below. */ }
      }
      throw new Error('无法读取已保存的数据库密码，请编辑连接并重新输入密码。');
    }
  }
  private cache(p:DatabaseProfile){return new DatabaseSchemaCache(this.root,JSON.stringify([p.id,endpoint(p)]));}
  private file(id:string){return join(this.directory,id+'.json');}
  private async load(id:string):Promise<Stored|undefined> {
    try{return stored.parse(JSON.parse(await readFile(this.file(id),'utf8')));}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  }
  registerProjectTools(server:import('@modelcontextprotocol/sdk/server/mcp.js').McpServer,owner:()=>number,id:string,name:string,connections:string[]|undefined,check:()=>void){
    const available = async () => {
      const {profiles}=await this.list();
      return profiles.filter(p=>p.projectId===id && (!connections || connections.includes(p.id))).map(p=>p.id);
    };
    this.access.registerProject(server,owner,id,name,available,connections,check);
  }
  restrictProject(id:string,keep?:string[]){return this.access.restrictProject(id,keep);}
  async projectAgentDirectory(projectId:string):Promise<ProjectAgentDirectory> {
    const {profiles} = await this.list();
    return {connections:profiles.filter(p => p.projectId === projectId).map(({id,name,database}) => ({id,name,database}))};
  }
  private async list():Promise<Extract<DbReply,{kind:'profiles'}>>{
    await mkdir(this.directory,{mode:0o700,recursive:true});
    const profiles:DatabaseProfile[]=[];
    for(const name of await readdir(this.directory)){
      if(!name.endsWith('.json') || !z.uuid().safeParse(name.slice(0,-5)).success)continue;
      const p=await this.load(name.slice(0,-5));if(p)profiles.push(databaseProfile.parse(p));
    }
    return {kind:'profiles',profiles:profiles.sort((a,b)=>a.name.localeCompare(b.name))};
  }
  private close(id:string) {
    const s=this.sessions.get(id);if(!s)return;
    this.sessions.delete(id);
    const shutdown=()=>{void s.client?.end().catch(()=>{});s.child?.kill();s.ssh?.close();};
    if(s.sql)void s.sql.cancel().then(shutdown,shutdown);else shutdown();
  }
  restoreAccess(owner:number){return this.access.restore(owner);}
  shutdownAccess(){return this.access.shutdown();}
  releaseViews(owner:number){
    this.observations.delete(owner);
    for(const [id,s] of this.sessions)if(s.owner===owner && !s.accessSession)this.close(id);
  }
  async release(owner:number){
    const sessions=[...this.sessions].filter(([,s])=>s.owner===owner);
    this.observations.delete(owner);await this.access.release(owner);
    for(const [id] of sessions)this.close(id);
  }
  private async open(owner:number,id:string,credentials:()=>Promise<{profile:DatabaseProfile;password:string}>,accessSession=false):Promise<Extract<DbReply,{kind:'catalog'}>> {
    if(this.sessions.has(id))throw new Error('连接正在使用。');
    const s:Session={owner,accessSession};this.sessions.set(id,s);
    const active=()=>this.sessions.get(id)===s;
    const check=()=>{if(!active())throw new Error('连接已关闭。');};
    const lost=()=>{if(active()){const ready=!!s.catalog;this.close(id);this.access.disconnected(id);if(ready)this.disconnected(owner,id);}};
    try {
      const {profile,password}=await credentials();check();
      let stream:ClientConfig['stream'];
      if(profile.ssh) {
        await this.authorizeSshFiles(owner,profile.ssh);check();
        const ssh=s.ssh=new SshConnection(profile.ssh,integrationHook());
        const jump=profile.ssh.jump;
        await ssh.prepareJump(jump?.auth?.method==='password'?await this.passwords.load(jump,jump.auth.credential):undefined);check();
        const forward=ssh.databaseForward(profile.host,profile.port);
        const auth=profile.ssh.auth;
        const pass=auth?.method==='password' ? await this.passwords.load(profile.ssh,auth.credential) : undefined;
        check();
        const askpass=pass ? await ssh.passwordEnvironment(pass) : undefined;check();
        const child=s.child=spawn('/usr/bin/ssh',forward.args,{env:{...process.env,...askpass},stdio:['ignore','ignore','pipe']});
        let diagnostic='';
        child.stderr?.on('data',d=>{diagnostic=(diagnostic+String(d)).slice(-800);});
        child.on('error',e=>{diagnostic=e.message;lost();});child.once('close',lost);
        if(child.pid)ssh.bindPasswordProcess(child.pid);
        const deadline=Date.now()+12000;
        while(!existsSync(forward.socket)){
          if(!active() || Date.now()>deadline)throw new Error('SSH 隧道未连接。'+(diagnostic.trim() || '请检查 SSH 主机及已信任的主机密钥。'));
          await delay(50);
        }
        check();
        // pg uses its host for TLS identity. Route only the underlying socket through SSH.
        stream=()=>{
          const socket=new Socket();
          const connect=socket.connect.bind(socket);
          socket.connect=()=>connect({path:forward.socket});
          return socket;
        };
      }
      const config:ClientConfig={host:profile.host,stream,port:profile.port,user:profile.user,database:profile.database,password:()=>password,
        application_name:'reiPanel database browser',connectionTimeoutMillis:8000,
        ...(accessSession && {options:'-c default_transaction_read_only=on'})};
      const transports=sslOptions(profile);
      for(const [index,ssl] of transports.entries()){
        config.ssl=ssl;
        const attempt=s.client=new Client({...config,statement_timeout:10000,options:'-c default_transaction_read_only=on -c search_path=pg_catalog'});
        try{await attempt.connect();}
        catch(error){
          await attempt.end().catch(()=>{});
          check();
          const refused=error instanceof Error && (error.message==='The server does not support SSL connections' ||
            (!ssl && (error as NodeJS.ErrnoException).code==='28000'));
          if(!refused || index+1===transports.length)throw profile.ssh ? error : directConnectionError(error,profile);
          continue;
        }
        attempt.on('error',lost);attempt.on('end',lost);break;
      }
      check();const client=s.client!;
      const current=await client.query<{database:string;readonly:string}>("select current_database() as database,current_setting('transaction_read_only') as readonly");
      if(current.rows[0]?.database!==profile.database || current.rows[0]?.readonly!=='on')throw new Error('数据库名称或只读状态不符合连接设置。');
      const schemas=await client.query<{name:string}>(`select nspname as name from pg_namespace
        where nspname !~ '^pg_' and nspname <> 'information_schema' and has_schema_privilege(oid,'USAGE') order by 1`);
      if(profile.schema){
        const checkSchema=await client.query("select 1 from pg_namespace where nspname=$1 and has_schema_privilege(oid,'USAGE')",[profile.schema]);
        if(!checkSchema.rowCount)throw new Error('默认 Schema「'+profile.schema+'」不存在或当前账号没有访问权限。');
      }
      const tables=await client.query<{schema:string;name:string}>(`select n.nspname as schema,c.relname as name from pg_class c
        join pg_namespace n on c.relnamespace=n.oid where c.relkind in ('r','p') and n.nspname=any($1::text[])
        and has_table_privilege(c.oid,'SELECT') order by 1,2`,[schemas.rows.map(r=>r.name)]);
      check();s.catalog={kind:'catalog',database:current.rows[0].database,schemas:schemas.rows.map(r=>r.name),tables:tables.rows};
      s.schemaCache=this.cache(profile);s.target=JSON.stringify([profile.id,endpoint(profile)]);
      s.config=config;const target=s.target;
      if(!accessSession)s.sql=new DatabaseSql(config,client,entry=>this.history.add(target,entry),profile.schema);
      return s.catalog;
    } catch(e){if(active())this.close(id);throw e;}
  }
  async request(owner:number,input:DbRequest):Promise<DbReply>{
    const req=dbRequest.parse(input);
    if(req.kind==='agentAccess')return this.access.request(owner,req.operation);
    if(req.kind==='list')return this.list();
    if(req.kind==='exportCsv')return {kind:'csvExport',saved:await exportResultCsv(BrowserWindow.fromId(owner)!,req)};
    if(req.kind==='save'||req.kind==='test'){
      const p=req.profile,old=await this.load(p.id);
      const retained=old && endpoint(old)===endpoint(p) ? old : undefined;
      if(req.kind==='save'){
        if(p.ssh?.auth?.method==='key')p.ssh=await this.storeSshKeys(owner,p.ssh);
        let secret=retained?.secret,sessionPasswordId=retained?.sessionPasswordId;
        if(req.password!==undefined){
          secret=req.password ? await encryptDatabasePassword(req.password) : undefined;
          if(req.password && !secret && retained?.secret){
            // Pasting an unchanged password should preserve its working ciphertext.
            try {
              if(await this.password(retained)===req.password)secret=retained.secret;
            } catch { /* A replacement password can still be used for this run. */ }
          }
          sessionPasswordId=req.password && !secret ? randomUUID() : undefined;
        }
        await mkdir(this.directory,{mode:0o700,recursive:true});
        await writeJsonFile(this.file(p.id),{...p,secret,sessionPasswordId});
        if(sessionPasswordId && req.password)this.sessionPasswords.set(sessionPasswordId,req.password);
        if(old?.sessionPasswordId && old.sessionPasswordId!==sessionPasswordId)this.sessionPasswords.delete(old.sessionPasswordId);
        if(old && (old.projectId!==p.projectId || old.aiReadonlyAccount!==p.aiReadonlyAccount || endpoint(old)!==endpoint(p)))
          await this.access.profileChanged(p.id);
        const reply=await this.list();
        if(sessionPasswordId && req.password)reply.passwordForThisRun=true;
        return reply;
      }
      const password=req.password ?? await this.password(retained);
      const id=randomUUID();try {await this.open(owner,id,async()=>({profile:p,password}));return {kind:'ok'};}finally{this.close(id);}
    }
    if(req.kind==='cachedSchemas'){
      const p=await this.load(req.id);return {kind:'cachedSchemas',items:p?await this.cache(p).saved():[]};
    }
    if(req.kind==='open'){
      return this.open(owner,req.session,async()=>{
        const profile=await this.load(req.id);if(!profile)throw new Error('连接已删除。');
        const password=await this.password(profile);
        return {profile,password};
      });
    }
    if(!('session' in req))throw new Error('未知的数据库操作。');
    const s=this.sessions.get(req.session);
    if(s?.accessSession)throw new Error('请通过 AI 授权使用此连接。');
    if(req.kind==='close'){if(s?.owner===owner)this.close(req.session);return {kind:'ok'};}
    if(s?.owner!==owner || !s.client || !s.catalog)throw new Error('数据库已断连。');
    if(req.kind==='sqlHistory')return this.history.list(s.target!,req);
    if(req.kind==='exportFullCsv'){
      const destination=await chooseCsvPath(BrowserWindow.fromId(owner)!,req.name,'重新执行原查询并导出全部结果');
      if(!destination)return {kind:'csvExport',saved:false};
      if(this.sessions.get(req.session)!==s)throw new Error('数据库已断连。');
      return s.sql!.execute({...req,destination});
    }
    if(req.kind==='sql' || req.kind==='explain')return s.sql!.execute(req);
    if(req.kind==='cancelSql'){await s.sql!.cancel(req.run);return {kind:'ok'};}
    if(req.kind==='observation'){
      let targets=this.observations.get(owner);
      if(!targets){targets=new Map();this.observations.set(owner,targets);}
      let observation=targets.get(s.target!);
      if(!observation){observation=new StatementObservation();targets.set(s.target!,observation);}
      return observation.request(s.client,req.action);
    }
    if(req.kind==='statementStats')return statementStats(s.client,req);
    if(req.kind==='tableSpace' || req.kind==='indexSpace')return databaseSpace(s.client,req);
    if(req.kind==='activity'){
      const activity=await s.client.query<DbActivity>(`WITH sessions AS (SELECT pid, application_name AS application, state, backend_type, query_start,
        CASE WHEN state = 'active' THEN floor(extract(epoch FROM statement_timestamp()-query_start))::int END AS seconds,
        wait_event_type AS "waitType", wait_event AS "waitEvent",
        CASE WHEN state='active' OR wait_event_type='Lock' OR state IS NULL THEN pg_blocking_pids(pid) ELSE '{}'::int[] END AS blockers,
        CASE WHEN state IS NOT NULL AND state <> 'disabled' THEN query END AS sql
        FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
        ) SELECT pid, application, state, seconds, "waitType", "waitEvent", blockers, sql FROM sessions
        WHERE backend_type='client backend' OR backend_type IS NULL OR cardinality(blockers)>0
          OR pid IN (SELECT unnest(blockers) FROM sessions)
        ORDER BY (cardinality(blockers)>0) DESC, (state='active') DESC NULLS LAST, query_start, pid`);
      return {kind:'activity',sessions:activity.rows};
    }
    if(!s.catalog.schemas.includes(req.schema))throw new Error('Schema 不在当前连接的目录内。');
    if(req.kind==='schema'){
      const snapshot=await s.schemaCache!.refresh(s.client,req.schema,req.force);
      return !req.force && req.known===snapshot.version ? {kind:'ok'} : {kind:'schema',snapshot};
    }
    const snapshot=s.schemaCache!.get(req.schema) ?? await s.schemaCache!.refresh(s.client,req.schema);
    const tableInfo=snapshot.tables.find(t=>t.name===req.table);
    if(!tableInfo)throw new Error('该表不在当前连接的可读目录内。');
    const columns=tableInfo.columns;
    function columnRef(name:string) {
      const column=columns.find(col=>col.name===name);
      if(!column)throw new Error('该列已不存在，请刷新表。');
      const ref='r.'+escapeIdentifier(name);
      // JSON and XML have a text representation but no native ordering/equality operators.
      return {ref,comparable:/^(json|xml)(\[\])?$/.test(column.type) ? ref+'::text' : ref};
    }
    const names=columns.map(c=>'left(r.'+escapeIdentifier(c.name)+'::text,4097)');
    const table=escapeIdentifier(req.schema)+'.'+escapeIdentifier(req.table);
    if(req.kind==='record'){
      const predicate=req.keys.map((key,i)=>columnRef(key.column).ref+' = $'+(i+1)).join(' and ');
      const {rows}=await s.client.query<(string|null)[]>({rowMode:'array',text:'select '+names.join(',')+
        ' from '+table+' as r where '+predicate+' limit 2',values:req.keys.map(key=>key.value)});
      if(rows.length>1)throw new Error('关联条件匹配多条记录，请刷新表结构。');
      return {kind:'data',columns,rows,more:false};
    }
    const values:(string|number)[]=[dbPageSize+1,req.page*dbPageSize];
    let where='';
    if(req.filter){
      const {ref,comparable}=columnRef(req.filter.column);
      if(req.filter.op==='isNull')where=' where '+ref+' is null';
      else {
        values.push(req.filter.value);
        where=req.filter.op==='equals' ? ' where '+comparable+' = $3' : ' where strpos('+ref+'::text,$3) > 0';
      }
    }
    const order=columns.filter(c=>c.primary).map(c=>'r.'+escapeIdentifier(c.name));
    if(!order.length)order.push('r.tableoid','r.ctid');
    if(req.sort)order.unshift(columnRef(req.sort.column).comparable+' '+req.sort.direction+' nulls last');
    const data=await s.client.query<(string|null)[]>({rowMode:'array',text:'select '+names.join(',')+
      ' from '+table+' as r'+where+' order by '+order.join(',')+' limit $1 offset $2',values});
    return {kind:'data',columns:columns,rows:data.rows.slice(0,dbPageSize),more:data.rows.length>dbPageSize};
  }
}
