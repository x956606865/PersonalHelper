import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import type {AccessAction,AccessReply} from '../../contracts/database-access';
import {api} from '../lib/bridge';
import {Dialog,Notice} from './ui';
import {Icon} from './icon';
import './database-scope-browser.css';

type Target=Extract<AccessAction,{action:'previewAccountScope'}>['target'];
type Relation=Extract<AccessReply,{kind:'accountScope'}>['relations'][number];
const kind={r:'表',p:'分区表',v:'视图',m:'物化视图',f:'外部表'};
export function AccountScopePreview({target}:{target:Target}){
  const [open,setOpen]=useState(false);
  return <><button className="btn btn-secondary btn-sm db-access-back" onClick={()=>setOpen(true)}><Icon name="table" size={14}/>查看读取范围</button>
    {open&&createPortal(<ScopeBrowser target={target} close={()=>setOpen(false)}/>,document.body)}</>;
}
function ScopeBrowser({target,close}:{target:Target;close:()=>void}){
  const [rows,setRows]=useState<Relation[]>(),[error,setError]=useState(''),[revision,refresh]=useState(0);
  const [search,setSearch]=useState(''),[selected,setSelected]=useState<Relation>();
  const grant='grant' in target?target.grant:undefined,profile='profile' in target?target.profile:undefined,identity='identity' in target?target.identity:undefined;
  useEffect(()=>{
    let live=true;
    setRows(undefined);setError('');
    const request:Target=grant?{grant}:{profile:profile!,identity:identity!};
    api.database!.request({kind:'agentAccess',operation:{action:'previewAccountScope',target:request}}).then(reply=>{
      if(live && reply.kind==='accountScope')setRows(reply.relations);
    },err=>{if(live)setError(String(err));});
    return ()=>{live=false;};
  },[grant,profile,identity,revision]);
  const term=search.trim().toLocaleLowerCase();
  const matches=(rows??[]).filter(r=>[r.schema+'.'+r.name,...r.columnNames].some(s=>s.toLocaleLowerCase().includes(term)));
  const row=matches.find(r=>r.schema===selected?.schema&&r.name===selected?.name)??matches[0];
  return <Dialog wide title="账号读取范围" closeLabel="关闭" onClose={close}>
    <div className="scope-browser"><div className="scope-tools"><input className="input" type="search" aria-label="搜索对象或字段" placeholder="搜索 schema、表或字段" value={search} onChange={e=>setSearch(e.target.value)}/>
      <button className="btn btn-secondary btn-sm" aria-label="刷新读取范围" onClick={()=>refresh(n=>n+1)}><Icon name="refresh" size={14}/>刷新</button></div>
    {error?<Notice tone="error">{error}</Notice>:!rows?<p role="status">正在读取权限…</p>:!row?<p>{term?'没有匹配的对象或字段。':'当前账号没有可读取的表或视图。'}</p>:
      <div className="scope-columns"><nav aria-label="可读对象"><header>对象 · {matches.length}</header>{matches.map(r=><button key={JSON.stringify([r.schema,r.name])} aria-current={r===row?'true':undefined} onClick={()=>setSelected(r)}>
        <small>{r.schema}</small><span>{r.name}</span></button>)}</nav>
        <section aria-label="可读字段"><header><small>{kind[row.kind]} · {row.schema}</small><h3>{row.name}</h3><p>可读字段 · {row.columnNames.length}</p></header>
          <ul>{row.columnNames.map(c=><li key={c} data-match={!!term&&c.toLocaleLowerCase().includes(term)}>{c}</li>)}</ul></section></div>}
    </div></Dialog>;
}
