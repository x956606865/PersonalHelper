import {escapeIdentifier as ident,type Client} from 'pg';
import {parse,type Expr} from 'pgsql-ast-parser';
import {updateFields,type ApprovedTable,type AccessTable,type UpdateFields} from '../contracts/database-access';

// Convert the caller's statement into the same structured proposal used by MCP.
export function parseReviewedUpdate(sql:string,params:(string|null)[],approved:ApprovedTable[]){
  const unsupported=():never=>{throw new Error('仅支持按完整主键更新一行，请使用字段赋值和主键等值条件。');};
  const statements=parse(sql,{locationTracking:true}),stmt=statements[0];
  if(statements.length!==1 || stmt?.type!=='update' || !stmt.where || stmt.returning || stmt.from || stmt.table.alias)return unsupported();
  const matches=approved.filter(t=>t.name===stmt.table.name && (!stmt.table.schema || t.schema===stmt.table.schema));
  if(matches.length!==1 || matches[0]!.mode!=='propose_update')throw new Error('此表未获逐条更新审批权限。');
  const used=new Set<number>();
  function value(e:Expr){
    if(e.type==='parameter'){
      const index=Number(e.name.slice(1))-1;
      if(!Number.isInteger(index)||index<0||index>=params.length)return unsupported();
      used.add(index);return params[index]!;
    }
    if(e.type==='null')return null;
    if(e.type==='string'||e.type==='boolean')return e.value;
    if((e.type==='integer'||e.type==='numeric')&&e._location)return sql.slice(e._location.start,e._location.end);
    return unsupported();
  }
  const key:UpdateFields=[];
  function predicate(e:Expr){
    if(e.type!=='binary'||e.opSchema)return unsupported();
    if(e.op==='AND'){predicate(e.left);predicate(e.right);return;}
    if(e.op!=='='||e.left.type!=='ref'||e.left.table)return unsupported();
    key.push({column:e.left.name,value:value(e.right)});
  }
  predicate(stmt.where);
  const changes=stmt.sets.map(f=>({column:f.column.name,value:value(f.value)}));
  if(used.size!==params.length)return unsupported();
  const {schema,name}=matches[0]!;
  return {table:{schema,name},key:updateFields.parse(key),changes:updateFields.parse(changes)};
}

export const qualifiedTable=(table:AccessTable)=>ident(table.schema)+'.'+ident(table.name);
export function updateStatement(table:AccessTable,key:UpdateFields,changes:UpdateFields){
  const set=changes.map((f,i)=>ident(f.column)+' = $'+(i+1)).join(', ');
  const where=key.map((f,i)=>ident(f.column)+' = $'+(i+1+changes.length)).join(' AND ');
  return 'UPDATE ONLY '+qualifiedTable(table)+' SET '+set+' WHERE '+where+' AND xmin::text = $'+(key.length+changes.length+1)
    +' RETURNING '+changes.map(f=>ident(f.column)+'::text').join(', ');
}

// Hold the relation lock until the transaction finishes so catalog checks and DML refer to the same table.
export async function inspectUpdate(client:Client,table:AccessTable,oid:string,key:UpdateFields,changes:UpdateFields,lockRow=false){
  const name=qualifiedTable(table);
  await client.query('LOCK TABLE ONLY '+name+' IN ACCESS SHARE MODE');
  const {rows}=await client.query(`SELECT c.oid::text, c.relkind='r' AND NOT c.relispartition AND NOT c.relhassubclass
    AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled<>'D' AND t.tgtype::int & 16 <> 0)
    AND NOT EXISTS(SELECT FROM pg_rewrite r WHERE r.ev_class=c.oid AND r.ev_type='2')
    AS supported, a.attname,a.attgenerated,a.attidentity,
    EXISTS(SELECT FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary AND a.attnum=ANY((i.indkey::smallint[])[0:i.indnkeyatts-1])) AS pk,
    EXISTS(SELECT FROM pg_constraint k WHERE k.confrelid=c.oid AND k.contype='f' AND k.confupdtype IN ('c','n','d') AND a.attnum=ANY(k.confkey)) AS cascades
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.oid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped`,[name]);
  if(rows[0]?.oid!==oid)throw new Error('目标表已更换，请重新启用 MCP。');
  if(!rows[0].supported)throw new Error('仅支持没有更新触发器或重写规则的普通独立表。');
  const pk=rows.filter(r=>r.pk);
  if(!pk.length || key.length!==pk.length || !pk.every(r=>key.some(f=>f.column===r.attname && f.value!==null)))throw new Error('需要完整且唯一的主键。');
  if(new Set(changes.map(f=>f.column)).size!==changes.length || changes.some(f=>!rows.some(r=>r.attname===f.column && !r.pk && !r.attgenerated && !r.attidentity && !r.cascades)))
    throw new Error('修改字段无效，或字段涉及主键、自动生成值或级联更新。');
  const {rows:data}=await client.query({rowMode:'array',text:'SELECT xmin::text, '+changes.map(f=>ident(f.column)+'::text').join(', ')
    +' FROM ONLY '+name+' WHERE '+key.map((f,i)=>ident(f.column)+' = $'+(i+1)).join(' AND ')+(lockRow?' FOR UPDATE':''),values:key.map(f=>f.value)});
  if(data.length!==1 || !data[0])throw new Error('目标行不存在或当前角色不可见。');
  return {version:data[0][0] as string,before:data[0].slice(1) as (string|null)[]};
}
