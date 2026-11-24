import {useEffect,useState} from 'react';
import type {DatabaseProfile,SchemaSnapshot,TableDefinition} from '../../contracts/database';
import {sshEndpoint} from '../../contracts/ssh';
import {api} from '../lib/bridge';

export function fieldKey(p:DatabaseProfile,schema:string,table:string){
  return 'reipanel.database.fields.'+JSON.stringify([p.id,p.host,p.port,p.database,p.user,p.tls,p.ssh && sshEndpoint(p.ssh),schema,table]);
}
export type FieldMode='auto'|'text'|'json'|'boolean';
export function readFieldModes(key:string):Record<string,FieldMode>{
  try{return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};}catch{return {};}
}
// Keep the original number and string tokens, including high-precision PostgreSQL numerics.
function formatJson(raw:string){
  JSON.parse(raw);
  const tokens=raw.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g) ?? [];
  let depth=0;
  const newline=()=>'\n'+'  '.repeat(depth);
  return tokens.map((token,i)=>{
    if(token==='{' || token==='['){
      depth++;return token+(tokens[i+1]==='}' || tokens[i+1]===']'?'':newline());
    }
    if(token==='}' || token===']'){
      depth--;return (tokens[i-1]==='{' || tokens[i-1]==='['?'':newline())+token;
    }
    if(token===',')return ','+newline();
    return token===':'?': ':token;
  }).join('');
}
export function fieldValue(raw:string|null,type:string,mode:FieldMode='auto'){
  if(raw===null)return <em>NULL</em>;
  if(mode==='auto')mode=type==='json' || type==='jsonb'?'json':type==='boolean'?'boolean':'text';
  if(mode==='boolean' && /^(true|false|t|f)$/.test(raw))return <span>{raw==='true'||raw==='t'?'是':'否'}</span>;
  if(mode==='json' && raw.length<=4096){
    try{
      const json=formatJson(raw);
      return <details className="db-json"><summary>{raw}</summary><pre>{json}</pre></details>;
    }catch{/* A text column can contain incomplete JSON. Show the original value. */}
  }
  return raw.length>4096?raw.slice(0,4096)+'…':raw;
}

export function Definitions({table}:{table:TableDefinition}){
  return <section className="db-definitions" aria-label="DDL 与索引">
    <h3>表结构 DDL 预览</h3><pre>{table.ddl}</pre>
    <h3>索引 <span>{table.indexes.length}</span></h3>
    {table.indexes.map(index=>typeof index==='string'?<pre key={index}>{index}</pre>:<pre key={index.name}>{index.definition}</pre>)}
  </section>;
}
export function OfflineDefinitions({profile}:{profile:DatabaseProfile}){
  const [items,setItems]=useState<SchemaSnapshot[]>([]),[schema,setSchema]=useState(''),[name,setName]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'cachedSchemas',id:profile.id}).then(r=>{
      if(!live || r.kind!=='cachedSchemas')return;
      setItems(r.items);setSchema(r.items.find(s=>s.tables.length)?.schema ?? r.items[0]?.schema ?? '');
    },()=>{if(live)setError('无法读取本地结构缓存。');});
    return ()=>{live=false;};
  },[profile.id]);
  const item=items.find(s=>s.schema===schema),table=item?.tables.find(t=>t.name===name) ?? item?.tables[0];
  if(!item)return error?<p>{error}</p>:null;
  return <div className="db-work"><aside className="db-objects"><label>缓存的 Schema<select className="input" value={schema} onChange={e=>{setSchema(e.target.value);setName('');}}>
    {items.map(s=><option key={s.schema}>{s.schema}</option>)}</select></label>
    <h3>表</h3>{item.tables.map(t=><button key={t.name} aria-pressed={t===table} onClick={()=>setName(t.name)}>{t.name}</button>)}</aside>
    <section className="db-result"><header><div><span className="db-schema-name">本地快照 · {new Date(item.updated).toLocaleString()}</span><h2>{table?.name}</h2></div></header>
      {table?<Definitions table={table}/>:<p>此快照没有表。</p>}</section></div>;
}
