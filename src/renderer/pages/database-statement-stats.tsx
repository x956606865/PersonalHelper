import {useEffect,useState} from 'react';
import type {DatabaseProfile,DbReply,StatementOrder} from '../../contracts/database';
import {Icon} from '../components/icon';
import {Notice} from '../components/ui';
import {api} from '../lib/bridge';

import {StatementPlan} from './database-statement-plan';

const labels={total:'总耗时',mean:'平均耗时',calls:'调用次数'};
function time(ms:number){
  return ms>=1000?(ms/1000).toFixed(2)+' s':ms.toFixed(2)+' ms';
}

export function StatementStatsPanel({session,profile}:{session:string;profile:DatabaseProfile}){
  const [order,setOrder]=useState<StatementOrder>('total'),[revision,setRevision]=useState(0);
  const [snapshot,setSnapshot]=useState<Extract<DbReply,{kind:'statementStats'}>>(),[error,setError]=useState('');
  const [input,setInput]=useState(''),[search,setSearch]=useState(''),[mine,setMine]=useState(false);
  const [planSql,setPlanSql]=useState<string>();
  const [selected,setSelected]=useState<number>();
  const [observation,setObservation]=useState<Extract<DbReply,{kind:'observation'}>>();
  const [interval,setIntervalView]=useState(false),[sampling,setSampling]=useState(false),[sampleError,setSampleError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'observation',session,action:'status'}).then(r=>{
      if(live && r.kind==='observation'){setObservation(r);setIntervalView(r.started!==undefined);}
    },e=>{if(live)setSampleError(String(e));});
    return ()=>{live=false;};
  },[session]);
  async function sample(action:'start'|'end'){
    setSampling(true);setSampleError('');
    try{
      const r=await api.database!.request({kind:'observation',session,action});
      if(r.kind==='observation'){setObservation(r);setIntervalView(true);setSelected(undefined);}
    }catch(e){setSampleError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));}
    finally{setSampling(false);}
  }
  useEffect(()=>{
    if(interval)return;
    let live=true;
    api.database!.request({kind:'statementStats',session,order,search,mine}).then(reply=>{
      if(live && reply.kind==='statementStats')setSnapshot(reply);
    },e=>{if(live)setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));});
    return ()=>{live=false;};
  },[session,order,search,mine,revision,interval]);
  function refresh(next:StatementOrder){
    setError('');setSelected(undefined);setSnapshot(undefined);setOrder(next);setRevision(n=>n+1);
  }
  const observing=observation?.started!==undefined && observation.ended===undefined;
  const shown=interval?observation:snapshot;
  const detail=selected===undefined?undefined:shown?.rows[selected];
  const clock=(ms:number)=>new Date(ms).toLocaleTimeString();
  return <section className="db-stats" aria-label="SQL 耗时排行">
    <header><span>{interval && observation?.started!==undefined?
      (observing?'观测中 · '+clock(observation.started)+' 开始':'区间排行 · 可见 SQL 前 50 条 · '+clock(observation.started)+' – '+clock(observation.ended!)):
      '累计执行统计 · 前 50 条'}</span>
      <div className="db-stats-actions">
      {observation?.started!==undefined && <button className="btn btn-ghost btn-sm" onClick={()=>{setIntervalView(!interval);setSelected(undefined);}}>
        {interval?'查看累计排行':'查看区间排行'}</button>}
      {!interval && <button className="btn btn-secondary btn-sm" disabled={!snapshot && !error} onClick={()=>refresh(order)}>
        <Icon name="refresh" size={14}/>刷新</button>}
      <button className="btn btn-secondary btn-sm" disabled={sampling || !observation || (!observing && !!snapshot?.unavailable)}
        onClick={()=>void sample(observing?'end':'start')}><Icon name={observing?'square':'play'} size={14}/>
        {sampling?'正在采样…':observing?'结束观测':observation?.ended?'重新观测':'开始观测'}</button></div></header>
    {sampleError && <Notice tone="error">{sampleError}</Notice>}
    {!interval && !snapshot?.unavailable && <form className="db-stats-filter" aria-label="筛选统计" onSubmit={e=>{
      e.preventDefault();setSearch(input.trim());refresh(order);
    }}>
      <input className="input" type="search" maxLength={256} aria-label="SQL 片段" placeholder="查找 SQL 片段" value={input} onChange={e=>setInput(e.target.value)}/>
      <button className="btn btn-secondary btn-sm" type="submit">查找</button>
      {search && <button type="button" className="btn btn-ghost btn-sm" onClick={()=>{setInput('');setSearch('');refresh(order);}}>清除</button>}
      <label><input type="checkbox" checked={mine} onChange={e=>{setMine(e.target.checked);refresh(order);}}/>仅我的 SQL</label>
    </form>}
    {detail && <section aria-label="SQL 文本" className="db-session-detail"><header><h3>SQL 文本 · {detail.role}</h3>
      {detail.sql && <button className="btn btn-secondary btn-sm" onClick={()=>setPlanSql(detail.sql!)}>查看计划</button>}</header><pre>{detail.sql}</pre></section>}
    {interval && observing?<p role="status">结束观测后查看区间内完成的 SQL。</p>:!interval && error?<Notice tone="error">{error}</Notice>:!shown?<p role="status">正在读取…</p>:shown.unavailable?<p role="status">{shown.unavailable}</p>:
      <div className="db-scroll"><table aria-label="SQL 耗时排行"><thead><tr><th scope="col">SQL</th><th scope="col">账号</th>
        {(['calls','total','mean'] as const).map(key=><th key={key} scope="col" aria-sort={(interval?'total':order)===key?'descending':'none'}>
          {interval?<span>{labels[key]}{key==='total'?' ↓':''}</span>:<button onClick={()=>refresh(key)}>{labels[key]}<span aria-hidden="true">{order===key?'↓':'↕'}</span></button>}</th>)}
      </tr></thead><tbody>{shown.rows.map((row,i)=><tr key={i} data-selected={selected===i}>
        <td>{row.sql?<button className="db-statement-text" title={row.sql} aria-expanded={selected===i}
          onClick={()=>setSelected(selected===i?undefined:i)}>{row.sql}</button>:<em>当前账号不可见</em>}</td>
        <td>{row.role}</td><td>{row.calls}</td><td>{time(row.total)}</td><td>{time(row.mean)}</td>
      </tr>)}</tbody></table>{!shown.rows.length && <p>{interval?'区间内没有可见的 SQL 执行记录。':search || mine?'没有符合条件的执行统计。':'当前库还没有执行统计。'}</p>}</div>}
    {planSql && <StatementPlan session={session} profile={profile} sql={planSql} close={()=>setPlanSql(undefined)}/>}
  </section>;
}
