import {useId,useMemo,useState} from 'react';
import {Icon} from '../components/icon';
import {useHttpProject} from './http-project-context';
import {useToast} from '../components/ui';
import type {JsonLine} from './http-json-lines';

function* children(lines:JsonLine[],parent:number){
  const end=lines[parent]!.end??parent;
  for(let i=parent+1;i<end;i=(lines[i]!.end??i)+1)yield i;
}

// Object envelopes can hold several independent lists, e.g. data.orders and data.errors.
export function recordArrays(lines:JsonLine[]){
  const arrays:{index:number;name:string}[]=[];
  for(let i=0;i<lines.length;i++){
    if(lines[i]!.token!=='[')continue;
    let isRecordList=true;
    for(const child of children(lines,i)){
      if(!['{','{}'].includes(lines[child]!.token)){isRecordList=false;break;}
    }
    if(isRecordList){
      const parts:string[]=[];
      for(let j=i;j>=0;j=lines[j]!.parent){
        const key=lines[j]!.key;
        if(key)parts.unshift(JSON.parse(key));
      }
      arrays.push({index:i,name:parts.join('.')||'根数组'});
    }
    i=lines[i]!.end!;
  }
  return arrays;
}

function fieldsOf(body:string,lines:JsonLine[],array:number){
  const keys=new Set<string>(),scalarKeys=new Set<string>();
  const records=Array.from(children(lines,array),index=>{
    const fields=new Map<string,string>();
    for(const field of children(lines,index)){
      const line=lines[field]!;
      if(line.key===undefined)continue;
      const key:string=JSON.parse(line.key);
      keys.add(key);
      if(!['[','{'].includes(line.token[0]!))scalarKeys.add(key);
      fields.set(key,line.end===undefined?line.token:body.slice(line.offset,lines[line.end]!.offset+1));
    }
    return fields;
  });
  return {keys:[...keys],scalarKeys:[...scalarKeys],records};
}
function displayValue(raw:string){return raw.startsWith('"')?JSON.parse(raw) as string:raw;}
const pageSize=40;

export function JsonRecordFilter({arrays,body,lines,clear}:{arrays:ReturnType<typeof recordArrays>;body:string;lines:JsonLine[];clear:()=>void}){
  const [array,setArray]=useState(arrays[0]!.index);
  return <section className="http-record-filter" aria-label="筛选 JSON 记录">
    {arrays.length>1 && <label className="http-label">记录数组<select aria-label="记录数组" className="input" value={array} onChange={e=>setArray(Number(e.target.value))}>
      {arrays.map(a=><option key={a.index} value={a.index}>{a.name}</option>)}</select></label>}
    <RecordList key={array} array={array} body={body} lines={lines} clear={clear}/>
  </section>;
}
function RecordList({array,body,lines,clear}:{array:number;body:string;lines:JsonLine[];clear:()=>void}){
  const {keys,scalarKeys,records}=useMemo(()=>fieldsOf(body,lines,array),[body,lines,array]);
  const [field,setField]=useState(''),[query,setQuery]=useState(''),[column,setColumn]=useState(''),[page,setPage]=useState(0);
  const listId=useId(),toast=useToast();
  const {client}=useHttpProject();
  const suggestions=useMemo(()=>{
    const values=new Set<string>();
    for(const record of records){
      const raw=record.get(field);
      if(raw!==undefined && !/^[{\[]/.test(raw))values.add(displayValue(raw));
      if(values.size>=80)break;
    }
    return [...values];
  },[field,records]);
  const matches=useMemo(()=>field?records.filter(record=>{
    const raw=record.get(field);
    return raw!==undefined && !/^[{\[]/.test(raw) && displayValue(raw)===query;
  }):records,[field,query,records]);
  const copyCount=column?matches.reduce((count,row)=>count+Number(row.has(column)),0):0;
  async function copy(){
    const values=matches.flatMap(row=>row.has(column)?[row.get(column)!]:[]);
    try{await client.copyResponseValues('['+values.join(', ')+']');toast('success','已复制 '+values.length+' 个值');}
    catch{toast('error','未能写入剪贴板');}
  }
  return <>
    <div className="http-record-rule">
      <select className="input" aria-label="筛选字段" value={field} onChange={e=>{setField(e.target.value);setQuery('');setPage(0);}}>
        <option value="">选择字段</option>{scalarKeys.filter(Boolean).map(k=><option key={k}>{k}</option>)}</select>
      <span>等于</span>
      <input className="input" aria-label="匹配值" placeholder="字段值" disabled={!field} list={listId} value={query}
        onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      <datalist id={listId}>{suggestions.map(v=><option key={v} value={v}/>)}</datalist>
      <button className="btn btn-ghost btn-sm" onClick={clear}>清除筛选</button>
    </div>
    <div className="http-record-actions"><span role="status">{matches.length} / {records.length} 条记录</span>
      <div><select className="input" aria-label="要复制的字段" value={column} onChange={e=>setColumn(e.target.value)}>
        <option value="">选择复制字段</option>{keys.filter(Boolean).map(k=><option key={k}>{k}</option>)}</select>
        <button className="btn btn-secondary btn-sm" disabled={!copyCount} title="按响应顺序复制为 JSON 数组" onClick={()=>void copy()}>
          <Icon name="copy" size={14}/>{copyCount?'复制 '+copyCount+' 个值':'复制'}</button></div>
    </div>
    {matches.length?<div className="http-record-grid" tabIndex={0}><table aria-label="匹配记录"><thead><tr>{keys.map(k=><th key={k} scope="col">{k}</th>)}</tr></thead>
      <tbody>{matches.slice(page*pageSize,(page+1)*pageSize).map((row,i)=><tr key={i}>{keys.map(k=>{
        const raw=row.get(k);
        return <td key={k}>{raw===undefined?'—':displayValue(raw)}</td>;
      })}</tr>)}</tbody></table></div>:<p className="http-muted">没有匹配的记录</p>}
    {matches.length>pageSize && <div className="http-record-pages"><button className="btn btn-ghost btn-sm" disabled={!page} onClick={()=>setPage(page-1)}>上一页</button>
      <span>{page+1} / {Math.ceil(matches.length/pageSize)}</span><button className="btn btn-ghost btn-sm" disabled={(page+1)*pageSize>=matches.length} onClick={()=>setPage(page+1)}>下一页</button></div>}
  </>;
}
