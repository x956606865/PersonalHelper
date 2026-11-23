import {Client,type ClientConfig} from 'pg';
import Cursor from 'pg-cursor';
import type {DbReply,DbRequest} from '../contracts/database';

type SqlRequest=Extract<DbRequest,{kind:'sql'}>;
type Result=Extract<DbReply,{kind:'sql'}>;
interface Run {id:string;pid?:number;cancelled:boolean}

export class DatabaseSql {
  private active?:Run;
  constructor(private config:ClientConfig,private control:Client){}

  async cancel(id?:string){
    const run=this.active;
    if(!run || (id && run.id!==id))return;
    run.cancelled=true;
    if(run.pid)await this.control.query('SELECT pg_catalog.pg_terminate_backend($1)',[run.pid]);
  }

  async execute({sql,limit,run:id}:SqlRequest):Promise<DbReply>{
    if(this.active)throw new Error('当前连接已有查询正在执行。');
    const run:Run={id,cancelled:false};
    this.active=run;
    const client=new Client({...this.config,application_name:'reiPanel SQL'});
    // This connection is disposable. The catalog connection remains available for cancellation.
    client.on('error',()=>{});
    try{
      await client.connect();
      await client.query('BEGIN READ ONLY');
      run.pid=(await client.query<{pid:number}>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]!.pid;
      if(run.cancelled)return {kind:'cancelled'};
      // Let PostgreSQL parse a single preparable statement. Transaction control and batches
      // cannot escape the transaction. Actual data writes are rejected by BEGIN READ ONLY.
      const parse={text:'PREPARE reipanel_query AS '+sql,queryMode:'extended'};
      await client.query(parse);
      if(run.cancelled)return {kind:'cancelled'};
      const cursor=client.query(new Cursor<(string|null)[]>(sql,[],{rowMode:'array',types:{getTypeParser:()=>(value:string)=>value}}));
      const result=await new Promise<Result>((resolve,reject)=>{
        cursor.read(limit+1,(error,rows,metadata)=>{
          if(error){reject(error);return;}
          resolve({kind:'sql',columns:metadata.fields.map(f=>f.name),rows:rows.slice(0,limit),more:rows.length>limit});
        });
      });
      return run.cancelled?{kind:'cancelled'}:result;
    }catch(e){
      if(run.cancelled)return {kind:'cancelled'};
      if((e as {code?:string}).code==='25006')throw new Error('只读事务拒绝写入（25006）。');
      throw e;
    }finally{
      // Closing the dedicated connection releases its cursor and rolls back the transaction.
      run.pid=undefined;
      await client.end().catch(()=>{});
      this.active=undefined;
    }
  }
}
