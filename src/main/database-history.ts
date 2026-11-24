import Database from 'better-sqlite3';
import type {DbReply,DbRequest,SqlHistoryEntry} from '../contracts/database';

export class DatabaseHistory {
  private connection?:Database.Database;
  constructor(private file:string){}
  private get db(){
    if(!this.connection){
      const db=new Database(this.file);
      db.exec(`CREATE TABLE IF NOT EXISTS executions (
        id INTEGER PRIMARY KEY,target TEXT NOT NULL,started INTEGER NOT NULL,elapsed INTEGER NOT NULL,status TEXT NOT NULL,sql TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS execution_history_target ON executions(target,started DESC,id DESC)`);
      this.connection=db;
    }
    return this.connection;
  }
  add(target:string,entry:Omit<SqlHistoryEntry,'id'>){
    this.db.prepare('INSERT INTO executions(target,started,elapsed,status,sql) VALUES (@target,@started,@elapsed,@status,@sql)')
      .run({target,...entry});
  }
  list(target:string,{search,from,until,page}:Extract<DbRequest,{kind:'sqlHistory'}>):Extract<DbReply,{kind:'sqlHistory'}>{
    const size=30;
    const rows=this.db.prepare<unknown[],SqlHistoryEntry>(`SELECT id,started,elapsed,status,sql FROM executions
      WHERE target=? AND started>=? AND started<? AND instr(lower(sql),lower(?))>0
      ORDER BY started DESC,id DESC LIMIT ? OFFSET ?`)
      .all(target,from??0,until??Number.MAX_SAFE_INTEGER,search,size+1,page*size);
    return {kind:'sqlHistory',entries:rows.slice(0,size),more:rows.length>size};
  }
}
