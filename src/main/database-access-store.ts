import Database from 'better-sqlite3';
import {chmodSync,openSync,closeSync} from 'node:fs';
import type {AccessAudit,AccessGrant,AccessResult,ScriptRun,ScriptRunAudit} from '../contracts/database-access';

export class AccessStore {
  private connection?:Database.Database;
  constructor(private file:string){}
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
        CREATE TABLE IF NOT EXISTS write_policies(target TEXT, relation TEXT, PRIMARY KEY(target,relation));
        CREATE TABLE IF NOT EXISTS reads(id INTEGER PRIMARY KEY,grant_id TEXT NOT NULL,summary TEXT NOT NULL,result TEXT);
        CREATE INDEX IF NOT EXISTS reads_by_grant ON reads(grant_id,id)`);
      this.connection=db;
      // An MCP endpoint and its capabilities belong to one workbench run.
      for(const grant of this.list())if(grant.status==='pending'||grant.status==='active')
        this.save({...grant,status:'revoked',ended:Date.now(),roleState:grant.role?'cleanupPending':undefined,
          extensions:grant.extensions?.map(e=>e.status==='pending'?{...e,status:'closed',decided:Date.now()}:e)});
    }
    return this.connection;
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
  save(grant:AccessGrant){
    this.db.prepare('INSERT OR REPLACE INTO grants VALUES (?,?)').run(grant.id,JSON.stringify(grant));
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
    const result=JSON.parse(entry.result) as AccessResult;
    if(row!==undefined && row>result.rows.length)throw new Error('行号超出本次留档范围。');
    return {queryRef,queriedAt:new Date(started).toISOString(),
      temporalScope:'仅记录原查询当时返回的行。查询之后的变化和当前状态均未核实。',
      sql,params,columns:result.columns,rows:row===undefined?result.rows:[result.rows[row-1]],
      firstRow:row??1,archivedRows:result.rows.length,more:result.more};
  }
  scriptEvidence(grant:string,run:string,query:number,offset:number){
    const row=this.db.prepare<[string,string,number],{summary:string;result:string|null;total:number}>(`
      SELECT summary,result,count(*) OVER () AS total FROM reads
      WHERE grant_id=? AND json_extract(summary,'$.scriptRunId')=?
        AND json_extract(summary,'$.operation')='query'
      ORDER BY id LIMIT 1 OFFSET ?`).get(grant,run,query-1);
    if(!row){
      if(query!==1 || offset!==0)throw new Error('没有这一页脚本查询记录。');
      return {queryCount:0};
    }
    const {sql,params,outcome,error}=JSON.parse(row.summary) as AccessAudit;
    const record={sql,params,outcome,error,result:row.result?JSON.parse(row.result) as AccessResult:null};
    const text=JSON.stringify(record);
    const pageSize=12000;
    if(offset>=text.length)throw new Error('留档内容偏移超出范围。');
    if(offset===0 && text.length<=pageSize)return {queryCount:row.total,query,record};
    const end=Math.min(offset+pageSize,text.length);
    return {queryCount:row.total,query,fragment:text.slice(offset,end),nextOffset:end<text.length?end:null};
  }
  result(id:number):AccessResult{
    const row=this.db.prepare<[number],{result:string|null}>('SELECT result FROM reads WHERE id=?').get(id);
    if(!row?.result)throw new Error('此操作没有返回数据。');
    return JSON.parse(row.result);
  }
}
