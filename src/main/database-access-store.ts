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
    this.db.prepare('INSERT INTO reads(grant_id,summary,result) VALUES (?,?,?)').run(id,JSON.stringify(entry),result?JSON.stringify(result):null);
  }
  history(grant:string):AccessAudit[]{
    return this.db.prepare<[string],{id:number;summary:string}>('SELECT id,summary FROM reads WHERE grant_id=? ORDER BY id DESC').all(grant)
      .map(row=>({...JSON.parse(row.summary),id:row.id}));
  }
  result(id:number):AccessResult{
    const row=this.db.prepare<[number],{result:string|null}>('SELECT result FROM reads WHERE id=?').get(id);
    if(!row?.result)throw new Error('此操作没有返回数据。');
    return JSON.parse(row.result);
  }
}
