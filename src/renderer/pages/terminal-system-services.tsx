import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {ServiceAction,SystemService} from '../../contracts/terminal-system-services';
import {TerminalLogChat,type LogSelection} from './terminal-log-chat';
import type {ChatConversation} from '../chat/conversation';
import type {TerminalClient} from '../../contracts/terminal';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import './terminal-system-services.css';

const actionLabels:Record<ServiceAction,string>={start:'启动',restart:'重启',stop:'停止'};
const stateLabels:Record<string,string>={active:'活动',failed:'失败',inactive:'未运行',activating:'启动中',deactivating:'停止中',reloading:'重载中'};
function serviceState(row:SystemService) {
  if(row.active==='active' && row.sub==='running')return '运行中';
  if(row.active==='active' && row.sub==='exited')return '已运行结束';
  if(row.active===row.sub || (row.active==='inactive' && row.sub==='dead'))return stateLabels[row.active] ?? row.active;
  return (stateLabels[row.active] ?? row.active)+' · '+row.sub;
}
const diagnostic=(reason:unknown)=>String(reason instanceof Error?reason.message:reason).replace(/^Error invoking remote method .*?: Error: /,'');

function Journal({pane,unit,revision,ask,children}:{pane:string;unit:string;revision:number;ask:(selection:LogSelection)=>void;children:ReactNode}) {
  const log=useRef<HTMLPreElement>(null);
  const [result,setResult]=useState<Awaited<ReturnType<TerminalClient['readServiceJournal']>>>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    setError('');setResult(undefined);
    api.terminal!.readServiceJournal(pane,unit).then(data=>{if(current)setResult(data);},reason=>{if(current)setError(diagnostic(reason));});
    return ()=>{current=false;};
  },[pane,unit,revision]);
  useLayoutEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight;},[result]);
  return <section className="service-journal" aria-label="服务日志">
    <div className="system-service-actions"><h3>最近日志</h3>
      <button className="btn btn-secondary btn-sm" disabled={!result?.text} onClick={()=>{
        if(!result?.text)return;
        const lines=result.text.split('\n');
        ask({label:result.label,id:result.status,revision:result.revision,trusted:result.trusted,line:lines.length,text:lines.at(-1)!});
      }}>问助手</button>{children}</div>
    {error?<p role="alert">{error}</p>:result?<>{result.notice && <p>{result.notice}</p>}
      {result.text?<pre ref={log}>{result.text}</pre>:<p>本次启动没有当前账号可见的日志。</p>}</>:<p role="status">读取日志中…</p>}
  </section>;
}

export function TerminalSystemServices({pane,host,close}:{pane:string;host:string;close:()=>void}) {
  const [rows,setRows]=useState<SystemService[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(true);
  const [revision,setRevision]=useState(0),[query,setQuery]=useState(''),[selected,setSelected]=useState('');
  const [review,setReview]=useState<ServiceAction>(),[auth,setAuth]=useState(false),[running,setRunning]=useState(false);
  const [outcome,setOutcome]=useState(''),[actionError,setActionError]=useState('');
  const [chat,setChat]=useState<{selection:LogSelection;conversation:ChatConversation}>();
  const password=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let current=true;
    setBusy(true);setError('');
    api.terminal!.listSystemServices(pane).then(data=>{
      if(!current)return;
      setRows(data);setSelected(unit=>data.some(row=>row.unit===unit)?unit:'');setBusy(false);
    },reason=>{if(current){setRows([]);setSelected('');setError(diagnostic(reason));setBusy(false);}});
    return ()=>{current=false;};
  },[pane,revision]);
  function dismiss(){
    if(running)return;
    setReview(undefined);setAuth(false);setActionError('');
  }
  async function execute(){
    if(!review || running)return;
    const value=password.current?.value;
    if(password.current)password.current.value='';
    setRunning(true);setActionError('');
    try{
      const result=await api.terminal!.changeSystemService(pane,selected,review,value);
      if(result==='done'){
        setBusy(true);setOutcome('已'+actionLabels[review]);setReview(undefined);setAuth(false);setRevision(i=>i+1);
      }else{
        setAuth(true);
        if(result==='retryPassword'){setActionError('sudo 密码错误，请重新输入。');password.current?.focus();}
      }
    }catch(reason){
      setBusy(true);setActionError(diagnostic(reason));setReview(undefined);setAuth(false);setRevision(i=>i+1);
    }finally{setRunning(false);}
  }
  if(chat)return <TerminalLogChat pane={pane} source={{kind:'systemd'}} {...chat} close={()=>setChat(undefined)}/>;
  if(review)return <Dialog key="review" title={'确认'+actionLabels[review]+'系统服务'} closeLabel="关闭" onClose={dismiss} footer={<>
    <button className="btn btn-secondary" disabled={running} onClick={dismiss}>取消</button>
    <button className={'btn '+(review==='start'?'btn-primary':'btn-danger')} disabled={running} type="submit" form="service-action-confirm">
      {running?'执行中…':'确认'+actionLabels[review]}</button>
  </>}>
    <form id="service-action-confirm" className="system-service-confirm" onSubmit={e=>{e.preventDefault();void execute();}}>
      <dl><dt>SSH 主机</dt><dd>{host}</dd><dt>服务</dt><dd>{selected}</dd></dl>
      {auth && <label>远端 sudo 密码<input ref={password} autoFocus required type="password" className="input" autoComplete="off"/></label>}
      {actionError && <p role="alert">{actionError}</p>}
    </form>
  </Dialog>;
  const currentRow=rows.find(row=>row.unit===selected);
  const actions:ServiceAction[]=currentRow?.active==='active'?['restart','stop']
    :currentRow && ['activating','reloading'].includes(currentRow.active)?['stop']:['start'];
  const needle=query.trim().toLowerCase();
  const visible=rows.filter(row=>(row.unit+' '+row.description).toLowerCase().includes(needle));
  return <Dialog key="list" wide title="系统服务" closeLabel="关闭" onClose={close}>
    <div className="system-services">
      <header><Icon name="server"/><strong>{host}</strong><button type="button" className="btn btn-ghost btn-icon" title="刷新" aria-label="刷新" disabled={busy} onClick={()=>setRevision(i=>i+1)}><Icon name="refresh"/></button></header>
      {error?<p role="alert">{error}</p>:<>
        <input className="input" type="search" aria-label="搜索系统服务" placeholder="搜索服务名或描述" value={query} onChange={e=>{setQuery(e.target.value);setSelected('');setOutcome('');setActionError('');}}/>
        {visible.length>0?<ul className="system-service-list">{visible.map(row=><li key={row.unit}>
          <button type="button" aria-pressed={selected===row.unit} onClick={()=>{setSelected(row.unit);setOutcome('');setActionError('');}}>
            <span><strong>{row.unit}</strong><small>{row.description || row.load}</small></span>
            <span className="system-service-state" data-failed={row.active==='failed'}>{serviceState(row)}</span>
          </button></li>)}</ul>:<p role="status">{busy?'读取服务中…':query?'没有匹配的服务':'没有可显示的系统服务'}</p>}
        {currentRow && !busy && <Journal key={selected} pane={pane} unit={selected} revision={revision} ask={selection=>setChat({selection,conversation:{turns:[]}})}>
          {outcome && <span role="status">{outcome}</span>}
          {actions.map(action=>
            <button key={action} className="btn btn-secondary btn-sm" disabled={busy || currentRow.active==='deactivating'}
              onClick={()=>{setOutcome('');setActionError('');setReview(action);}}>{actionLabels[action]}</button>)}
        </Journal>}
      </>}
      {actionError && <p role="alert">{actionError}</p>}
    </div>
  </Dialog>;
}
