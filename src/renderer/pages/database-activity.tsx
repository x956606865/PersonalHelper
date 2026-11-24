import {useEffect,useState} from 'react';
import type {DbActivity} from '../../contracts/database';
import {api} from '../lib/bridge';
import {Icon} from '../components/icon';
import {Notice} from '../components/ui';

const stateNames:Record<string,string>={
  active:'运行中',idle:'空闲','idle in transaction':'事务内空闲',
  'idle in transaction (aborted)':'事务已中止',disabled:'未采集',
};
function status(row:DbActivity){
  if(row.blockers.length || row.waitType==='Lock')return '等待锁';
  return row.state?(stateNames[row.state]??row.state):'不可见';
}
function duration(seconds:number|null){
  if(seconds===null)return '—';
  if(seconds<1)return '< 1 秒';
  if(seconds<60)return seconds+' 秒';
  return Math.floor(seconds/60)+' 分 '+seconds%60+' 秒';
}

function SessionSql({row}:{row:DbActivity}){
  return <><h3>{!row.state || row.state==='active'?'当前 SQL':'最近 SQL'}</h3>
    {row.sql?<pre>{row.sql}</pre>:<span>{!row.state?'当前账号不可见':'暂无 SQL'}</span>}</>;
}

function LockChain({waiter,rows}:{waiter:DbActivity;rows:DbActivity[]}){
  const sessions=new Map(rows.map(row=>[row.pid,row]));
  // Each session is shown once, with all of its outgoing waits explicitly listed.
  const reachable=new Set([waiter.pid]);
  for(const pid of reachable){
    for(const blocker of sessions.get(pid)?.blockers??[])reachable.add(blocker);
  }
  return <section className="db-lock-chain" aria-label="锁等待链"><h3>锁等待链</h3>
    <ol>{Array.from(reachable,pid=>{
      const row=sessions.get(pid);
      if(!row)return <li key={pid}>{pid===0?'预备事务':`PID ${pid} · 当前库快照中无会话详情`}</li>;
      const blockers=[...new Set(row.blockers)];
      return <li key={pid}><header><strong>PID {pid}</strong><span className="db-lock-app">{row.application||'—'}</span>
        <span className={blockers.length?'db-waiting':''}>{status(row)}</span>
        {blockers.length>0 && <span className="db-lock-edge">等待 PID <b>{blockers.join('、')}</b></span>}</header>
        <SessionSql row={row}/>
      </li>;
    })}</ol></section>;
}

export function ActivityPanel({session}:{session:string}){
  const [rows,setRows]=useState<DbActivity[]>([]),[selected,setSelected]=useState<number>();
  const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request({kind:'activity',session}).then(reply=>{
      if(!live || reply.kind!=='activity')return;
      setRows(reply.sessions);
      setSelected(pid=>reply.sessions.some(row=>row.pid===pid)?pid:undefined);
    }).catch(e=>{
      if(live){setRows([]);setSelected(undefined);setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));}
    }).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[session,revision]);
  const detail=rows.find(row=>row.pid===selected);
  return <section className="db-activity" aria-label="数据库活动与锁等待">
    <header><span role="status">{loading?'正在读取…':error?'读取失败':rows.length+' 个会话'}</span>
      <button className="btn btn-secondary btn-sm" disabled={loading} onClick={()=>{setLoading(true);setError('');setRevision(n=>n+1);}}>
        <Icon name="refresh" size={14}/>刷新</button></header>
    {error && <Notice tone="error">{error}</Notice>}
    {rows.length>0?<div className="db-scroll"><table aria-label="数据库会话"><thead><tr>
      {['PID','应用名','状态','运行时长','等待事件'].map(label=><th scope="col" key={label}>{label}</th>)}
    </tr></thead><tbody>{rows.map(row=><tr key={row.pid} data-selected={selected===row.pid}
      onClick={()=>setSelected(row.pid)}>
      <td><button className="db-session-pid" aria-label={'查看 PID '+row.pid} aria-pressed={selected===row.pid}>{row.pid}</button></td>
      <td>{row.application||'—'}</td><td><span className={status(row)==='等待锁'?'db-waiting':''}>{status(row)}</span></td>
      <td>{duration(row.seconds)}</td><td>{[row.waitType,row.waitEvent].filter(Boolean).join(' / ')||'—'}</td>
    </tr>)}</tbody></table></div>:!loading && !error && <p>当前库没有其他会话。</p>}
    {detail && <section className="db-session-detail" aria-label="会话详情">
      {detail.blockers.length?<LockChain waiter={detail} rows={rows}/>:<>
        <header><strong>PID {detail.pid}</strong><span>阻塞 PID <b>无</b></span></header>
        <SessionSql row={detail}/>
      </>}
    </section>}
  </section>;
}
