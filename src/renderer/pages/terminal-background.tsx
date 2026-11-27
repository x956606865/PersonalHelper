import {useEffect,useRef,useState} from 'react';
import {canKeepBoth,type TransferSelection} from '../../contracts/terminal';
import {TransferCopyName} from './terminal-transfer-copy-name';
import {TransferProgress} from './terminal-transfer-progress';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import type {BackgroundTask,BackgroundSnapshot} from '../../contracts/terminal-background';

const states:Record<BackgroundTask['status'],string>={running:'运行中',stopping:'正在停止',stopped:'已停止',unconfirmed:'远端状态未确认',succeeded:'成功',failed:'失败'};
const failure=(error:unknown)=>String(error).replace(/^(?:Error: )?Error invoking remote method 'terminal:background-[^']+': (?:Error: )?/,'');
export function TerminalBackground({pane,host,remoteDirectory,initialTaskId,close}:{initialTaskId?:string;pane?:string;host?:string;remoteDirectory?:string;close:()=>void}) {
  const client=api.terminal!;
  const [cwd,setCwd]=useState<string>();
  const [command,setCommand]=useState('');
  const [copyFile,setCopyFile]=useState<TransferSelection>();
  const [selected,setSelected]=useState<string|undefined>(initialTaskId);
  const [data,setData]=useState<BackgroundSnapshot>({tasks:[]});
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[revision,setRevision]=useState(0);
  const log=useRef<HTMLPreElement>(null),follow=useRef(true);
  const task=data.tasks.find(t=>t.id===selected);
  const group=initialTaskId ? data.tasks.find(t=>t.id===initialTaskId)?.batch : undefined;
  const tasks=group ? data.tasks.filter(t=>t.batch?.id===group.id) : data.tasks;
  useEffect(()=>{
    let active=true;
    setCwd(undefined);
    if(pane) {
      const location=host ? Promise.resolve(remoteDirectory) : client.workingDirectory(pane);
      location.then(dir=>{if(active)setCwd(dir);}).catch(e=>{if(active)setError(failure(e));});
    }
    return ()=>{active=false;};
  },[pane,host,remoteDirectory,client]);
  useEffect(()=>{
    let active=true,timer:number;
    async function read() {
      try {
        const next=await client.backgroundSnapshot(selected);
        if(!active)return;
        setData(next);
        if(next.tasks.length && !next.tasks.some(t=>t.id===selected)) setSelected(next.tasks[0]!.id);
        if(next.tasks.some(t=>t.status==='running'||t.status==='stopping')) timer=window.setTimeout(read,700);
      } catch(e) {if(active)setError(failure(e));}
      finally {if(active)setLoading(false);}
    }
    void read();
    return ()=>{active=false;window.clearTimeout(timer);};
  },[selected,revision,client]);
  useEffect(()=>{if(log.current && follow.current) log.current.scrollTop=log.current.scrollHeight;},[data.log,selected]);
  async function start() {
    if(!pane||!cwd||!command.trim()||busy) return;
    setBusy(true);setError('');
    try {
      const id=await client.startBackground(pane,cwd,command);
      follow.current=true;setSelected(id);setCommand('');setRevision(n=>n+1);
    } catch(e) {setError(failure(e));}
    finally {setBusy(false);}
  }
  async function stop(id:string) {
    setBusy(true);setError('');
    try {await client.stopBackground(id);setRevision(n=>n+1);}
    catch(e) {setError(failure(e));}
    finally {setBusy(false);}
  }
  async function retry(id:string,item?:string) {
    setBusy(true);setError('');
    try {if(task?.transfer)await client.retryFileTransfer(id,item);else await client.retryBackground(id);follow.current=true;setRevision(n=>n+1);}
    catch(e) {setError(failure(e));}
    finally {setBusy(false);}
  }
  if(copyFile && task?.transfer)return <TransferCopyName file={copyFile} scope={{job:task.id}}
    destination={task.transfer.destination?'本机 · '+task.transfer.destination:task.host+' · '+task.cwd}
    close={()=>setCopyFile(undefined)} onSave={()=>{setCopyFile(undefined);setRevision(n=>n+1);}}/>;
  return <Dialog wide title={group?.name ?? '后台任务中心'} closeLabel="关闭" onClose={close}>
    <div className="terminal-background">
      {pane && !group && <form onSubmit={e=>{e.preventDefault();void start();}}>
        <div className="background-source"><Icon name="terminal" size={14}/><strong>{host||'本机 Mac'}</strong><code>{cwd||'正在获取工作目录…'}</code></div>
        <textarea className="textarea" aria-label="后台命令" placeholder="输入要在后台运行的命令…" value={command} onChange={e=>setCommand(e.target.value)}/>
        <button className="btn btn-primary btn-sm" disabled={!cwd||!command.trim()||busy}>在后台运行</button>
      </form>}
      {error && <p className="docker-error" role="alert">{error}</p>}
      {tasks.length>0 ? <div className="background-list" aria-label="后台任务列表">{tasks.map(t=>
        <button type="button" key={t.id} aria-pressed={t.id===selected} onClick={()=>{follow.current=true;setSelected(t.id);}}>
          <span>{t.batch ? <><strong>{t.host}</strong><small>{group?t.cwd:t.batch.name} · 第 {t.batch.attempt} 次运行</small></> :
            <><code>{t.command}</code><small>{t.host} · {new Date(t.started).toLocaleTimeString()}</small></>}</span>
          <span className="background-state" data-status={t.status}>{t.transfer?.disconnected?'等待重连':states[t.status]}</span>
        </button>)}</div> : <p className="muted">{loading?'正在读取…':'当前窗口还没有后台任务。'}</p>}
      {task?.transfer && <section className="background-detail">
        <header><strong>{task.command}</strong>
          {task.status==='running' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void stop(task.id)}>停止传输</button>}
          {(task.status==='failed'||task.status==='stopped') && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void retry(task.id)}>{task.transfer.disconnected?'继续未完成项':'重试未完成项'}</button>}</header>
        <small>{task.host} · {task.cwd}</small>
        {task.transfer.destination && <small>本机 · {task.transfer.destination}</small>}
        <TransferProgress task={task}/>
        {task.transfer.disconnected && <small>重新连接此主机后可继续。中断的文件将从头传输。</small>}
        {(task.status==='failed'||task.status==='stopped') && <div className="ssh-upload-files">{data.pending?.map(item=><div key={item.id}>
          <span>{item.name}{item.targetName && <em>另存为 {item.targetName.split('/').at(-1)}</em>}</span>{item.conflict && <small>{item.conflict}</small>}
          {canKeepBoth(item) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setCopyFile(item)}>{item.targetName?'改名':'保留两份'}</button>}<button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void retry(task.id,item.id)}>重试</button></div>)}</div>}
      </section>}
      {task && !task.transfer && <section className="background-detail">
        <header><strong>任务输出</strong>{task.code!==undefined && <span>退出码 {task.code}</span>}
          {task.batch && task.status==='failed' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void retry(task.id)}>重试此主机</button>}
          {(task.status==='running'||task.status==='stopping') && <button className="btn btn-secondary btn-sm" disabled={busy||task.status==='stopping'}
            onClick={()=>void stop(task.id)}>停止任务</button>}</header>
        <small>{task.host} · {task.cwd}</small>
        {task.batch && <code className="background-task-command">{task.command}</code>}
        {data.log?.id===selected && data.log?.truncated && <small>仅显示最近 65,536 个字符</small>}
        <pre ref={log} onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<12;}}>{data.log?.id===task.id && data.log.output || '暂无输出'}</pre>
      </section>}
    </div>
  </Dialog>;
}
