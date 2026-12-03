import {Client,type FieldDef,type ClientConfig} from 'pg';
import Cursor from 'pg-cursor';
import {sqlTokens} from '../contracts/sql-tokens';
import {writeFullCsv} from './database-csv';
import type {DbReply,DbRequest,PlanStep,SqlHistoryEntry} from '../contracts/database';

interface PgPlan {
  'Node Type':string;'Relation Name'?:string;Schema?:string;'Index Name'?:string;'Plan Rows'?:number;Plans?:PgPlan[];
}

function planSteps(root:PgPlan){
  const steps:PlanStep[]=[];
  function visit(node:PgPlan,depth:number){
    steps.push({depth,type:node['Node Type'],relation:node['Relation Name'],schema:node.Schema,index:node['Index Name'],rows:node['Plan Rows']});
    for(const child of node.Plans??[])visit(child,depth+1);
  }
  visit(root,0);
  return steps;
}
type SqlRequest=Extract<DbRequest,{kind:'sql'|'explain'}> | (Extract<DbRequest,{kind:'exportFullCsv'}> & {destination:string});
interface Run {pid?:number;cancelled:boolean}

type Row=(string|null)[];
function readBatch(cursor:Cursor<Row>,size:number){
  return new Promise<{columns:string[];fields:FieldDef[];rows:Row[];command:string;rowCount:number|null}>((resolve,reject)=>{
    cursor.read(size,(error,rows,metadata)=>{
      if(error){reject(error);return;}
      resolve({fields:metadata.fields,columns:metadata.fields.map(field=>field.name),command:metadata.command,rowCount:metadata.rowCount,rows});
    });
  });
}

export async function readSqlPreview(client:Client,sql:string,limit:number,run:Run,params:(number|string|boolean|null)[]=[],onFields?:(fields:FieldDef[])=>void):Promise<DbReply>{
  let bytes=0,complete=0,sizeLimited=false;
  // Keep complete rows only. pg-cursor calls this parser before retaining each field.
  const parse=(value:string)=>{
    if(sizeLimited)return '';
    const size=Buffer.byteLength(value);
    bytes+=size;
    if(complete<limit && (size>1024*1024 || bytes>4*1024*1024)){
      sizeLimited=true;
      return '';
    }
    return complete===limit?'':value;
  };
  const cursor=client.query(new Cursor<Row>(sql,params,{rowMode:'array',types:{getTypeParser:()=>parse}}));
  cursor.on('row',()=>{if(!sizeLimited)complete++;});
  const rows:Row[]=[];
  while(!run.cancelled){
    const size=Math.min(32,limit+1-rows.length);
    const batch=await readBatch(cursor,size);
    rows.push(...batch.rows.slice(0,Math.min(complete,limit)-rows.length));
    if(sizeLimited || complete>limit || batch.rows.length<size){
      onFields?.(batch.fields);
      await cursor.close();
      return run.cancelled?{kind:'cancelled'}:{kind:'sql',command:batch.command??undefined,rowCount:batch.rowCount??undefined,columns:batch.columns,rows,more:sizeLimited || complete>limit,sizeLimited};
    }
  }
  return {kind:'cancelled'};
}

export class DatabaseSql {
  private active=new Map<string,Run>();
  constructor(private config:ClientConfig,private control:Client,private record:(entry:Omit<SqlHistoryEntry,'id'>)=>void,private schema?:string){}

  async cancel(id?:string){
    const runs=id===undefined?Array.from(this.active.values()):[this.active.get(id)];
    const pids:number[]=[];
    for(const run of runs){
      if(!run)continue;
      run.cancelled=true;
      if(run.pid)pids.push(run.pid);
    }
    if(pids.length)await this.control.query('SELECT pg_catalog.pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid',[pids]);
  }

  async execute(request:SqlRequest):Promise<DbReply>{
    if(this.active.has(request.run))throw new Error('此查询正在执行。');
    if(request.kind==='explain')return this.runQuery(request);
    const started=Date.now(),begin=performance.now();
    const save=(status:SqlHistoryEntry['status'])=>this.record({sql:request.sql,started,elapsed:Math.round(performance.now()-begin),status});
    let result:DbReply;
    try{result=await this.runQuery(request);}
    catch(error){
      try{save('failed');}catch{throw new Error(String(error)+'（执行历史保存失败）');}
      throw error;
    }
    const cancelled=result.kind==='cancelled';
    try{save(cancelled?'cancelled':'success');}
    catch{if(result.kind==='sql' || result.kind==='fullCsv' || result.kind==='cancelled')result.historyWarning='本机执行历史保存失败。';}
    return result;
  }

  private async runQuery(request:SqlRequest):Promise<DbReply>{
    const {sql,run:id}=request;
    const run:Run={cancelled:false};
    this.active.set(id,run);
    const client=new Client({...this.config,application_name:'reiPanel SQL'});
    // This connection is disposable. The catalog connection remains available for cancellation.
    client.on('error',()=>{});
    try{
      await client.connect();
      const manual=request.kind==='sql';
      let keyword='';
      for(const token of sqlTokens(sql)){
        if(!token.comment && token.raw!==';'){keyword=token.raw.toUpperCase();break;}
      }
      if(!keyword)throw new Error('请选择一条 SQL 语句。');
      if(manual && ['BEGIN','START','COMMIT','END','ROLLBACK','ABORT','SAVEPOINT','RELEASE'].includes(keyword))
        throw new Error('编辑器每次独立执行并提交一条 SQL，不支持跨次执行事务控制语句。');
      if(manual && keyword==='COPY' && Array.from(sqlTokens(sql)).some(t=>/^(STDIN|STDOUT)$/i.test(t.raw)))
        throw new Error('SQL 编辑器不支持 COPY 的标准输入输出流。');
      // Row previews can stop early. Commit their transaction explicitly, including any deferred constraints.
      // Utility statements such as VACUUM run at top level on the disposable connection.
      const transactional=!manual || ['SELECT','WITH','TABLE','VALUES','INSERT','UPDATE','DELETE','MERGE','('].includes(keyword);
      if(transactional)await client.query(manual?'BEGIN':'BEGIN READ ONLY');
      if(this.schema)await client.query("SELECT pg_catalog.set_config('search_path',pg_catalog.quote_ident($1),false)",[this.schema]);
      run.pid=(await client.query<{pid:number}>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]!.pid;
      if(run.cancelled)return {kind:'cancelled'};
      if(manual){
        const result=await readSqlPreview(client,sql,request.limit,run);
        if(run.cancelled || result.kind==='cancelled')return {kind:'cancelled'};
        if(transactional){
          run.pid=undefined; // Cancellation can no longer roll back once COMMIT is sent.
          await client.query('COMMIT');
        }
        return result;
      }
      const parse={text:'PREPARE reipanel_query AS '+sql,queryMode:'extended'};
      await client.query(parse);
      if(run.cancelled)return {kind:'cancelled'};
      if(request.kind==='explain'){
        if(request.values?.length===0){
          const params=await client.query<{types:string[]}>(`SELECT parameter_types::text[] AS types
            FROM pg_catalog.pg_prepared_statements WHERE name='reipanel_query'`);
          const types=params.rows[0]!.types;
          if(types.length)return {kind:'planParameters',types};
        }
        // PREPARE above validates the single statement. Bind sample values through the
        // protocol so PostgreSQL plans with their inferred types, including quoted text.
        const prefix='EXPLAIN (FORMAT JSON, VERBOSE TRUE, ANALYZE FALSE) ';
        const plan=await client.query<{'QUERY PLAN':{Plan:PgPlan}[]}>(request.values?.length
          ? {text:prefix+sql,values:request.values}
          : prefix+'EXECUTE reipanel_query');
        const root=plan.rows[0]?.['QUERY PLAN']?.[0]?.Plan;
        if(!root)throw new Error('PostgreSQL 未返回预计执行计划。');
        return run.cancelled?{kind:'cancelled'}:{kind:'plan',steps:planSteps(root)};
      }
      const batchSize=1000;
      const cursor=client.query(new Cursor<(string|null)[]>(sql,[],{rowMode:'array',types:{getTypeParser:()=>(value:string)=>value}}));
      const first=await readBatch(cursor,batchSize);
      if(run.cancelled)return {kind:'cancelled'};
      return await writeFullCsv(request.destination,cursor,first.columns,first.rows,batchSize,()=>run.cancelled);
    }catch(e){
      if(run.cancelled && run.pid!==undefined)return {kind:'cancelled'};
      if((e as {code?:string}).code==='25006')throw new Error('只读事务拒绝写入（25006）。');
      throw e;
    }finally{
      // Closing releases the cursor and rolls back any uncommitted transaction.
      run.pid=undefined;
      await client.end().catch(()=>{});
      this.active.delete(id);
    }
  }
}
