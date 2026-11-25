import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {remoteLogLimit} from '../../contracts/terminal';
import {api} from '../lib/bridge';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';

export function TerminalFileLog({pane,cwd,name,host,back,close}:{
  pane:string;cwd:string;name:string;host:string;back:()=>void;close:()=>void;
}) {
  const [follow,setFollow]=useState(false),[paused,setPaused]=useState(false);
  const [buffer,setBuffer]=useState({text:'',truncated:false});
  const latest=useRef(buffer),frozen=useRef(false);
  const [status,setStatus]=useState<'reading'|'ready'|'ended'>('reading'),[error,setError]=useState('');
  const output=useRef<HTMLPreElement>(null);
  useEffect(()=>{
    const token=crypto.randomUUID(),client=api.terminal!;
    let active=true;
    latest.current={text:'',truncated:false};setBuffer(latest.current);
    setStatus(follow?'ready':'reading');setError('');
    const off=client.onRemoteLog(token,chunk=>{
      const text=latest.current.text+chunk.text;
      latest.current={text:text.slice(-remoteLogLimit),truncated:chunk.truncated || latest.current.truncated || text.length>remoteLogLimit};
      if(!frozen.current)setBuffer(latest.current);
    });
    client.readRemoteLog(pane,cwd,name,token,follow).then(()=>{
      if(active)setStatus(follow?'ended':'ready');
    },reason=>{if(active){setError(String(reason instanceof Error?reason.message:reason).replace(/^Error invoking remote method .*?: Error: /,''));setStatus('ended');}});
    return ()=>{active=false;off();void client.stopRemoteLog(pane,token).catch(()=>{});};
  },[pane,cwd,name,follow]);
  useLayoutEffect(()=>{
    if(output.current && !paused)output.current.scrollTop=output.current.scrollHeight;
  },[buffer,paused]);
  function toggle(){
    if(!follow){setFollow(true);return;}
    frozen.current=!frozen.current;setPaused(frozen.current);
    if(!frozen.current)setBuffer(latest.current);
  }
  return <Dialog wide title="查看日志" closeLabel="关闭" onClose={close} footer={<>
    <button className="btn btn-ghost ssh-browse-back" onClick={back}>返回目录</button>
    <button className="btn btn-secondary" onClick={toggle} disabled={status!=='ready'}>
      {follow?(paused?'继续跟随':'暂停'):'跟随'}</button>
  </>}>
    <section className="ssh-file-log">
      <header><Icon name="server" size={16}/><strong>{host}</strong></header>
      <code className="ssh-log-path">{cwd.endsWith('/')?cwd:cwd+'/'}{name}</code>
      {error && <p role="alert">{error}</p>}
      <pre ref={output} tabIndex={0} aria-label="日志原文">{buffer.text}</pre>
      <small role="status">{status==='reading'?'正在读取…':status==='ended'?'读取已结束':follow?(paused?'已暂停':'跟随中'):buffer.text?'最近 200 行':'日志为空'}
        {buffer.truncated && ' · 仅显示最近内容'}</small>
    </section>
  </Dialog>;
}
