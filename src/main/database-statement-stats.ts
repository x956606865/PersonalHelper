import {type Client,escapeIdentifier} from 'pg';
import type {DbReply,DbRequest,StatementStat} from '../contracts/database';

async function extension(client:Client){
  const result=await client.query<{schema:string;version:string}>(`/* reiPanel stats */ SELECT n.nspname AS schema,e.extversion AS version
    FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_stat_statements'`);
  return result.rows[0];
}

export async function statementStats(client:Client,{order,search,mine}:Extract<DbRequest,{kind:'statementStats'}>):Promise<Extract<DbReply,{kind:'statementStats'}>>{
  const schema=(await extension(client))?.schema;
  const unavailable=(message:string)=>({kind:'statementStats' as const,rows:[],unavailable:message});
  if(!schema)return unavailable('当前库未安装 pg_stat_statements。');
  const sort={total:'total_exec_time',mean:'mean_exec_time',calls:'calls'}[order];
  try{
    const result=await client.query<StatementStat>(`/* reiPanel stats */ SELECT pg_get_userbyid(userid) AS role,
      CASE WHEN queryid IS NOT NULL THEN query END AS sql, calls::text AS calls,
      total_exec_time AS total, mean_exec_time AS mean
      FROM ${escapeIdentifier(schema)}.pg_stat_statements AS s
      WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND (NOT $1::boolean OR userid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user))
        AND ($2::text='' OR (queryid IS NOT NULL AND strpos(lower(query),lower($2))>0))
      ORDER BY s.${sort} DESC, userid, queryid LIMIT 50`,[mine??false,search??'']);
    return {kind:'statementStats',rows:result.rows};
  }catch(error){
    switch((error as {code?:string}).code){
      case '55000':return unavailable('扩展已安装，服务端尚未预加载 pg_stat_statements。');
      case '42501':return unavailable('当前账号没有读取 pg_stat_statements 的权限。');
      case '42703':return unavailable('当前扩展版本缺少执行耗时统计列。');
      default:throw error;
    }
  }
}

type Observation=Extract<DbReply,{kind:'observation'}>;
interface Counter {key:string;since:string|null;calls:string;total:number}
interface SampleRow extends Counter {role:string;sql:string|null}
interface Sample {time:number;epoch:string;rows:SampleRow[]}

async function sample(client:Client,showText:boolean):Promise<Sample>{
  const ext=await extension(client);
  if(!ext)throw new Error('当前库未安装 pg_stat_statements。');
  const schema=escapeIdentifier(ext.schema);
  const [major,minor]=ext.version.split('.').map(Number);
  const atLeast=(n:number)=>major!>1 || (major===1 && minor!>=n);
  // 1.9 added top-level identity and reset/eviction counters; 1.11 added per-entry start time.
  const info=atLeast(9)?`(SELECT concat(stats_reset::text,'/',dealloc) FROM ${schema}.pg_stat_statements_info)`:"''";
  const context=await client.query<{epoch:string;time:string}>(`/* reiPanel stats */ SELECT
    concat((SELECT oid FROM pg_database WHERE datname=current_database()),'/',${info}) AS epoch,
    (extract(epoch FROM statement_timestamp())*1000)::bigint::text AS time`);
  const result=await client.query<SampleRow>(`/* reiPanel stats */ SELECT concat(userid,'/',queryid,'/',${atLeast(9)?'toplevel':'true'}) AS key,
    pg_get_userbyid(userid) AS role, query AS sql, calls::text, total_exec_time AS total,
    ${atLeast(11)?'stats_since::text':'NULL::text'} AS since
    FROM ${schema}.pg_stat_statements($1) WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
    AND queryid IS NOT NULL`,[showText]);
  return {time:Number(context.rows[0]!.time),epoch:context.rows[0]!.epoch,rows:result.rows};
}

export class StatementObservation {
  private baseline?:{epoch:string;counters:Map<string,Counter>};
  private state:Observation={kind:'observation',rows:[]};
  private pending?:Promise<Observation>;

  async request(client:Client,action:'status'|'start'|'end'){
    if(this.pending)return this.pending;
    if(action==='status' || (action==='start' && this.baseline) || (action==='end' && !this.baseline))return this.state;
    this.pending=this.capture(client,action);
    try{return await this.pending;}finally{this.pending=undefined;}
  }
  private async capture(client:Client,action:'start'|'end'){
    const snapshot=await sample(client,action==='end');
    if(action==='start'){
      this.baseline={epoch:snapshot.epoch,counters:new Map(snapshot.rows.map(row=>[row.key,row]))};
      this.state={kind:'observation',started:snapshot.time,rows:[]};
    }else{
      const baseline=this.baseline!;
      const rows:StatementStat[]=[];
      const endKeys=new Set(snapshot.rows.map(row=>row.key));
      let incomplete=baseline.epoch!==snapshot.epoch || [...baseline.counters.keys()].some(key=>!endKeys.has(key));
      for(const row of snapshot.rows){
        const before=baseline.counters.get(row.key);
        const calls=BigInt(row.calls)-BigInt(before?.calls ?? '0');
        const total=row.total-(before?.total ?? 0);
        if((before && before.since!==row.since) || calls<0n || total<0){incomplete=true;break;}
        if(!calls || row.sql?.startsWith('/* reiPanel stats */'))continue;
        rows.push({role:row.role,sql:row.sql,calls:String(calls),total,mean:total/Number(calls)});
      }
      this.state={kind:'observation',started:this.state.started,ended:snapshot.time,
        rows:incomplete?[]:rows.sort((a,b)=>b.total-a.total).slice(0,50),
        unavailable:incomplete?'统计计数在观测期间已重置或回收，请重新观测。':undefined};
      this.baseline=undefined;
    }
    return this.state;
  }
}
