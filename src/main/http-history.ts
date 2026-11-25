import Database from 'better-sqlite3';
import {openSync,closeSync} from 'node:fs';
import {z} from 'zod';
import {historyFilter,type HttpHistoryDetail,type HttpHistoryItem,type HttpHistoryPage} from '../contracts/http-history';

type HistoryWrite=Omit<HttpHistoryDetail,'id'> & {requestId:string};
const summary='id,name,started,environmentId,environmentName,method,host,path,status,statusText,elapsed';

export class HttpHistory{
  private connection?:Database.Database;
  constructor(private readonly file:string){}
  private get db(){
    if(!this.connection){
      closeSync(openSync(this.file,'a',0o600));
      const db=new Database(this.file);
      db.exec(`CREATE TABLE IF NOT EXISTS history(
        id INTEGER PRIMARY KEY,requestId TEXT NOT NULL,name TEXT NOT NULL,started INTEGER NOT NULL,
        environmentId TEXT,environmentName TEXT NOT NULL,method TEXT NOT NULL,host TEXT NOT NULL,
        status INTEGER,statusText TEXT NOT NULL,elapsed INTEGER NOT NULL,body TEXT NOT NULL,truncated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_request ON history(requestId,started DESC,id DESC);
      CREATE INDEX IF NOT EXISTS history_env ON history(environmentId,started DESC,id DESC);`);
      if(!db.prepare("SELECT 1 FROM pragma_table_info('history') WHERE name='sentRequest'").get()){
        db.exec('ALTER TABLE history ADD COLUMN sentRequest TEXT');
      }
      if(!db.prepare("SELECT 1 FROM pragma_table_info('history') WHERE name='timing'").get()){
        db.exec('ALTER TABLE history ADD COLUMN timing TEXT');
      }
      if(!db.prepare("SELECT 1 FROM pragma_table_info('history') WHERE name='size'").get()){
        db.exec('ALTER TABLE history ADD COLUMN size TEXT');
      }
      if(!db.prepare("SELECT 1 FROM pragma_table_info('history') WHERE name='path'").get()){
        // Old rows only have a path if a redacted request snapshot was captured.
        db.function('archived_path',url=>typeof url==='string'?URL.parse(url)?.pathname??null:null);
        db.transaction(()=>{
          db.exec(`ALTER TABLE history ADD COLUMN path TEXT;
            UPDATE history SET path=archived_path(json_extract(sentRequest,'$.url')) WHERE sentRequest IS NOT NULL;`);
        })();
      }
      this.connection=db;
    }
    return this.connection;
  }
  add(entry:HistoryWrite){
    this.db.prepare(`INSERT INTO history(requestId,name,started,environmentId,environmentName,method,host,path,status,statusText,elapsed,body,truncated,sentRequest,timing,size)
      VALUES(@requestId,@name,@started,@environmentId,@environmentName,@method,@host,@path,@status,@statusText,@elapsed,@body,@truncated,@sentRequest,@timing,@size)`)
      .run({...entry,size:entry.size?JSON.stringify(entry.size):null,timing:entry.timing?JSON.stringify(entry.timing):null,sentRequest:entry.sentRequest?JSON.stringify(entry.sentRequest):null,truncated:Number(entry.truncated)});
  }
  list(input:unknown):HttpHistoryPage{
    const {requestId,environmentId,status,search,page}=historyFilter.parse(input);
    const terms:string[]=[],params:(string|number|null)[]=[];
    if(requestId){terms.push('requestId=?');params.push(requestId);}
    const where=()=>terms.length?' WHERE '+terms.join(' AND '):'';
    const environments=this.db.prepare<unknown[],{id:string|null;name:string}>(`SELECT environmentId AS id,environmentName AS name,max(history.id) AS lastId
      FROM history`+where()+' GROUP BY environmentId ORDER BY lastId DESC').all(...params);
    const statuses=this.db.prepare<unknown[],{status:number|null}>('SELECT DISTINCT status FROM history'+where()+' ORDER BY status').all(...params).map(row=>row.status);
    if(environmentId!==undefined){terms.push('environmentId IS ?');params.push(environmentId);}
    if(status!==undefined){terms.push('status IS ?');params.push(status);}
    if(search){
      terms.push('(instr(lower(name),lower(?))>0 OR instr(lower(path),lower(?))>0)');
      params.push(search,search);
    }
    const size=30;
    const rows=this.db.prepare<unknown[],HttpHistoryItem>('SELECT '+summary+' FROM history'+where()+' ORDER BY started DESC,id DESC LIMIT ? OFFSET ?')
      .all(...params,size+1,page*size);
    return {items:rows.slice(0,size),more:rows.length>size,environments,statuses};
  }
  detail(id:unknown):HttpHistoryDetail{
    const row=this.db.prepare<[number],Omit<HttpHistoryDetail,'sentRequest'|'timing'|'size'> & {sentRequest:string|null;timing:string|null;size:string|null}>('SELECT '+summary+',body,truncated,sentRequest,timing,size FROM history WHERE id=?')
      .get(z.number().int().positive().parse(id));
    if(!row)throw new Error('找不到这条请求历史。');
    return {...row,size:row.size?JSON.parse(row.size):undefined,timing:row.timing?JSON.parse(row.timing):undefined,sentRequest:row.sentRequest?JSON.parse(row.sentRequest):undefined,truncated:Boolean(row.truncated)};
  }
}
