// Compile the supported reporting dialect from the AST. Only quoted identifiers,
// escaped literals, placeholders and known SQL operators/functions enter the statement.
import {parse,type Expr} from 'pgsql-ast-parser';
import {escapeIdentifier as ident,escapeLiteral} from 'pg';
import {tableKey,type AccessTable} from '../contracts/database-access';

const functions=new Set('count sum avg min max round lower upper length date_trunc now statement_timestamp abs'.split(' '));
const casts=new Set(['interval','text','integer','int','int4','int8','bigint','numeric','decimal','boolean','date','uuid','timestamp','timestamptz','timestamp with time zone','timestamp without time zone']);
const binary=new Set(['AND','OR','=','!=','>','>=','<','<=','+','-','*','/','%','IN','NOT IN','LIKE','NOT LIKE','ILIKE','NOT ILIKE','||','AT TIME ZONE']);
function unsupported():never{throw new Error('仅支持已授权表上的单条 SELECT，可使用 JOIN、筛选、分组、常用聚合、排序及 $1 等参数。');}
function expr(e:Expr,source:string):string{
  const render=(value:Expr)=>expr(value,source);
  switch(e.type){
    case 'ref':return [e.table?.schema,e.table?.name].filter((part):part is string=>part!==undefined).map(part=>ident(part)+'.').join('')+(e.name==='*'?'*':ident(e.name));
    case 'parameter':return /^\$[1-9][0-9]*$/.test(e.name)?e.name:unsupported();
    case 'string':return escapeLiteral(e.value);
    case 'integer':case 'numeric':{
      const span=e._location;
      const raw=span && source.slice(span.start,span.end);
      // This parser can tokenize an exponent as an adjacent column alias.
      if(span && /^[eE][+-]?\d/.test(source.slice(span.end)))unsupported();
      return raw && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)?raw:unsupported();
    }
    case 'boolean':return e.value?'TRUE':'FALSE';
    case 'null':return 'NULL';
    case 'keyword':return ['current_timestamp','current_date','current_time','localtimestamp'].includes(e.keyword)?e.keyword:unsupported();
    case 'list':return '('+e.expressions.map(render).join(', ')+')';
    case 'binary':return !e.opSchema && binary.has(e.op)?'('+render(e.left)+' '+e.op+' '+render(e.right)+')':unsupported();
    case 'ternary':return '('+render(e.value)+' '+e.op+' '+render(e.lo)+' AND '+render(e.hi)+')';
    case 'unary':{
      if(e.opSchema)unsupported();
      return e.op.startsWith('IS ')?'('+render(e.operand)+' '+e.op+')':'('+e.op+' '+render(e.operand)+')';
    }
    case 'call':{
      const {name,schema}=e.function;
      if((schema && schema!=='pg_catalog') || e.withinGroup || e.over || e.orderBy?.length)unsupported();
      const fn=functions.has(name)?'pg_catalog.'+ident(name):!schema && ['coalesce','nullif','greatest','least'].includes(name)?name:unsupported();
      return fn+'('+(e.distinct==='distinct'?'DISTINCT ':'')+e.args.map(render).join(', ')+')'+(e.filter?' FILTER (WHERE '+render(e.filter)+')':'');
    }
    case 'case':return '(CASE'+(e.value?' '+render(e.value):'')+e.whens.map(w=>' WHEN '+render(w.when)+' THEN '+render(w.value)).join('')+(e.else?' ELSE '+render(e.else):'')+' END)';
    case 'cast':{
      if(e.to.kind==='array' || e.to.schema || e.to.config || !casts.has(e.to.name))unsupported();
      return '('+render(e.operand)+')::'+e.to.name;
    }
    default:return unsupported();
  }
}

export function compileAccessSelect(source:string,approved:AccessTable[]){
  let statements;
  try{statements=parse(source,{locationTracking:true});}
  catch(e){throw new Error('SQL 语法无法解析。'+(e instanceof Error?e.message.split('\n')[0]?.slice(0,180):''));}
  const q=statements[0];
  if(statements.length!==1 || q?.type!=='select' || q.for || q.skip || !q.columns?.length || !q.from?.length || Array.isArray(q.distinct))unsupported();
  const used=new Map<string,AccessTable>();
  const render=(value:Expr)=>expr(value,source);
  const from=q.from.map((item,i)=>{
    if(item.type!=='table' || item.lateral || item.name.columnNames?.length)unsupported();
    const {name,schema,alias}=item.name;
    const matches=approved.filter(t=>t.name===name && (schema===undefined || schema===t.schema));
    if(matches.length!==1)throw new Error('表未获授权或名称不唯一：'+[schema,name].filter(Boolean).join('.'));
    const t=matches[0]!;used.set(tableKey(t),t);
    const j=item.join;
    let sql=(j?' '+j.type+' ':i?', ':'')+ident(t.schema)+'.'+ident(t.name)+(alias?' AS '+ident(alias):'');
    if(j?.on)sql+=' ON '+render(j.on);
    if(j?.using)sql+=' USING ('+j.using.map(c=>ident(c.name)).join(', ')+')';
    return sql;
  }).join('');
  const columns=q.columns.map(c=>render(c.expr)+(c.alias?' AS '+ident(c.alias.name):'')).join(', ');
  let sql='SELECT '+(q.distinct==='distinct'?'DISTINCT ':'')+columns+' FROM '+from;
  if(q.where)sql+=' WHERE '+render(q.where);
  if(q.groupBy)sql+=' GROUP BY '+q.groupBy.map(render).join(', ');
  if(q.having)sql+=' HAVING '+render(q.having);
  if(q.orderBy)sql+=' ORDER BY '+q.orderBy.map(o=>render(o.by)+(o.order?' '+o.order:'')+(o.nulls?' NULLS '+o.nulls:'')).join(', ');
  if(q.limit?.limit)sql+=' LIMIT '+render(q.limit.limit);
  if(q.limit?.offset)sql+=' OFFSET '+render(q.limit.offset);
  return {sql,tables:[...used.values()]};
}
