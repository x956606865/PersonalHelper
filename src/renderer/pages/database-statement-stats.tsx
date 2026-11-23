import {useEffect,useState} from 'react';
import type {DbReply,StatementOrder} from '../../contracts/database';
import {Icon} from '../components/icon';
import {Notice} from '../components/ui';
import {api} from '../lib/bridge';

const labels={total:'总耗时',mean:'平均耗时',calls:'调用次数'};
function time(ms:number){
  return ms>=1000?(ms/1000).toFixed(2)+' s':ms.toFixed(2)+' ms';
}

export function StatementStatsPanel({session}:{session:string}){
  const [order,setOrder]=useState<StatementOrder>('total'),[revision,setRevision]=useState(0);
  const [snapshot,setSnapshot]=useState<Extract<DbReply,{kind:'statementStats'}>>(),[error,setError]=useState('');
  const [input,setInput]=useState(''),[search,setSearch]=useState(''),[mine,setMine]=useState(false);
  const [selected,setSelected]=useState<number>();
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'statementStats',session,order,search,mine}).then(reply=>{
      if(live && reply.kind==='statementStats')setSnapshot(reply);
    },e=>{if(live)setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));});
    return ()=>{live=false;};
  },[session,order,search,mine,revision]);
  function refresh(next:StatementOrder){
    setError('');setSelected(undefined);setSnapshot(undefined);setOrder(next);setRevision(n=>n+1);
  }
  const detail=selected===undefined?undefined:snapshot?.rows[selected];
  return <section className="db-stats" aria-label="SQL 耗时排行">
    <header><span>累计执行统计 · 前 50 条</span><button className="btn btn-secondary btn-sm" disabled={!snapshot && !error} onClick={()=>refresh(order)}>
      <Icon name="refresh" size={14}/>刷新</button></header>
    {!snapshot?.unavailable && <form className="db-stats-filter" aria-label="筛选统计" onSubmit={e=>{
      e.preventDefault();setSearch(input.trim());refresh(order);
    }}>
      <input className="input" type="search" maxLength={256} aria-label="SQL 片段" placeholder="查找 SQL 片段" value={input} onChange={e=>setInput(e.target.value)}/>
      <button className="btn btn-secondary btn-sm" type="submit">查找</button>
      {search && <button type="button" className="btn btn-ghost btn-sm" onClick={()=>{setInput('');setSearch('');refresh(order);}}>清除</button>}
      <label><input type="checkbox" checked={mine} onChange={e=>{setMine(e.target.checked);refresh(order);}}/>仅我的 SQL</label>
    </form>}
    {detail && <section aria-label="SQL 文本" className="db-session-detail"><h3>SQL 文本 · {detail.role}</h3><pre>{detail.sql}</pre></section>}
    {error?<Notice tone="error">{error}</Notice>:!snapshot?<p role="status">正在读取…</p>:snapshot.unavailable?<p role="status">{snapshot.unavailable}</p>:
      <div className="db-scroll"><table aria-label="SQL 耗时排行"><thead><tr><th scope="col">SQL</th><th scope="col">账号</th>
        {(['calls','total','mean'] as const).map(key=><th key={key} scope="col" aria-sort={order===key?'descending':'none'}>
          <button onClick={()=>refresh(key)}>{labels[key]}<span aria-hidden="true">{order===key?'↓':'↕'}</span></button></th>)}
      </tr></thead><tbody>{snapshot.rows.map((row,i)=><tr key={i} data-selected={selected===i}>
        <td>{row.sql?<button className="db-statement-text" title={row.sql} aria-expanded={selected===i}
          onClick={()=>setSelected(selected===i?undefined:i)}>{row.sql}</button>:<em>当前账号不可见</em>}</td>
        <td>{row.role}</td><td>{row.calls}</td><td>{time(row.total)}</td><td>{time(row.mean)}</td>
      </tr>)}</tbody></table>{!snapshot.rows.length && <p>{search || mine?'没有符合条件的执行统计。':'当前库还没有执行统计。'}</p>}</div>}
  </section>;
}
