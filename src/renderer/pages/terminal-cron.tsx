import {useEffect,useMemo,useState} from 'react';
import {nextCronRuns,type CronJob,type CronRequest,type CronTable} from '../../contracts/terminal-cron';
import {api} from '../lib/bridge';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import './terminal-cron.css';

type Draft=Pick<CronJob,'schedule'|'command'|'zone'> & {line?:number};
const diagnostic=(reason:unknown)=>String(reason instanceof Error?reason.message:reason).replace(/^Error invoking remote method .*?: Error: /,'');
function preview(schedule:string,zone:string,now:number){
  try{
    const times=nextCronRuns(schedule,zone,now);
    if(times===null)return {notice:'无法识别服务器时区，无法预览执行时间。'};
    if(!times.length)return {times:[]};
    const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
    return {times:times.map(time=>formatter.format(time))};
  }catch(reason){return {error:diagnostic(reason)};}
}
export function TerminalCron({pane,host,close}:{pane:string;host:string;close:()=>void}){
  const [table,setTable]=useState<CronTable>();
  const [draft,setDraft]=useState<Draft>();
  const [busy,setBusy]=useState(true),[error,setError]=useState('');
  const [clockOffset,setClockOffset]=useState(0);
  function loaded(data:CronTable){
    setClockOffset(data.now-Date.now());setTable(data);setBusy(false);
  }
  useEffect(()=>{
    let current=true;
    api.terminal!.cronRequest(pane,{kind:'list'}).then(data=>{if(current)loaded(data);},reason=>{if(current){setBusy(false);setError(diagnostic(reason));}});
    return ()=>{current=false;};
  },[pane]);
  async function request(req:CronRequest){
    setBusy(true);setError('');
    try{loaded(await api.terminal!.cronRequest(pane,req));setDraft(undefined);}
    catch(reason){setError(diagnostic(reason));setBusy(false);}
  }
  const schedule=draft?.schedule,zone=draft?.zone;
  const [previewTick,setPreviewTick]=useState(0);
  const editing=!!draft;
  useEffect(()=>{
    if(!editing)return;
    const timer=setTimeout(()=>setPreviewTick(i=>i+1),60000-(Date.now()+clockOffset)%60000);
    return ()=>clearTimeout(timer);
  },[editing,clockOffset,previewTick]);
  const next=useMemo(()=>schedule!==undefined && zone!==undefined
    ?preview(schedule,zone,Date.now()+clockOffset):undefined,[schedule,zone,clockOffset,previewTick]);
  const finish=()=>{if(!busy)close();};
  function cancel(){setDraft(undefined);setError('');}
  return <Dialog wide title={draft?draft.line===undefined?'新增定时任务':'编辑定时任务':'定时任务'} closeLabel="关闭" onClose={finish} onDismiss={()=>{if(!busy){if(draft)cancel();else close();}}}
    footer={draft && <><button className="btn btn-secondary" disabled={busy} onClick={cancel}>取消</button>
      <button className="btn btn-primary" form="cron-form" type="submit" disabled={busy || !draft.command.trim() || !!next?.error}>保存任务</button></>}>
    <div className="terminal-cron">
      <div className="cron-host"><Icon name="server"/><strong>{host}</strong>
        {table && <small>{!host.startsWith(table.user+'@') && table.user+' · '}{table.zone || '时区未知'}</small>}
        {!draft && <button aria-label="刷新" title="刷新" className="btn btn-ghost btn-icon" disabled={busy} onClick={()=>void request({kind:'list'})}><Icon name="refresh"/></button>}
      </div>
      {draft && table?<form id="cron-form" onSubmit={e=>{e.preventDefault();if(!busy && !next?.error)void request({kind:'save',revision:table.revision,line:draft.line,schedule:draft.schedule,command:draft.command});}}>
        <label><span>执行计划 <small aria-hidden="true" className="cron-fields-hint">分 · 时 · 日 · 月 · 星期</small></span><input aria-label="执行计划" autoFocus className="input" value={draft.schedule} placeholder="0 2 * * *" onChange={e=>setDraft({...draft,schedule:e.target.value})}/></label>
        <label>命令<input required className="input" value={draft.command} onChange={e=>setDraft({...draft,command:e.target.value})}/></label>
        <section className="cron-preview" aria-label="执行时间预览"><h3>接下来三次 <small>{draft.zone}</small></h3>
          {next?.error || next?.notice?<p>{next.error || next.notice}</p>:next?.times?.length?<ol>{next.times.map(time=><li key={time}>{time}</li>)}</ol>:<p>随 cron 启动执行。</p>}
        </section>
      </form>:table?<><div className="cron-heading"><h3>当前账号的任务</h3>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>{setError('');setDraft({schedule:'0 2 * * *',command:'',zone:table.appendZone});}}><Icon name="plus" size={14}/>新增任务</button></div>
        {table.jobs.length?<ul className="cron-list">{table.jobs.map(job=><li key={job.line}>
          <div className="cron-job"><div><code>{job.schedule}</code><span>{job.enabled?'已启用':'已停用'}</span></div><pre>{job.command}</pre></div>
          <div className="cron-actions"><button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>{setError('');setDraft(job);}}>编辑</button>
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void request({kind:'toggle',revision:table.revision,line:job.line})}>{job.enabled?'停用':'恢复'}</button></div>
        </li>)}</ul>:<p>此账号还没有定时任务。</p>}</>:busy && <p role="status">正在读取 crontab…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </Dialog>;
}
