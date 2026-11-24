import {Fragment,useEffect,useState} from 'react';
import type {IndexSpace,TableSpace} from '../../contracts/database';
import {Icon} from '../components/icon';
import {Notice} from '../components/ui';
import {api} from '../lib/bridge';
import {bytes} from '../lib/format-bytes';

const message=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,'');
const exact=(size:string)=>BigInt(size).toLocaleString('zh-CN')+' B';

function IndexDetails({session,table}:{session:string;table:TableSpace}){
  const [indexes,setIndexes]=useState<IndexSpace[]>(),[error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'indexSpace',session,tableOid:table.oid}).then(reply=>{
      if(live && reply.kind==='indexSpace')setIndexes(reply.indexes);
    },e=>{if(live)setError(message(e));});
    return ()=>{live=false;};
  },[session,table.oid]);
  return <section aria-label={table.schema+'.'+table.name+' 的索引'} className="db-index-details">
    {error?<Notice tone="error">{error}</Notice>:!indexes?<p role="status">正在读取索引…</p>:!indexes.length?<p>此表没有索引。</p>:
      indexes.map(index=><div key={index.name}><header><strong>{index.name}</strong><span>{exact(index.bytes)}</span></header>
        <pre>{index.definition}</pre></div>)}
  </section>;
}

export function SpacePanel({session}:{session:string}){
  const [tables,setTables]=useState<TableSpace[]>(),[selected,setSelected]=useState<number>();
  const [revision,setRevision]=useState(0),[error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'tableSpace',session}).then(reply=>{
      if(live && reply.kind==='tableSpace'){
        setTables(reply.tables);
        setSelected(old=>reply.tables.some(t=>t.oid===old)?old:undefined);
      }
    },e=>{if(live)setError(message(e));});
    return ()=>{live=false;};
  },[session,revision]);
  function refresh(){setTables(undefined);setError('');setRevision(n=>n+1);}
  const busy=!tables && !error;
  return <section className="db-space" aria-label="表与索引空间占用排行">
    <header><span role="status">{busy?'正在统计空间占用…':error?'读取失败':tables!.length+' 张表'}</span>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={refresh}><Icon name="refresh" size={14}/>刷新</button></header>
    {error?<Notice tone="error">{error}</Notice>:tables && (tables.length?
      <div className="db-scroll"><table aria-label="空间占用排行"><thead><tr><th scope="col">表</th>
        <th scope="col" title="含 TOAST 存储">表数据</th><th scope="col">索引</th><th scope="col" aria-sort="descending">总占用 ↓</th>
      </tr></thead><tbody>{tables.map(table=>{
        const open=selected===table.oid,name=table.schema+'.'+table.name;
        return <Fragment key={table.oid}><tr data-selected={open}><td><button title={name} aria-expanded={open}
          onClick={()=>setSelected(open?undefined:table.oid)}><Icon name={open?'chevronDown':'chevronRight'} size={14}/>
          <span>{name}</span></button></td>{[table.data,table.indexes,table.total].map((size,i)=>
            <td key={i} title={exact(size)}>{bytes(Number(size))}</td>)}</tr>
          {open && <tr><td colSpan={4}><IndexDetails session={session} table={table}/></td></tr>}</Fragment>;
      })}</tbody></table></div>:<p>当前库没有可读的表。</p>)}
  </section>;
}
