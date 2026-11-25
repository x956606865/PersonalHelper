import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {tableKey,type AccessAction,type AccessAudit,type AccessGrant,type AccessReply,type AccessResult} from '../../contracts/database-access';
import type {DatabaseProfile} from '../../contracts/database';
import {api} from '../lib/bridge';
import {Dialog,Notice} from '../components/ui';

const call=(operation:AccessAction)=>api.database!.request({kind:'agentAccess',operation});
const label={pending:'待审批',active:'已授权',denied:'已拒绝',revoked:'已撤销',expired:'已过期'};
const date=(n:number)=>new Date(n).toLocaleString();
function GrantCard({grant,busy,act,history}:{grant:AccessGrant;busy:boolean;act:(a:AccessAction)=>void;history:()=>void}){
  const roleState=grant.roleState==='removed'?'已清理':grant.roleState==='cleanupPending'?'待清理':'生效中';
  const [selected,setSelected]=useState(()=>grant.requested.map(tableKey));
  const [minutes,setMinutes]=useState<15|60>(15);
  return <article className="db-access-card">
    <header><strong>{grant.purpose}</strong><span className="db-access-status">{label[grant.status]}</span></header>
    <small>{grant.connection} · {grant.database} · {grant.destination}</small>
    {grant.status==='pending'?<>
      <fieldset><legend>允许读取的表</legend>{grant.requested.map(t=><label key={tableKey(t)}>
        <input type="checkbox" checked={selected.includes(tableKey(t))} onChange={e=>setSelected(e.target.checked?[...selected,tableKey(t)]:selected.filter(k=>k!==tableKey(t)))}/>
        <code>{t.schema}.{t.name}</code></label>)}</fieldset>
      <div className="db-access-actions"><select className="input" aria-label="授权时长" value={minutes} onChange={e=>setMinutes(e.target.value==='60'?60:15)}>
        <option value={15}>15 分钟</option><option value={60}>1 小时</option></select>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>act({action:'deny',id:grant.id})}>拒绝</button>
        <button className="btn btn-primary btn-sm" disabled={busy||!selected.length} onClick={()=>act({action:'approve',id:grant.id,minutes,tables:grant.requested.filter(t=>selected.includes(tableKey(t)))})}>批准并创建只读角色</button></div>
    </>:<>
      <small>{grant.approved.length?'已授权':'申请'} · {(grant.approved.length?grant.approved:grant.requested).map(t=>t.schema+'.'+t.name).join('、')}</small>
      {grant.role && <small>PostgreSQL 角色 · {roleState} <code>{grant.role}</code></small>}
      {grant.roleError && <small>{grant.roleError}</small>}
      {grant.roleState==='cleanupPending' && grant.roleError && <button className="btn btn-secondary btn-sm db-access-back" disabled={busy} onClick={()=>act({action:'cleanup',id:grant.id})}>重试角色清理</button>}
      {grant.expires&&grant.status==='active'&&<small>有效至 {date(grant.expires)}</small>}
      <div className="db-access-actions"><button className="btn btn-secondary btn-sm" onClick={history}>查询记录</button>
        {grant.status==='active'&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>act({action:'revoke',id:grant.id})}>撤销授权</button>}</div>
    </>}
  </article>;
}
export function DatabaseAccessDialog({initial,close}:{initial:string;close:()=>void}){
  const [profiles,setProfiles]=useState<DatabaseProfile[]>([]),[profile,setProfile]=useState(initial);
  const [state,setState]=useState<Extract<AccessReply,{kind:'accessState'}>>(),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[copied,setCopied]=useState(false);
  const [history,setHistory]=useState<{grant:AccessGrant;entries:AccessAudit[]}>(),[result,setResult]=useState<{id:number;data:AccessResult}>();
  const resultView=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{if(result)resultView.current?.scrollIntoView({block:'nearest'});},[result]);
  useEffect(()=>{
    let live=true;
    async function load(){try{const r=await call({action:'state'});if(live && r.kind==='accessState')setState(r);}catch(e){if(live)setError(String(e));}}
    void load();const off=api.database!.onAccessChanged(newRequest=>{if(newRequest){setHistory(undefined);setResult(undefined);}void load();});
    api.database!.request({kind:'list'}).then(r=>{if(live && r.kind==='profiles'){setProfiles(r.profiles);setProfile(old=>old||r.profiles[0]?.id||'');}},e=>{if(live)setError(String(e));});
    return ()=>{live=false;off();};
  },[]);
  async function act(op:AccessAction,grant?:AccessGrant){
    setBusy(true);setError('');
    try{
      const r=await call(op);
      if(r.kind==='accessState'){setState(r);setCopied(op.action==='copyConfig');}
      if(r.kind==='accessHistory'&&grant){setHistory({grant,entries:r.entries});setResult(undefined);}
      if(r.kind==='accessResult'&&op.action==='result')setResult({id:op.id,data:r.result});
    }catch(e){setError(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /,''));}
    finally{setBusy(false);}
  }
  return <Dialog wide title={history?'查询记录':'AI 数据库访问'} closeLabel="关闭" onClose={close}>
    {history&&<div className="db-access-heading"><button className="btn btn-ghost btn-sm db-access-back" onClick={()=>setHistory(undefined)}>← 返回授权列表</button>
        <strong>{history.grant.purpose}</strong><small>{history.grant.connection} · {history.grant.database} · {label[history.grant.status]} · {date(history.grant.created)}</small></div>}
    <div className="db-access-body">{error&&<Notice tone="error">{error}</Notice>}
      {history?<>
        {!history.entries.length&&<p>此授权尚无查询记录。</p>}{history.entries.map(e=><article key={e.id} className="db-access-card">
          <header><strong>{e.outcome==='blocked'?'未执行':e.error?'查询中断或失败':e.rows+' 行'}</strong><small>{date(e.started)} · {e.elapsed} ms</small></header>
          {e.operation==='describe'?<details><summary>查看表结构查询</summary><code>{e.sql}</code></details>:<code>{e.sql}</code>}
          {e.executedSql&&<details><summary>实际执行的 SQL</summary><code>{e.executedSql}</code></details>}{e.role&&<small>执行角色 <code>{e.role}</code></small>}<small>参数 {JSON.stringify(e.params)}</small>{e.error?<small>{e.error}</small>:
            <button className="btn btn-secondary btn-sm db-access-back" disabled={busy} onClick={()=>void act({action:'result',id:e.id})}>查看留档结果</button>}
          {result?.id===e.id&&result.data.more&&<small>本次仅返回部分行</small>}
          {result?.id===e.id&&<div ref={resultView} className="db-scroll"><table aria-label="留档结果"><thead><tr>{result.data.columns.map(c=><th key={c}>{c}</th>)}</tr></thead>
            <tbody>{result.data.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v??'NULL'}</td>)}</tr>)}</tbody></table></div>}
        </article>)}</>:<>
        <div className="db-access-card"><header><strong>本地 MCP</strong><span className="db-access-status">{state?.endpoint?'运行中':'未启用'}</span></header>
          {state?.endpoint?<><small>{state.connection} · {state.database}</small><code>{state.endpoint}</code>
            <div className="db-access-actions"><button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void act({action:'copyConfig'})}>{copied?'已复制配置':'复制客户端配置'}</button>
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void act({action:'stop'})}>停止 MCP</button></div></>:
            <><div className="db-access-actions"><select className="input" aria-label="MCP 数据库连接" value={profile} onChange={e=>setProfile(e.target.value)}>
              {profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.database}</option>)}</select>
              <button className="btn btn-primary btn-sm" disabled={!state||busy||!profile} onClick={()=>void act({action:'start',profile})}>启用 MCP</button></div>
              <small>启用后，客户端可查看此连接的表名。读取数据须经审批，返回结果保存在本机。</small></>}
        </div>
        <h3>访问申请</h3>{state?.grants.length?state.grants.map(g=><GrantCard key={g.id} grant={g} busy={busy} act={act} history={()=>void act({action:'history',id:g.id},g)}/>):<p>尚未收到访问申请。</p>}
      </>}
    </div>
  </Dialog>;
}
