import {useEffect,useRef,useState} from 'react';
import {pm2Channels,type Pm2Channel,type Pm2Process,type Pm2Request,type Pm2View} from '../../contracts/terminal-pm2';
import {api} from '../lib/bridge';
import {Icon} from '../components/icon';
import {Dialog} from '../components/ui';
import {TerminalLogChat,type LogSelection} from './terminal-log-chat';
import type {ChatConversation} from '../chat/conversation';
import './terminal-pm2.css';

const states:Record<string,string>={online:'运行中',stopped:'已停止',errored:'出错',launching:'启动中',stopping:'停止中','waiting restart':'等待重启'};
type Change=Extract<Pm2Request,{kind:'start'|'restart'|'stop'}>;
const verbs={start:'启动',restart:'重启',stop:'停止'};
const errorText=(error:unknown)=>String(error).replace(/^Error: Error invoking remote method '[^']+': Error: /,'');
type LogView=Extract<Pm2View,{kind:'logs'}>;

export function TerminalPm2({pane,host,home,cwd,close,install}:{pane:string;host:string;home?:string;cwd?:string;close:()=>void;install?:()=>void}) {
  const [selected,setSelected]=useState<Pick<Pm2Process,'id'|'name'>>(),[view,setView]=useState<Pm2View>();
  const [channel,setChannel]=useState<Pm2Channel>('all'),[log,setLog]=useState<LogView>();
  const [pending,setPending]=useState<Change>(),[busy,setBusy]=useState(false),lock=useRef(false);
  const [error,setError]=useState(''),[actionError,setActionError]=useState(''),[refresh,setRefresh]=useState(0);
  const [chat,setChat]=useState<{selection:LogSelection;conversation:ChatConversation}>();
  const request=(r:Pm2Request)=>api.terminal!.pm2Request(pane,r);
  const proc=view?.kind==='list' ? view.processes.find(p=>p.id===selected?.id && p.name===selected.name) : undefined;
  useEffect(()=>{
    let active=true,timer:number;
    async function read() {
      try {
        const result=await api.terminal!.pm2Request(pane,{kind:'list',home});
        if(!active)return;
        setView(result);setError('');
        const exists=result.kind==='list' && selected && result.processes.some(p=>p.id===selected.id && p.name===selected.name);
        if(exists) {
          const logs=await api.terminal!.pm2Request(pane,{kind:'logs',...selected,home:result.home,channel});
          if(active)setLog(logs.kind==='logs'?logs:undefined);
        } else if(selected){setSelected(undefined);setLog(undefined);}
      } catch(e) {if(active){setError(errorText(e));setLog(undefined);}}
      if(active)timer=window.setTimeout(read,5000);
    }
    void read();return ()=>{active=false;window.clearTimeout(timer);};
  },[pane,home,selected,channel,refresh]);
  function select(process?:Pm2Process) {setLog(undefined);setActionError('');setSelected(process);setChannel('all');}
  const resolved=view && 'home' in view ? view.home : undefined;
  async function newService() {
    if(!resolved)return;
    const directory=cwd || await api.terminal!.workingDirectory(pane).catch(()=>undefined);
    setActionError('');setPending({kind:'start',home:resolved,cwd:directory || '',script:'',name:'',runtime:'node'});
  }
  async function apply() {
    if(!pending || lock.current)return;
    lock.current=true;setBusy(true);setActionError('');
    try {await request(pending);setPending(undefined);setRefresh(n=>n+1);}
    catch(e){setActionError(errorText(e));}
    finally{lock.current=false;setBusy(false);}
  }
  async function ask() {
    if(!log?.output)return;
    const lines=log.output.split('\n'),line=lines.length;
    try {
      const result=await request({kind:'selectLog',revision:log.revision,line});
      if(result.kind==='logSelection')setChat({selection:{...result,revision:log.revision,id:'',line,text:lines[line-1]!},conversation:{turns:[]}});
    } catch(e){setActionError(errorText(e));}
  }
  const cancel=()=>{if(!lock.current){setPending(undefined);setActionError('');}};
  return <><section className="terminal-pm2" aria-label="PM2 进程面板">
    <header>{selected && <button className="terminal-icon" aria-label="返回进程列表" onClick={()=>select()}><Icon name="arrowLeft" size={14}/></button>}
      <strong>{selected ? selected.name : 'PM2 进程'}</strong><span title={resolved}>{host}</span>
      {resolved && view?.kind!=='missing' && !selected && <button className="btn btn-secondary btn-sm pm2-start" onClick={()=>void newService()}>启动服务</button>}
      <button className="terminal-icon pm2-refresh" aria-label="刷新 PM2" onClick={()=>setRefresh(n=>n+1)}><Icon name="refresh" size={14}/></button>
      <button className="terminal-icon" aria-label="关闭 PM2 面板" onClick={close}><Icon name="x" size={14}/></button></header>
    {proc && resolved && <div className="pm2-detail"><span>#{proc.id} · {states[proc.status] ?? proc.status} · 重启 {proc.restarts} 次</span>
      {(['restart','stop'] as const).map(kind=><button key={kind} disabled={kind==='stop' && proc.status==='stopped'} className="btn btn-secondary btn-sm"
        onClick={()=>{setActionError('');setPending({kind,name:proc.name,id:proc.id,home:resolved});}}>{verbs[kind]}</button>)}</div>}
    {proc && <div className="pm2-channels"><div role="group" aria-label="日志分类">{(Object.keys(pm2Channels) as Pm2Channel[]).map(key=>
      <button key={key} aria-pressed={channel===key} onClick={()=>{if(channel!==key){setLog(undefined);setChannel(key);}}}>{pm2Channels[key]}</button>)}</div>
      <button className="btn btn-secondary btn-sm" disabled={!log?.output} onClick={()=>void ask()}>问助手</button></div>}
    <div className="pm2-content">
      {(actionError && !pending || error) && <p role="alert">{actionError || error}</p>}
      {!view ? !error && <p role="status">正在读取…</p> : view.kind==='missing' ?
        <p>当前环境未安装 PM2。{install && <button className="btn btn-secondary btn-sm" onClick={install}>打开软件列表</button>}</p> :
        view.kind==='inactive' ? <p>PM2 守护进程未运行。</p> :
        selected ? <pre aria-label="进程日志">{log ? log.output || '暂无日志' : '正在读取…'}</pre> :
        view.kind==='list' && (view.processes.length ? <table><thead><tr><th>进程</th><th>状态</th><th>重启次数</th><th>CPU</th><th>内存</th></tr></thead>
          <tbody>{view.processes.map(p=><tr key={p.id} onClick={()=>select(p)}>
            <td><button onClick={e=>{e.stopPropagation();select(p);}} aria-label={'查看 '+p.name+' 日志'}>{p.name}</button><small>#{p.id}</small></td>
            <td><i data-online={p.status==='online'}/>{states[p.status] ?? p.status}</td><td>{p.restarts}</td><td>{p.cpu}%</td>
            <td>{(p.memory/1048576).toLocaleString('zh-CN',{maximumFractionDigits:1})} MiB</td>
          </tr>)}</tbody></table> : <p>没有托管的进程。</p>)}
    </div>
  </section>
  {pending && <Dialog title={verbs[pending.kind]+(pending.kind==='start'?' PM2 服务':' PM2 进程？')} onClose={cancel} footer={<>
    <button disabled={busy} className="btn btn-secondary" onClick={cancel}>取消</button>
    <button disabled={busy || pending.kind==='start' && (!pending.name.trim() || !pending.script.trim() || !pending.cwd.startsWith('/'))}
      className={'btn '+(pending.kind==='stop'?'btn-danger':'btn-primary')} onClick={()=>void apply()}>{busy?'正在'+verbs[pending.kind]+'…':'确认'+verbs[pending.kind]}</button></>}>
    <dl className="pm2-target"><dt>主机</dt><dd>{host}</dd><dt>PM2_HOME</dt><dd>{pending.home}</dd>
      {pending.kind!=='start' && <><dt>进程名</dt><dd>{pending.name}</dd><dt>进程 ID</dt><dd>{pending.id}</dd></>}</dl>
    {pending.kind==='start' && <div className="pm2-fields">{([['name','进程名','payments-api'],['cwd','工作目录','/srv/payments'],['script','入口文件','server.js']] as const)
      .map(([key,label,hint])=><label key={key}>{label}<input className="input" disabled={busy} value={pending[key]} placeholder={hint}
        onChange={e=>setPending({...pending,[key]:e.target.value})}/></label>)}<label>运行方式<select className="input" disabled={busy} value={pending.runtime}
        onChange={e=>setPending({...pending,runtime:e.target.value as typeof pending.runtime})}>
        <option value="node">Node.js</option><option value="bash">Bash</option><option value="sh">sh</option>
        <option value="python3">Python 3</option><option value="exec">直接执行文件</option></select></label></div>}
    {actionError && <p role="alert" className="danger-text">{actionError}</p>}
  </Dialog>}
  {chat && <TerminalLogChat pane={pane} source={{kind:'pm2'}} {...chat} close={()=>setChat(undefined)}/>}</>;
}
