import { Activity,useCallback,useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DockerRequest,DockerTarget,DockerView,DockerSection,ComposeProject } from '../../contracts/terminal-docker';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';
import type {ChatConversation} from '../chat/conversation';
import {ComposeProjectLogs} from './terminal-compose-project-logs';
import {ComposeCanvas} from './terminal-compose-graph';
import {TerminalLogChat,type LogSelection} from './terminal-log-chat';
import './terminal-docker.css';

const sections:Record<DockerSection,string>={containers:'容器',images:'镜像',usage:'资源',compose:'Compose'};
const diskNames:Record<string,string>={'Images':'镜像','Containers':'容器','Local Volumes':'数据卷','Build Cache':'构建缓存'};
const message=(error:unknown)=>(error instanceof Error ? error.message : String(error))
  .replace(/^(?:Error: )?Error invoking remote method 'terminal:docker-[^']+': (?:Error: )?/, '');
const client=()=>api.terminal!;

function DockerLogs({pane,token,id,name,back,backLabel,ask,resume}:{backLabel:string;resume?:()=>void;ask:(s:LogSelection)=>void;pane:string;token:string;id:string;name:string;back:()=>void}) {
  const [frame,setFrame]=useState<Extract<DockerView,{kind:'logs'}>>();
  const output=frame?.output;
  const [selected,setSelected]=useState<number>();
  const [following,setFollowing]=useState(true),[filter,setFilter]=useState(''),[error,setError]=useState('');
  const scroll=useRef<HTMLPreElement>(null),atEnd=useRef(true);
  useEffect(()=>{
    if(!following) return;
    let active=true, timer:ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result=await client().dockerRequest(pane,token,{kind:'logs',id});
        if(!active || result?.kind!=='logs') return;
        setFrame(result);
        timer=setTimeout(read,2000);
      } catch(e) {
        if(active){setError(message(e));setFollowing(false);}
      }
    }
    void read();
    return ()=>{active=false;clearTimeout(timer);};
  },[pane,token,id,following]);
  const keyword=filter.trim().toLowerCase();
  const rows=output ? output.replace(/\n$/,'').split('\n').map((text,i)=>({text,line:i+1})).filter(row=>row.text.toLowerCase().includes(keyword)) : [];
  function select(line:number) {setSelected(line);setFollowing(false);}
  async function question() {
    if(!frame || !selected) return;
    try {
      const result=await client().dockerRequest(pane,token,{kind:'selectLog',id,revision:frame.revision,line:selected});
      if(result?.kind==='logSelection') ask({...result,id,line:selected,text:rows.find(row=>row.line===selected)!.text,revision:frame.revision});
    } catch(e){setError(message(e));}
  }
  useLayoutEffect(()=>{
    if(atEnd.current && scroll.current) scroll.current.scrollTop=scroll.current.scrollHeight;
  },[output,keyword]);
  return <>
    <div className="docker-detail-head docker-log-head">
      <button type="button" className="btn btn-secondary btn-icon btn-sm" onClick={back} aria-label={backLabel} title={backLabel}><Icon name="arrowLeft" size={14}/></button>
      <strong>{name}</strong><span>最近 300 行</span>
      {resume && <button type="button" className="btn btn-ghost btn-sm" onClick={resume}>查看上次问答</button>}
      <button type="button" title="选择日志行后提问" className="btn btn-secondary btn-sm docker-ask-log" disabled={!selected} onClick={()=>void question()}>问 Agent</button>
      <button type="button" className="btn btn-secondary btn-sm" disabled={following && output===undefined}
        onClick={()=>{if(!following) {atEnd.current=true;setSelected(undefined);}setError('');setFollowing(!following);}}>{following?'暂停更新':error?'重试':'继续更新'}</button>
    </div>
    <label className="docker-filter"><Icon name="search" size={14}/>
      <input aria-label="筛选日志" placeholder="按关键词筛选日志…" value={filter} onChange={e=>{atEnd.current=true;setFilter(e.target.value);setSelected(undefined);}}/></label>
    {error && <p className="docker-error" role="alert">{error}</p>}
    <pre ref={scroll} className="docker-log" tabIndex={0} aria-label="容器日志" onScroll={e=>{
      const el=e.currentTarget;atEnd.current=el.scrollHeight-el.clientHeight-el.scrollTop<4;
    }} onKeyDown={event=>{
      if(!rows.length || !['ArrowDown','ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const index=rows.findIndex(row=>row.line===selected);
      const row=rows[Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowDown'?1:-1)))]!;
      select(row.line);
      scroll.current?.querySelector('[data-line="'+row.line+'"]')?.scrollIntoView({block:'nearest'});
    }}>{rows.length ? rows.map(({text,line},i)=><span key={line}><span data-line={line} data-selected={line===selected}
      onClick={()=>{if(!window.getSelection()?.toString()) select(line);}}>{text || ' '}</span>{i<rows.length-1?'\n':''}</span>)
      : output===undefined ? (error?'':'正在读取…') : keyword && output ? '没有匹配的日志' : '还没有日志'}</pre>
  </>;
}

function HostComposeProjects({request,reload,open,busy}:{
  request:(r:DockerRequest)=>Promise<DockerView|null>;reload:number;open:(project:ComposeProject)=>void;busy:boolean;
}){
  const [projects,setProjects]=useState<ComposeProject[]>(),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    setError('');
    void request({kind:'composeProjects'}).then(result=>{
      if(active && result?.kind==='composeProjects')setProjects(result.projects);
    }).catch(e=>{if(active){setProjects(undefined);setError(message(e));}});
    return ()=>{active=false;};
  },[request,reload]);
  return <section className="docker-projects" aria-label="主机上的 Compose 项目">
    <h3>主机上的项目</h3>
    {error ? <p className="docker-error" role="alert">{error}</p> : !projects ? <p className="muted">正在读取项目…</p> :
      !projects.length ? <p className="muted">没有已部署的 Compose 项目</p> :
      projects.map(project=><button key={project.name} type="button" className="docker-project"
        aria-label={'打开项目 '+project.name} disabled={busy || !project.canOpen} onClick={()=>open(project)}>
        <span><strong>{project.name}</strong><code>{project.directory || '部署目录未知'}</code></span>
        <span>{project.status}</span>{project.canOpen ? <Icon name="chevronRight" size={14}/> : <small>缺少部署信息</small>}
      </button>)}
  </section>;
}

type Action={label:string;subject:string;request:DockerRequest};
export function TerminalDocker({pane,host,cwd,context,visible,close,openShell}:{visible:boolean;openShell:(target:DockerTarget,id:string,name:string)=>void;pane:string;host:string;cwd?:string;context?:string;close:()=>void}) {
  const [logChat,setLogChat]=useState<{selection:LogSelection;conversation:ChatConversation}>();
  function askLog(selection:LogSelection){setLogChat({selection,conversation:{turns:[]}});setChatOpen(true);}
  const [chatOpen,setChatOpen]=useState(false);
  const [target,setTarget]=useState<DockerTarget>();
  const [section,setSection]=useState<DockerSection>('containers');
  const graphRequest=useCallback((r:DockerRequest)=>client().dockerRequest(pane,target!.token,r),[pane,target]);
  const [graph,setGraph]=useState<Extract<DockerView,{kind:'composeGraph'}>>();
  const [projectLogs,setProjectLogs]=useState(false);
  const [selectedProject,setSelectedProject]=useState<ComposeProject>();
  async function openGraph(project?:ComposeProject){
    if(!target || actionLock.current)return;
    actionLock.current=true;setBusy(true);setError('');
    try{const result=await client().dockerRequest(pane,target.token,{kind:'composeGraph',project:project?.name});if(result?.kind==='composeGraph'){setSelectedProject(project);setGraph(result);}}
    catch(e){setError(message(e));}finally{actionLock.current=false;setBusy(false);}
  }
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
    if(!target || detail || graph) return;
    let active=true;
    setLoading(true);setError('');
    const request:DockerRequest={kind:'read',section};
    void client().dockerRequest(pane,target.token,request).then(data=>{if(active)setView(data);})
      .catch(e=>{if(active){setView(null);setError(message(e));}}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[pane,target,section,detail,graph,reload]);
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
  return <><Activity mode={visible && !chatOpen?'visible':'hidden'}><Dialog wide title="容器工作区" closeLabel="关闭" onClose={close}>
    <div className="docker-workspace">
      <header className="docker-environment"><Icon name="server" size={16}/><strong>{host}</strong>
        {target && <><code>{target.context}</code><span title={target.engine}>Docker {target.version}</span></>}
        {!detail && !graph && <button className="btn btn-ghost btn-icon btn-sm" aria-label="刷新 Docker 状态" title="刷新" disabled={busy||loading}
          onClick={()=>target ? setReload(n=>n+1) : setReconnect(n=>n+1)}><Icon name="refresh" size={14}/></button>}
      </header>
      {graph && target && <Activity mode={detail || projectLogs?'hidden':'visible'}><ComposeCanvas showProjectLogs={()=>setProjectLogs(true)} openShell={(id,name)=>openShell(target,id,name)} showLogs={showLogs} host={host} initial={graph} backLabel={selectedProject?'返回项目列表':'返回服务列表'} scope={JSON.stringify([host,target.context,selectedProject?.directory ?? target.directory])} request={graphRequest} back={()=>{setGraph(undefined);setReload(n=>n+1);}}/></Activity>}
      {graph && target && projectLogs && <ComposeProjectLogs key={graph.project} graph={graph} request={graphRequest} ask={askLog}
        resume={logChat?.selection.project===graph.project ? ()=>setChatOpen(true) : undefined} back={()=>setProjectLogs(false)}/>}
      {detail && target && !chatOpen && <DockerLogs backLabel={graph?'返回服务画布':'返回容器'} key={detail.id} pane={pane} token={target.token} id={detail.id} name={detail.name} ask={askLog}
        resume={logChat?.selection.id===detail.id ? ()=>setChatOpen(true) : undefined} back={()=>setDetail(undefined)}/>}
      {!graph && !detail && <nav aria-label="Docker 视图">{(Object.keys(sections) as DockerSection[]).map(s=><button key={s} aria-pressed={s===section}
          disabled={busy} onClick={()=>navigate(s)}>{sections[s]}</button>)}</nav>}
      {!detail && (section==='containers'||section==='images') && target && <div className="docker-filter"><Icon name="search" size={14}/>
        <input aria-label="筛选列表" placeholder={section==='containers'?'查找容器或镜像…':'查找镜像…'} value={filter} onChange={e=>setFilter(e.target.value)}/></div>}
      {error && <p className="docker-error" role="alert">{error}</p>}
      {confirm && <div className="docker-confirm" role="group" aria-label="确认 Docker 操作">
        <strong>{confirm.label} {confirm.subject}？</strong><div>{small('取消',()=>setConfirm(undefined))}
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void apply()}>{busy?'执行中…':'确认'+confirm.label}</button></div></div>}
      {!detail && !graph && <div className="docker-content" aria-busy={loading}>
        {loading && !view && <p className="muted">正在读取…</p>}
        {section==='containers' && view?.kind==='containers' && <>
          {view.containers.filter(c=>match(c.name+' '+c.image)).map(c=><article className="docker-row" key={c.id} aria-label={c.name}>
            <div className="docker-row-title"><i data-running={c.state==='running'}/><strong>{c.name}</strong><span>{c.status}</span></div>
            <code>{c.image}{c.composeProject && ' · '+c.composeProject+'/'+c.composeService}</code>{c.ports && <small>{c.ports}</small>}
            <div className="docker-actions">{small('日志',()=>showLogs(c.id,c.name))}{small('打开 Shell 标签',()=>{if(target){openShell(target,c.id,c.name);close();}},c.state!=='running')}
              {c.state==='running' ? <>{small('重启',()=>ask('重启',c.name,{kind:'container',action:'restart',id:c.id}))}
                {small('停止',()=>ask('停止',c.name,{kind:'container',action:'stop',id:c.id}))}</> : <>
                {small('启动',()=>ask('启动',c.name,{kind:'container',action:'start',id:c.id}))}
                {small('删除',()=>ask('删除',c.name,{kind:'container',action:'rm',id:c.id}))}</>}</div></article>)}
          {!view.containers.some(c=>match(c.name+' '+c.image)) && <p className="muted">没有匹配的容器</p>}</>}
        {section==='images' && view?.kind==='images' && <>
          <form className="docker-pull" onSubmit={e=>{e.preventDefault();ask('拉取',pull.trim(),{kind:'image',action:'pull',ref:pull.trim()});}}>
            <input className="input" value={pull} placeholder="仓库/镜像:标签" aria-label="要拉取的镜像" onChange={e=>setPull(e.target.value)}/>
            <button className="btn btn-secondary btn-sm" disabled={!pull.trim()||busy}>拉取镜像</button></form>
          {view.images.filter(i=>match(i.name+' '+i.id)).map(i=><article className="docker-line" key={i.name+'-'+i.id}>
            <div><strong>{i.name}</strong><small>{i.id} · {i.age}</small></div><span>{i.size}</span>
            {small('移除',()=>ask('移除',i.name,{kind:'image',action:'rm',ref:i.name}))}</article>)}
          {!view.images.some(i=>match(i.name+' '+i.id)) && <p className="muted">没有匹配的镜像</p>}</>}
        {section==='usage' && view?.kind==='usage' && <>
          <h3>磁盘使用</h3><table><thead><tr><th>资源</th><th>已占用</th><th>可回收</th></tr></thead><tbody>
          {view.disk.map(d=><tr key={d.type}><td>{diskNames[d.type]||d.type}</td><td>{d.size}</td><td>{d.reclaimable}</td></tr>)}</tbody></table>
          <h3>运行中的容器</h3><table><thead><tr><th>容器</th><th>CPU</th><th>内存 / 限额</th><th>网络收 / 发</th></tr></thead><tbody>
          {view.stats.map(s=><tr key={s.name}><td>{s.name}</td><td>{s.cpu}</td><td>{s.memory}</td><td>{s.network}</td></tr>)}</tbody></table>
          {!view.stats.length && <p className="muted">没有运行中的容器</p>}</>}
        {section==='compose' && target && <>
          <HostComposeProjects key={target.token} request={graphRequest} reload={reload} open={openGraph} busy={busy}/>
          <div className="docker-path"><Icon name="folder" size={14}/><code>{target.directory||'工作目录未知'}</code></div>
          {view?.kind==='composeMissing' && <p className="muted" role="status">当前目录未找到 Compose 配置。</p>}
          {view?.kind==='compose' && <><div className="docker-detail-head"><strong>{view.project || '当前项目'}</strong>
            {small('可视化编排',()=>void openGraph())}
            {small('启动全部',()=>ask('启动',target.directory!,{kind:'compose',action:'up'}))}
            {small('停止全部',()=>ask('停止',target.directory!,{kind:'compose',action:'stop'}))}</div>
            {view.services.map(s=><article className="docker-line" key={s.name} aria-label={s.name}><div><strong>{s.name}</strong><small>{s.status}</small></div>
              {small('启动',()=>ask('启动',s.name,{kind:'compose',action:'up',service:s.name}))}
              {small('重启',()=>ask('重启',s.name,{kind:'compose',action:'restart',service:s.name}))}
              {small('停止',()=>ask('停止',s.name,{kind:'compose',action:'stop',service:s.name}))}</article>)}</>}</>}
      </div>}
    </div>
  </Dialog></Activity>
    {visible && chatOpen && logChat && target && <TerminalLogChat pane={pane} source={{kind:'docker',token:target.token}} {...logChat} close={()=>setChatOpen(false)}/>}
  </>;
}
