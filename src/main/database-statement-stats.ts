import {type Client,escapeIdentifier} from 'pg';
import type {DbReply,DbRequest,StatementStat} from '../contracts/database';

export async function statementStats(client:Client,{order,search,mine}:Extract<DbRequest,{kind:'statementStats'}>):Promise<Extract<DbReply,{kind:'statementStats'}>>{
  const extension=await client.query<{schema:string}>(`SELECT n.nspname AS schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_stat_statements'`);
  const schema=extension.rows[0]?.schema;
  const unavailable=(message:string)=>({kind:'statementStats' as const,rows:[],unavailable:message});
  if(!schema)return unavailable('当前库未安装 pg_stat_statements。');
  const sort={total:'total_exec_time',mean:'mean_exec_time',calls:'calls'}[order];
  try{
    const result=await client.query<StatementStat>(`SELECT pg_get_userbyid(userid) AS role,
      CASE WHEN queryid IS NOT NULL THEN query END AS sql, calls::text AS calls,
      total_exec_time AS total, mean_exec_time AS mean
      FROM ${escapeIdentifier(schema)}.pg_stat_statements AS s
      WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND (NOT $1::boolean OR userid=current_user::regrole)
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
