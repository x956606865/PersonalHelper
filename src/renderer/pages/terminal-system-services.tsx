import {useEffect,useState} from 'react';
import type {SystemService} from '../../contracts/terminal-system-services';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import './terminal-system-services.css';

const stateLabels:Record<string,string>={active:'活动',failed:'失败',inactive:'未运行',activating:'启动中',deactivating:'停止中',reloading:'重载中'};
function serviceState(row:SystemService) {
  if(row.active==='active' && row.sub==='running')return '运行中';
  if(row.active==='active' && row.sub==='exited')return '已运行结束';
  if(row.active===row.sub || (row.active==='inactive' && row.sub==='dead'))return stateLabels[row.active] ?? row.active;
  return (stateLabels[row.active] ?? row.active)+' · '+row.sub;
}
const diagnostic=(reason:unknown)=>String(reason instanceof Error?reason.message:reason).replace(/^Error invoking remote method .*?: Error: /,'');

function Journal({pane,unit,revision}:{pane:string;unit:string;revision:number}) {
  const [result,setResult]=useState<{text:string;notice:string}>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    setError('');setResult(undefined);
    api.terminal!.readServiceJournal(pane,unit).then(data=>{if(current)setResult(data);},reason=>{if(current)setError(diagnostic(reason));});
    return ()=>{current=false;};
  },[pane,unit,revision]);
  return <section className="service-journal" aria-label="服务日志">
    <h3>最近日志</h3>
    {error?<p role="alert">{error}</p>:result?<>{result.notice && <p>{result.notice}</p>}
      {result.text?<pre>{result.text}</pre>:<p>本次启动没有当前账号可见的日志。</p>}</>:<p role="status">读取日志中…</p>}
  </section>;
}

export function TerminalSystemServices({pane,host,close}:{pane:string;host:string;close:()=>void}) {
  const [rows,setRows]=useState<SystemService[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(true);
  const [revision,setRevision]=useState(0),[query,setQuery]=useState(''),[selected,setSelected]=useState('');
  useEffect(()=>{
    let current=true;
    setBusy(true);setError('');
    api.terminal!.listSystemServices(pane).then(data=>{
      if(!current)return;
      setRows(data);setSelected(unit=>data.some(row=>row.unit===unit)?unit:'');setBusy(false);
    },reason=>{if(current){setRows([]);setSelected('');setError(diagnostic(reason));setBusy(false);}});
    return ()=>{current=false;};
  },[pane,revision]);
  const needle=query.trim().toLowerCase();
  const visible=rows.filter(row=>(row.unit+' '+row.description).toLowerCase().includes(needle));
  return <Dialog wide title="系统服务" closeLabel="关闭" onClose={close}>
    <div className="system-services">
      <header><Icon name="server"/><strong>{host}</strong><button type="button" className="btn btn-ghost btn-icon" title="刷新" aria-label="刷新" disabled={busy} onClick={()=>setRevision(i=>i+1)}><Icon name="refresh"/></button></header>
      {error?<p role="alert">{error}</p>:<>
        <input className="input" type="search" aria-label="搜索系统服务" placeholder="搜索服务名或描述" value={query} onChange={e=>{setQuery(e.target.value);setSelected('');}}/>
        {visible.length>0?<ul className="system-service-list">{visible.map(row=><li key={row.unit}>
          <button type="button" aria-pressed={selected===row.unit} onClick={()=>setSelected(row.unit)}>
            <span><strong>{row.unit}</strong><small>{row.description || row.load}</small></span>
            <span className="system-service-state" data-failed={row.active==='failed'}>{serviceState(row)}</span>
          </button></li>)}</ul>:<p role="status">{busy?'读取服务中…':query?'没有匹配的服务':'没有已加载的系统服务'}</p>}
        {selected && <Journal key={selected} pane={pane} unit={selected} revision={revision}/>}
      </>}
    </div>
  </Dialog>;
}
