// Compile the supported reporting dialect from the AST. Only quoted identifiers,
// escaped literals, placeholders and known SQL operators/functions enter the statement.
import {parse,type Expr,type OrderByStatement,type Statement,type WithStatementBinding} from 'pgsql-ast-parser';
import {escapeIdentifier as ident,escapeLiteral} from 'pg';
import {tableKey,type AccessTable} from '../contracts/database-access';

const functions=new Set('count sum avg min max round lower upper length row_number rank dense_rank lag lead first_value last_value ntile percent_rank cume_dist char_length btrim concat concat_ws ceiling floor date_trunc now statement_timestamp abs'.split(' '));
const casts=new Set(['interval','text','integer','int','int4','int8','bigint','numeric','decimal','boolean','date','uuid','timestamp','timestamptz','timestamp with time zone','timestamp without time zone']);
const binary=new Set(['AND','OR','=','!=','>','>=','<','<=','+','-','*','/','%','IN','NOT IN','LIKE','NOT LIKE','ILIKE','NOT ILIKE','||','AT TIME ZONE','LIKE','NOT LIKE','ILIKE','NOT ILIKE']);
function unsupported():never{throw new Error('仅支持已授权表上的单条 SELECT，可使用 JOIN、筛选、分组、常用聚合、子查询、CTE、窗口函数及 $1 等参数。');}
function orderBy(items:OrderByStatement[],render:(value:Expr)=>string){
  return 'ORDER BY '+items.map(o=>render(o.by)+(o.order?' '+o.order:'')+(o.nulls?' NULLS '+o.nulls:'')).join(', ');
}
function expr(e:Expr,source:string,select:(q:WithStatementBinding)=>string,types:readonly (string|undefined)[]):string{
  const render=(value:Expr)=>expr(value,source,select,types);
  switch(e.type){
    case 'select':case 'with':case 'union':case 'union all':return '('+select(e)+')';
    case 'ref':return [e.table?.schema,e.table?.name].filter((part):part is string=>part!==undefined).map(part=>ident(part)+'.').join('')+(e.name==='*'?'*':ident(e.name));
    case 'parameter':{
      if(!/^\$[1-9][0-9]*$/.test(e.name))return unsupported();
      const type=types[Number(e.name.slice(1))-1];
      return type?'('+e.name+'::pg_catalog.'+ident(type)+')':e.name;
    }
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
      if((schema && schema!=='pg_catalog') || e.withinGroup)unsupported();
      if(!schema && name==='exists' && e.args.length===1 && ['select','with','union','union all'].includes(e.args[0]!.type))
        return 'EXISTS '+render(e.args[0]!);
      const over=e.over;
      const window=over?' OVER ('+[over.partitionBy?.length?'PARTITION BY '+over.partitionBy.map(render).join(', '):'',over.orderBy?.length?orderBy(over.orderBy,render):''].filter(Boolean).join(' ')+')':'';

      const fn=functions.has(name)?'pg_catalog.'+ident(name):!schema && ['coalesce','nullif','greatest','least'].includes(name)?name:unsupported();
      return fn+'('+(e.distinct==='distinct'?'DISTINCT ':'')+e.args.map(render).join(', ')+(e.orderBy?.length?' '+orderBy(e.orderBy,render):'')+')'+(e.filter?' FILTER (WHERE '+render(e.filter)+')':'')+window;
    }
    case 'case':return '(CASE'+(e.value?' '+render(e.value):'')+e.whens.map(w=>' WHEN '+render(w.when)+' THEN '+render(w.value)).join('')+(e.else?' ELSE '+render(e.else):'')+' END)';
    case 'cast':{
      if(e.to.kind==='array' || e.to.schema || e.to.config || !casts.has(e.to.name))unsupported();
      return '('+render(e.operand)+')::'+e.to.name;
    }
    default:return unsupported();
  }
}

export function compileAccessSelect(source:string,approved:AccessTable[],catalog?:(table:string)=>string|undefined,types:readonly (string|undefined)[]=[]){
  let statements;
  try{statements=parse(source,{locationTracking:true});}
  catch(e){throw new Error('SQL 语法无法解析。'+(e instanceof Error?e.message.split('\n')[0]?.slice(0,180):''));}
  if(statements.length!==1)unsupported();
  const used=new Map<string,AccessTable>();
  function select(q:Statement,ctes:ReadonlySet<string>):string{
    if(q.type==='with'){
      const names=new Set(ctes);
      const bindings=q.bind.map(binding=>{
        const body=select(binding.statement,names);
        names.add(binding.alias.name);
        return ident(binding.alias.name)+' AS ('+body+')';
      });
      return 'WITH '+bindings.join(', ')+' '+select(q.in,names);
    }
    if(q.type==='union'||q.type==='union all')return '('+select(q.left,ctes)+') '+q.type.toUpperCase()+' ('+select(q.right,ctes)+')';
    if(q.type!=='select'||q.for||q.skip||!q.columns?.length)unsupported();
    const render=(e:Expr)=>expr(e,source,sub=>select(sub,ctes),types);
    const from=q.from?.map((item,i)=>{
      let relation:string;
      if(item.type==='statement'){
        relation=(item.lateral?'LATERAL ':'')+'('+select(item.statement,ctes)+') AS '+ident(item.alias);
        if(item.columnNames?.length)relation+='('+item.columnNames.map(c=>ident(c.name)).join(', ')+')';
      }else if(item.type==='table'){
        if(item.lateral||item.name.columnNames?.length)unsupported();
        const {name,schema,alias}=item.name;
        const metadata=schema==='information_schema'?catalog?.(name):undefined;
        if(metadata)relation='('+metadata+') AS '+ident(alias??name);
        else{
          if(!schema && ctes.has(name))relation=ident(name);
          else{
            const matches=approved.filter(t=>t.name===name && (schema===undefined || schema===t.schema));
            if(matches.length!==1)throw new Error('表未获授权或名称不唯一：'+[schema,name].filter(Boolean).join('.'));
            const t=matches[0]!;used.set(tableKey(t),t);
            relation=ident(t.schema)+'.'+ident(t.name);
          }
          if(alias)relation+=' AS '+ident(alias);
        }
      }else return unsupported();
      const j=item.join;
      let sql=(j?' '+j.type+' ':i?', ':'')+relation;
      if(j?.on)sql+=' ON '+render(j.on);
      if(j?.using)sql+=' USING ('+j.using.map(c=>ident(c.name)).join(', ')+')';
      return sql;
    }).join('');
    const columns=q.columns.map(c=>render(c.expr)+(c.alias?' AS '+ident(c.alias.name):'')).join(', ');
    const distinct=Array.isArray(q.distinct)?'DISTINCT ON ('+q.distinct.map(render).join(', ')+') ':q.distinct==='distinct'?'DISTINCT ':'';
    let sql='SELECT '+distinct+columns+(from?' FROM '+from:'');
    if(q.where)sql+=' WHERE '+render(q.where);
    if(q.groupBy)sql+=' GROUP BY '+q.groupBy.map(render).join(', ');
    if(q.having)sql+=' HAVING '+render(q.having);
    if(q.orderBy?.length)sql+=' '+orderBy(q.orderBy,render);
    if(q.limit?.limit)sql+=' LIMIT '+render(q.limit.limit);
    if(q.limit?.offset)sql+=' OFFSET '+render(q.limit.offset);
    return sql;
  }
  const sql=select(statements[0]!,new Set());
  return {sql,tables:[...used.values()]};
}
