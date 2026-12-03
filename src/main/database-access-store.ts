import Database from 'better-sqlite3';
import {chmodSync,openSync,closeSync,existsSync} from 'node:fs';
import {statfs} from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {defaultMcpCredentialId,type McpCredential} from '../contracts/database-access';
import type {AccessAudit,AccessGrant,AccessResult,ScriptRun,ScriptRunAudit} from '../contracts/database-access';

export class AccessStore {
  private connection?:Database.Database;
  constructor(private file:string,private grantsChanged?:()=>void){}
  private get db(){
    if(!this.connection){
      closeSync(openSync(this.file,'a',0o600));chmodSync(this.file,0o600);
      const db=new Database(this.file);
      db.exec(`CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS script_runs(id TEXT PRIMARY KEY,grant_id TEXT NOT NULL,record TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS script_runs_by_grant ON script_runs(grant_id);
        UPDATE script_runs SET record=json_set(record,'$.status',
          CASE json_extract(record,'$.status') WHEN 'stopping' THEN 'stopped' ELSE 'cancelled' END)
          WHERE json_extract(record,'$.status') IN ('pending','running','stopping');
        CREATE TABLE IF NOT EXISTS mcp_config(id INTEGER PRIMARY KEY CHECK(id=1),port INTEGER NOT NULL,token TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS mcp_credentials(id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT UNIQUE);
        CREATE UNIQUE INDEX IF NOT EXISTS mcp_active_names ON mcp_credentials(name COLLATE NOCASE) WHERE token IS NOT NULL;
        CREATE TABLE IF NOT EXISTS mcp_restore(id INTEGER PRIMARY KEY CHECK(id=1), running INTEGER NOT NULL, profiles TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS write_policies(target TEXT, relation TEXT, PRIMARY KEY(target,relation));
        CREATE TABLE IF NOT EXISTS reads(id INTEGER PRIMARY KEY,grant_id TEXT NOT NULL,summary TEXT NOT NULL,result TEXT);
        CREATE TABLE IF NOT EXISTS read_batches(read_id INTEGER, first_row INTEGER, end_row INTEGER, rows TEXT NOT NULL, PRIMARY KEY(read_id,first_row));
        UPDATE reads SET summary=json_set(summary,'$.outcome','cancelled','$.error','工作台已关闭。')
          WHERE json_extract(summary,'$.outcome')='running';
        CREATE INDEX IF NOT EXISTS reads_by_grant ON reads(grant_id,id)`);
      if(!db.prepare("SELECT 1 FROM pragma_table_info('mcp_credentials') WHERE name='profiles'").get())
        db.exec('ALTER TABLE mcp_credentials ADD COLUMN profiles TEXT');
      db.transaction(()=>{
        db.prepare(`INSERT OR IGNORE INTO mcp_credentials(id,name,token) SELECT ?,'默认客户端',token FROM mcp_config WHERE token<>''`).run(defaultMcpCredentialId);
        db.prepare("UPDATE mcp_config SET token='' WHERE token<>''").run();
      })();
      this.connection=db;
      // An MCP endpoint and its capabilities belong to one workbench run.
      for(const grant of this.list())if(grant.status==='pending'||grant.status==='active')
        this.save({...grant,status:'revoked',ended:Date.now(),roleState:grant.role?'cleanupPending':undefined,
          extensions:grant.extensions?.map(e=>e.status==='pending'?{...e,status:'closed',decided:Date.now()}:e)});
    }
    return this.connection;
  }
  mcpConfig(){return this.db.prepare<[],{port:number}>('SELECT port FROM mcp_config WHERE id=1').get();}
  saveMcpPort(port:number){
    this.db.transaction(()=>{
      this.db.prepare("INSERT INTO mcp_config VALUES (1,?,'')").run(port);
      this.addCredential('默认客户端',null,defaultMcpCredentialId);
    })();
  }
  addCredential(name:string,profiles:string[]|null=null,id:string=randomUUID()){
    if(this.db.prepare('SELECT 1 FROM mcp_credentials WHERE name=? COLLATE NOCASE AND token IS NOT NULL').get(name))throw new Error('已有同名客户端凭据。');
    this.db.prepare('INSERT INTO mcp_credentials(id,name,token,profiles) VALUES (?,?,?,?)').run(id,name,randomBytes(32).toString('base64url'),profiles && JSON.stringify(profiles));
  }
  setCredentialProfiles(id:string,profiles:string[]|null){
    if(!this.db.prepare('UPDATE mcp_credentials SET profiles=? WHERE id=? AND token IS NOT NULL').run(profiles && JSON.stringify(profiles),id).changes)
      throw new Error('客户端凭据已停用或不存在。');
  }
  credentialProfiles(id:string):string[]|null{
    const row=this.db.prepare<[string],{profiles:string|null}>('SELECT profiles FROM mcp_credentials WHERE id=? AND token IS NOT NULL').get(id);
    if(!row)throw new Error('客户端凭据已停用或不存在。');
    return row.profiles===null?null:JSON.parse(row.profiles);
  }
  credentials(){
    return this.db.prepare<[],McpCredential & {enabled:number;profiles:string|null}>('SELECT id,name,profiles,token IS NOT NULL AS enabled FROM mcp_credentials ORDER BY rowid').all()
      .map(row=>({...row,enabled:!!row.enabled,profiles:row.profiles===null?null:JSON.parse(row.profiles) as string[]}));
  }
  credentialForToken(token:string){return this.db.prepare<[string],McpCredential>('SELECT id,name FROM mcp_credentials WHERE token=?').get(token);}
  credentialToken(id:string){
    const token=this.db.prepare<[string],{token:string|null}>('SELECT token FROM mcp_credentials WHERE id=?').get(id)?.token;
    if(!token)throw new Error('客户端凭据已停用或不存在。');
    return token;
  }
  disableCredential(id:string){this.db.prepare('UPDATE mcp_credentials SET token=NULL WHERE id=?').run(id);}
  mcpRestore(){
    if(!this.connection && !existsSync(this.file))return;
    const row=this.db.prepare<[],{running:number;profiles:string}>('SELECT running,profiles FROM mcp_restore WHERE id=1').get();
    return row && {running:!!row.running,profiles:JSON.parse(row.profiles) as string[]};
  }
  rememberMcp(value:{running:boolean;profiles:string[]}|undefined){
    if(value)this.db.prepare('INSERT OR REPLACE INTO mcp_restore VALUES (1,?,?)').run(Number(value.running),JSON.stringify(value.profiles));
    else this.db.prepare('DELETE FROM mcp_restore WHERE id=1').run();
  }
  allows(target:string,relation:string){
    return !!this.db.prepare('SELECT 1 FROM write_policies WHERE target=? AND relation=?').get(target,relation);
  }
  policies(target:string){
    return new Set(this.db.prepare<[string],{relation:string}>('SELECT relation FROM write_policies WHERE target=?').all(target).map(r=>r.relation));
  }
  policy(target:string,relation:string,confirm:boolean){
    this.db.prepare(confirm?'INSERT OR IGNORE INTO write_policies VALUES (?,?)':'DELETE FROM write_policies WHERE target=? AND relation=?').run(target,relation);
  }
  grantTableStats(){
    const count=this.db.prepare<[],{n:number}>('SELECT count(*) AS n FROM grants').get()!.n;
    const latest=this.db.prepare<[],{updated:number}>("SELECT coalesce(json_extract(record,'$.ended'),json_extract(record,'$.decided'),json_extract(record,'$.created')) AS updated FROM grants ORDER BY rowid DESC LIMIT 1").get();
    return {count,updated:latest?.updated??0};
  }
  save(grant:AccessGrant){
    this.db.prepare('INSERT OR REPLACE INTO grants VALUES (?,?)').run(grant.id,JSON.stringify(grant));
    this.grantsChanged?.();
  }
  saveScript({stdout:_stdout,stderr:_stderr,...audit}:ScriptRun){
    this.db.prepare(`INSERT INTO script_runs(id,grant_id,record) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET record=excluded.record`).run(audit.id,audit.grantId,JSON.stringify(audit));
  }
  scripts(grant:string):ScriptRunAudit[]{
    return this.db.prepare<[string],{record:string}>('SELECT record FROM script_runs WHERE grant_id=? ORDER BY rowid DESC')
      .all(grant).map(row=>JSON.parse(row.record) as ScriptRunAudit);
  }
  list():AccessGrant[]{
    return this.db.prepare<[],{record:string}>('SELECT record FROM grants ORDER BY rowid DESC').all().map(row=>JSON.parse(row.record) as AccessGrant);
  }
  add(id:string,entry:Omit<AccessAudit,'id'>,result?:AccessResult){
    const inserted=this.db.prepare('INSERT INTO reads(grant_id,summary,result) VALUES (?,?,?)').run(id,JSON.stringify(entry),result?JSON.stringify(result):null);
    return Number(inserted.lastInsertRowid);
  }
  async append(id:number,first:number,rows:AccessResult['rows']){
    const data=JSON.stringify(rows);
    try{
      const disk=await statfs(this.file);
      // Leave room for SQLite's journal and the final audit status.
      if(disk.bavail*disk.bsize < Buffer.byteLength(data)+16*1024*1024)
        throw new Error('可用磁盘空间不足。');
      this.db.transaction(()=>{
        this.db.prepare('INSERT INTO read_batches VALUES (?,?,?,?)').run(id,first,first+rows.length,data);
        this.db.prepare("UPDATE reads SET summary=json_set(summary,'$.rows',?) WHERE id=?").run(first+rows.length,id);
      })();
    }catch(error){
      throw new Error('结果留档中断，已保存 '+first+' 行。'+(error instanceof Error?error.message:String(error)));
    }
  }
  finish(id:number,entry:Omit<AccessAudit,'id'>){
    this.db.transaction(()=>{
      // A socket write can fail after the batch was archived. Keep completed deliveries.
      if(entry.outcome!=='success')this.db.prepare('DELETE FROM read_batches WHERE read_id=? AND first_row>=?').run(id,entry.rows);
      this.db.prepare("UPDATE reads SET summary=?,result=json_set(result,'$.more',json(?)) WHERE id=?")
        .run(JSON.stringify(entry),JSON.stringify(entry.outcome!=='success'),id);
    })();
  }
  history(grant:string):AccessAudit[]{
    return this.db.prepare<[string],{id:number;summary:string}>('SELECT id,summary FROM reads WHERE grant_id=? ORDER BY id DESC').all(grant)
      .map(row=>({...JSON.parse(row.summary),id:row.id}));
  }
  queryEvidence(grant:string,queryRef:number,row?:number){
    const entry=this.db.prepare<[string,number],{summary:string;result:string}>(`
      SELECT summary,result FROM reads WHERE grant_id=? AND id=? AND result IS NOT NULL
        AND coalesce(json_extract(summary,'$.operation'),'query')='query'
        AND json_extract(summary,'$.scriptRunId') IS NULL`).get(grant,queryRef);
    if(!entry)throw new Error('本任务没有这条查询结果。');
    const {sql,params,started}=JSON.parse(entry.summary) as AccessAudit;
    const result=this.result(queryRef, row===undefined?0:row-1);
    const total=result.total??result.rows.length;
    if(row!==undefined && row>total)throw new Error('行号超出本次留档范围。');
    return {queryRef,queriedAt:new Date(started).toISOString(),
      temporalScope:'仅记录原查询当时返回的行。查询之后的变化和当前状态均未核实。',
      sql,params,columns:result.columns,rows:row===undefined?result.rows:[result.rows[0]],
      firstRow:row??1,archivedRows:total,more:result.more || (row===undefined && result.rows.length<total)};
  }
  scriptEvidence(grant:string,run:string,query:number,offset:number){
    const row=this.db.prepare<[string,string,number],{id:number;summary:string;result:string|null;total:number}>(`
      SELECT id,summary,result,count(*) OVER () AS total FROM reads
      WHERE grant_id=? AND json_extract(summary,'$.scriptRunId')=?
        AND json_extract(summary,'$.operation')='query'
      ORDER BY id LIMIT 1 OFFSET ?`).get(grant,run,query-1);
    if(!row){
      if(query!==1 || offset!==0)throw new Error('没有这一页脚本查询记录。');
      return {queryCount:0};
    }
    const {sql,params,outcome,error}=JSON.parse(row.summary) as AccessAudit;
    const header=row.result?JSON.parse(row.result) as AccessResult:null;
    const record={sql,params,outcome,error,result:header};
    // Preserve the evidence tool's character-offset API without materializing a large archive.
    const db=this.db;
    function* fragments(){
      if(header?.total===undefined){yield JSON.stringify(record);return;}
      yield JSON.stringify({sql,params,outcome,error}).slice(0,-1)+',"result":{"columns":'+JSON.stringify(header.columns)+',"rows":[';
      let first=true;
      for(const batch of db.prepare<[number],{rows:string}>('SELECT rows FROM read_batches WHERE read_id=? ORDER BY first_row').iterate(row!.id)){
        yield (first?'':',')+batch.rows.slice(1,-1);first=false;
      }
      yield '],"more":'+header.more+'}}';
    }
    const size=12000;
    let position=0,fragment='';
    for(const part of fragments()){
      if(position+part.length>offset)fragment+=part.slice(Math.max(0,offset-position),offset+size+1-position);
      position+=part.length;
      if(fragment.length>size)break;
    }
    if(!fragment)throw new Error('留档内容偏移超出范围。');
    if(!offset && fragment.length<=size)return {queryCount:row.total,query,record:JSON.parse(fragment)};
    return {queryCount:row.total,query,fragment:fragment.slice(0,size),nextOffset:fragment.length>size?offset+size:null};
  }
  result(id:number,offset=0):AccessResult{
    const row=this.db.prepare<[number],{result:string|null;total:number}>("SELECT result,json_extract(summary,'$.rows') AS total FROM reads WHERE id=?").get(id);
    if(!row?.result)throw new Error('此操作没有返回数据。');
    const header=JSON.parse(row.result) as AccessResult;
    if(header.total===undefined)return offset?{...header,rows:header.rows.slice(offset),total:row.total}:header;
    const end=offset+100;
    const rows:AccessResult['rows']=[];
    for(const batch of this.db.prepare<[number,number,number],{first_row:number;rows:string}>(
      'SELECT first_row,rows FROM read_batches WHERE read_id=? AND first_row<? AND end_row>? ORDER BY first_row').iterate(id,end,offset)){
      rows.push(...(JSON.parse(batch.rows) as AccessResult['rows']).slice(Math.max(0,offset-batch.first_row),end-batch.first_row));
    }
    return {columns:header.columns,rows,offset,total:row.total,more:header.more};
  }
}
