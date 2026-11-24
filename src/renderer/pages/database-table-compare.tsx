import {useEffect,useState} from 'react';
import type {DatabaseProfile,NamedDefinition,TableDefinition} from '../../contracts/database';
import {api} from '../lib/bridge';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';

const groups=['列','约束','索引'] as const;
type Group=typeof groups[number];
type TableSnapshot={updated:number;objects:Record<Group,NamedDefinition[]>};

function tableSnapshot(table:TableDefinition,updated:number):TableSnapshot|undefined {
  const columns=table.columns.map(c=>({name:c.name,definition:c.definition!}));
  const indexes=table.indexes.filter((i):i is NamedDefinition=>typeof i!=='string');
  if(columns.some(c=>!c.definition) || !table.constraints || indexes.length!==table.indexes.length)
    return undefined;
  return {updated,objects:{列:columns,约束:table.constraints,索引:indexes}};
}

async function loadTable(profile:DatabaseProfile,schema:string,name:string,force:boolean,sourceSession?:string){
  const db=api.database!,session=sourceSession ?? crypto.randomUUID();
  try{
    if(!sourceSession)await db.request({kind:'open',id:profile.id,session});
    const reply=await db.request({kind:'schema',session,schema,force});
    if(reply.kind!=='schema')throw new Error('无法读取结构快照。');
    const table=reply.snapshot.tables.find(t=>t.name===name);
    if(!table)throw new Error('此连接中找不到可读的同名表 '+schema+'.'+name+'。');
    const snapshot=tableSnapshot(table,reply.snapshot.updated);
    if(!snapshot)throw new Error('这个快照缺少对象定义，请刷新结构。');
    return snapshot;
  }finally{
    if(!sourceSession)await db.request({kind:'close',session}).catch(()=>{});
  }
}

function useSnapshot(profile:DatabaseProfile|undefined,schema:string,name:string,initial?:TableSnapshot,session?:string){
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState<{id:string;revision:number;snapshot?:TableSnapshot;error?:string}>();
  useEffect(()=>{
    if(!profile || (initial && revision===0))return;
    let live=true;
    loadTable(profile,schema,name,revision>0 || (!!session && !initial),session).then(snapshot=>{
      if(live)setResult({id:profile.id,revision,snapshot});
    },e=>{
      if(live)setResult({id:profile.id,revision,error:String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,'')});
    });
    return ()=>{live=false;};
  },[profile,schema,name,revision,initial,session]);
  const current=result?.id===profile?.id && result?.revision===revision?result:undefined;
  const snapshot=current?.snapshot ?? (revision===0?initial:undefined);
  return {snapshot,error:current?.error,busy:!!profile && !snapshot && !current?.error,refresh:()=>setRevision(v=>v+1)};
}
function changes(left:TableSnapshot,right:TableSnapshot){
  return groups.flatMap(group=>{
    const a=new Map(left.objects[group].map(o=>[o.name,o.definition]));
    const b=new Map(right.objects[group].map(o=>[o.name,o.definition]));
    return [...new Set([...a.keys(),...b.keys()])].sort().filter(key=>a.get(key)!==b.get(key))
      .map(name=>({group,name,left:a.get(name),right:b.get(name)}));
  });
}
function Side({profile,state,label,children}:{profile?:DatabaseProfile;state:ReturnType<typeof useSnapshot>;label:string;children:React.ReactNode}){
  const updated=state.snapshot?.updated;
  return <section className="db-compare-side" aria-label={label}>
    <div>{children}<button className="btn btn-ghost btn-icon btn-sm" disabled={!profile || state.busy}
      aria-label={'刷新'+label} title={'刷新'+label} onClick={state.refresh}><Icon name="refresh" size={14}/></button></div>
    {profile && <div className="db-compare-meta"><code>{profile.database}</code>
      {updated!==undefined?<time dateTime={new Date(updated).toISOString()}>快照 · {new Date(updated).toLocaleString()}</time>:
        state.busy && <span role="status">读取中…</span>}</div>}
    {state.error && <Notice tone="error">{state.error}</Notice>}
  </section>;
}

export function TableCompare({profile,profiles,schema,table,updated,session,close}:{
  profile:DatabaseProfile;profiles:DatabaseProfile[];schema:string;table:TableDefinition;updated:number;session:string;close:()=>void;
}){
  const [initial]=useState(()=>tableSnapshot(table,updated));
  const [id,setId]=useState('');
  const target=profiles.find(p=>p.id===id);
  const left=useSnapshot(profile,schema,table.name,initial,session);
  const right=useSnapshot(target,schema,table.name);
  const rows=left.snapshot && right.snapshot?changes(left.snapshot,right.snapshot):undefined;
  return <Dialog title="对比表结构" description={schema+'.'+table.name} onClose={close} closeLabel="关闭对比" wide>
    <div className="db-compare"><div className="db-compare-sides">
      <Side label="当前连接" profile={profile} state={left}><strong>{profile.name}</strong></Side>
      <Side label="对比连接" profile={target} state={right}><select className="input" aria-label="选择对比连接" value={id} onChange={e=>setId(e.target.value)}>
        <option value="">选择另一个连接</option>{profiles.filter(p=>p.id!==profile.id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Side>
    </div>
    {rows && <><p role="status" className="db-compare-count">{rows.length?rows.length+' 处差异':'0 处差异 · 列、约束和索引一致'}</p>
      {groups.map(group=>{
        const entries=rows.filter(row=>row.group===group);
        if(!entries.length)return null;
        return <section key={group} aria-label={group+'差异'}><h3>{group}</h3>
          {entries.map(row=><div key={row.name} className="db-compare-change">
            <header><code>{row.name}</code><span>{!row.left?'仅右侧':!row.right?'仅左侧':'定义不同'}</span></header>
            <div><pre>{row.left ?? '—'}</pre><pre>{row.right ?? '—'}</pre></div>
          </div>)}</section>;
      })}</>}
    </div></Dialog>;
}
