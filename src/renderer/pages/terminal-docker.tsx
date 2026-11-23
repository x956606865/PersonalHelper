import { useEffect, useRef, useState } from 'react';
import type { DockerRequest,DockerTarget,DockerView,DockerSection } from '../../contracts/terminal-docker';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';
import './terminal-docker.css';

const sections:Record<DockerSection,string>={containers:'容器',images:'镜像',usage:'资源',compose:'Compose'};
const diskNames:Record<string,string>={'Images':'镜像','Containers':'容器','Local Volumes':'数据卷','Build Cache':'构建缓存'};
const message=(error:unknown)=>(error instanceof Error ? error.message : String(error))
  .replace(/^(?:Error: )?Error invoking remote method 'terminal:docker-[^']+': (?:Error: )?/, '');
const client=()=>api.terminal!;

type Action={label:string;subject:string;request:DockerRequest};
export function TerminalDocker({pane,host,cwd,context,close,openShell}:{openShell:(target:DockerTarget,id:string,name:string)=>void;pane:string;host:string;cwd?:string;context?:string;close:()=>void}) {
  const [target,setTarget]=useState<DockerTarget>();
  const [section,setSection]=useState<DockerSection>('containers');
  const [detail,setDetail]=useState<{id:string;name:string}>();
  const [view,setView]=useState<DockerView|null>(null);
  const [reload,setReload]=useState(0),[reconnect,setReconnect]=useState(0);
  const [loading,setLoading]=useState(true),[error,setError]=useState('');
  const [filter,setFilter]=useState(''),[pull,setPull]=useState('');
  const [confirm,setConfirm]=useState<Action>(),[busy,setBusy]=useState(false);
  const actionLock=useRef(false);
  const match=(value:string)=>value.toLowerCase().includes(filter.trim().toLowerCase());
  useEffect(()=>{
    let active=true;
    setError('');setLoading(true);
    void client().openDocker(pane,cwd,context).then(t=>{if(active)setTarget(t);}).catch(e=>{if(active){setError(message(e));setLoading(false);}});
    return ()=>{active=false;};
  },[pane,cwd,context,reconnect]);
  useEffect(()=>{
    if(!target) return;
    let active=true;
    setLoading(true);setError('');
    const request:DockerRequest=detail ? {kind:'logs',id:detail.id} : {kind:'read',section};
    void client().dockerRequest(pane,target.token,request).then(data=>{if(active)setView(data);})
      .catch(e=>{if(active){setView(null);setError(message(e));}}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[pane,target,section,detail,reload]);
  function navigate(s:DockerSection) {
    setSection(s);setDetail(undefined);setConfirm(undefined);setFilter('');setView(null);setError('');setReload(n=>n+1);
  }
  function ask(label:string,subject:string,request:DockerRequest) {setConfirm({label,subject,request});}
  async function apply() {
    if(!target || !confirm || actionLock.current) return;
    actionLock.current=true;setBusy(true);setError('');
    try {
      await client().dockerRequest(pane,target.token,confirm.request);
      setPull('');setConfirm(undefined);setReload(n=>n+1);
    } catch(e){setError(message(e));setConfirm(undefined);}
    finally{actionLock.current=false;setBusy(false);}
  }
  const showLogs=(id:string,name:string)=>{setDetail({id,name});setView(null);setError('');};
  const small=(label:string,run:()=>void,disabled=false)=><button type="button" className="btn btn-secondary btn-sm" disabled={disabled||busy} onClick={run}>{label}</button>;
  return <Dialog wide title="容器工作区" closeLabel="关闭" onClose={close}>
    <div className="docker-workspace">
      <header className="docker-environment"><Icon name="server" size={16}/><strong>{host}</strong>
        {target && <><code>{target.context}</code><span title={target.engine}>Docker {target.version}</span></>}
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="刷新 Docker 状态" title="刷新" disabled={busy||loading}
          onClick={()=>target ? setReload(n=>n+1) : setReconnect(n=>n+1)}><Icon name="refresh" size={14}/></button>
      </header>
      {detail ? <div className="docker-detail-head">{small('返回容器',()=>navigate('containers'))}<strong>{detail.name}</strong><span>最近 300 行日志</span></div>
        : <nav aria-label="Docker 视图">{(Object.keys(sections) as DockerSection[]).map(s=><button key={s} aria-pressed={s===section}
          disabled={busy} onClick={()=>navigate(s)}>{sections[s]}</button>)}</nav>}
      {!detail && (section==='containers'||section==='images') && target && <div className="docker-filter"><Icon name="search" size={14}/>
        <input aria-label="筛选列表" placeholder={section==='containers'?'查找容器或镜像…':'查找镜像…'} value={filter} onChange={e=>setFilter(e.target.value)}/></div>}
      {error && <p className="docker-error" role="alert">{error}</p>}
      {confirm && <div className="docker-confirm" role="group" aria-label="确认 Docker 操作">
        <strong>{confirm.label} {confirm.subject}？</strong><div>{small('取消',()=>setConfirm(undefined))}
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void apply()}>{busy?'执行中…':'确认'+confirm.label}</button></div></div>}
      <div className="docker-content" aria-busy={loading}>
        {loading && !view && <p className="muted">正在读取…</p>}
        {detail && view?.kind==='logs' && <pre className="docker-log">{view.output || '还没有日志'}</pre>}
        {!detail && section==='containers' && view?.kind==='containers' && <>
          {view.containers.filter(c=>match(c.name+' '+c.image)).map(c=><article className="docker-row" key={c.id} aria-label={c.name}>
            <div className="docker-row-title"><i data-running={c.state==='running'}/><strong>{c.name}</strong><span>{c.status}</span></div>
            <code>{c.image}{c.composeProject && ' · '+c.composeProject+'/'+c.composeService}</code>{c.ports && <small>{c.ports}</small>}
            <div className="docker-actions">{small('日志',()=>showLogs(c.id,c.name))}{small('打开 Shell 标签',()=>{if(target)openShell(target,c.id,c.name);},c.state!=='running')}
              {c.state==='running' ? <>{small('重启',()=>ask('重启',c.name,{kind:'container',action:'restart',id:c.id}))}
                {small('停止',()=>ask('停止',c.name,{kind:'container',action:'stop',id:c.id}))}</> : <>
                {small('启动',()=>ask('启动',c.name,{kind:'container',action:'start',id:c.id}))}
                {small('删除',()=>ask('删除',c.name,{kind:'container',action:'rm',id:c.id}))}</>}</div></article>)}
          {!view.containers.some(c=>match(c.name+' '+c.image)) && <p className="muted">没有匹配的容器</p>}</>}
        {!detail && section==='images' && view?.kind==='images' && <>
          <form className="docker-pull" onSubmit={e=>{e.preventDefault();ask('拉取',pull.trim(),{kind:'image',action:'pull',ref:pull.trim()});}}>
            <input className="input" value={pull} placeholder="仓库/镜像:标签" aria-label="要拉取的镜像" onChange={e=>setPull(e.target.value)}/>
            <button className="btn btn-secondary btn-sm" disabled={!pull.trim()||busy}>拉取镜像</button></form>
          {view.images.filter(i=>match(i.name+' '+i.id)).map(i=><article className="docker-line" key={i.name+'-'+i.id}>
            <div><strong>{i.name}</strong><small>{i.id} · {i.age}</small></div><span>{i.size}</span>
            {small('移除',()=>ask('移除',i.name,{kind:'image',action:'rm',ref:i.name}))}</article>)}
          {!view.images.some(i=>match(i.name+' '+i.id)) && <p className="muted">没有匹配的镜像</p>}</>}
        {!detail && section==='usage' && view?.kind==='usage' && <>
          <h3>磁盘使用</h3><table><thead><tr><th>资源</th><th>已占用</th><th>可回收</th></tr></thead><tbody>
          {view.disk.map(d=><tr key={d.type}><td>{diskNames[d.type]||d.type}</td><td>{d.size}</td><td>{d.reclaimable}</td></tr>)}</tbody></table>
          <h3>运行中的容器</h3><table><thead><tr><th>容器</th><th>CPU</th><th>内存 / 限额</th><th>网络收 / 发</th></tr></thead><tbody>
          {view.stats.map(s=><tr key={s.name}><td>{s.name}</td><td>{s.cpu}</td><td>{s.memory}</td><td>{s.network}</td></tr>)}</tbody></table>
          {!view.stats.length && <p className="muted">没有运行中的容器</p>}</>}
        {!detail && section==='compose' && target && <>
          <div className="docker-path"><Icon name="folder" size={14}/><code>{target.directory||'工作目录未知'}</code></div>
          {view?.kind==='composeMissing' && <p className="muted" role="status">未找到 Compose 配置。请在终端进入含有 <code>compose.yaml</code> 或 <code>docker-compose.yml</code> 的项目目录，再打开容器工作区。</p>}
          {view?.kind==='compose' && <><div className="docker-detail-head"><strong>{view.project || '当前项目'}</strong>
            {small('启动全部',()=>ask('启动',target.directory!,{kind:'compose',action:'up'}))}
            {small('停止全部',()=>ask('停止',target.directory!,{kind:'compose',action:'stop'}))}</div>
            {view.services.map(s=><article className="docker-line" key={s.name} aria-label={s.name}><div><strong>{s.name}</strong><small>{s.status}</small></div>
              {small('启动',()=>ask('启动',s.name,{kind:'compose',action:'up',service:s.name}))}
              {small('重启',()=>ask('重启',s.name,{kind:'compose',action:'restart',service:s.name}))}
              {small('停止',()=>ask('停止',s.name,{kind:'compose',action:'stop',service:s.name}))}</article>)}</>}</>}
      </div>
    </div>
  </Dialog>;
}
