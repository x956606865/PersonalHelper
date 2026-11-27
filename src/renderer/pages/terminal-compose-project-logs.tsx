import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {LogSelection} from './terminal-log-chat';
import {filterComposeLogs,type ComposeGraph,type DockerRequest,type DockerView} from '../../contracts/terminal-docker';
import {Icon} from '../components/icon';

type Frame=Extract<DockerView,{kind:'composeLogs'}>;

export function ComposeProjectLogs({graph,request,back,ask,resume}:{
  graph:ComposeGraph;request:(r:DockerRequest)=>Promise<DockerView|null>;back:()=>void;ask:(selection:LogSelection)=>void;resume?:()=>void;
}){
  const [selected,setSelected]=useState<string[]>([]);
  const [query,setQuery]=useState(''),[frame,setFrame]=useState<Frame>(),[error,setError]=useState('');
  const [paused,setPaused]=useState(false);
  const scroll=useRef<HTMLDivElement>(null),follow=useRef(true);
  useEffect(()=>{
    if(paused)return;
    let active=true,timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const result=await request({kind:'composeLogs',project:graph.project,services:selected});
        if(active && result?.kind==='composeLogs'){setFrame(result);setError('');}
      }catch(e){
        if(active)setError(String(e).replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/,''));
      }finally{if(active)timer=setTimeout(poll,2000);}
    }
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[graph.project,request,selected,paused]);
  useLayoutEffect(()=>{
    if(follow.current && scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
  },[frame,query]);
  function select(name?:string){
    const next=name ? (selected.includes(name)?selected.filter(item=>item!==name):[...selected,name]) : [];
    setSelected(next.length===graph.services.length?[]:next);
    setFrame(undefined);setError('');setPaused(false);follow.current=true;
  }
  const keyword=query.trim().toLowerCase();
  const lines=frame ? filterComposeLogs(frame.lines,query) : [];
  async function askAboutResults(){
    if(!frame || !lines.length)return;
    try{
      const selection=await request({kind:'selectComposeLogs',project:graph.project,revision:frame.revision,query});
      if(selection?.kind==='composeLogSelection'){
        ask({...selection,id:'compose:'+graph.project,line:1,text:[selected.join('、') || '全部服务',query.trim(),selection.count+' 条日志'].filter(Boolean).join(' · '),project:graph.project});
      }
    }catch(e){setError(e instanceof Error?e.message:String(e));}
  }
  return <section className="compose-project-logs" aria-label={graph.project+' 项目日志'}>
    <header className="docker-detail-head docker-log-head">
      <button type="button" className="btn btn-secondary btn-sm btn-icon" aria-label="返回服务画布" onClick={back}><Icon name="arrowLeft" size={14}/></button>
      <strong>{graph.project}</strong><span>项目日志</span>
      {resume && <button type="button" className="btn btn-ghost btn-sm" onClick={resume}>查看上次问答</button>}
      <button type="button" className="btn btn-secondary btn-sm docker-ask-log" disabled={!lines.length} onClick={()=>void askAboutResults()}>问 Agent</button>
      <button type="button" className="btn btn-secondary btn-sm" disabled={!frame} onClick={()=>setPaused(!paused)}>{paused?'继续更新':'暂停更新'}</button>
    </header>
    <label className="docker-filter"><Icon name="search" size={14}/><input aria-label="搜索项目日志" placeholder="搜索请求 ID 或日志内容…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div role="group" aria-label="筛选服务" className="compose-log-services">
      <button type="button" aria-pressed={!selected.length} onClick={()=>select()}>全部服务</button>
      {graph.services.map(name=><button type="button" key={name} aria-pressed={selected.includes(name)} onClick={()=>select(name)}>{name}</button>)}
    </div>
    {error && <p className="docker-error" role="alert">{error}</p>}
    {frame?.errors.map(message=><p key={message} className="docker-error" role="alert">{message}</p>)}
    <div ref={scroll} className="compose-log-scroll" tabIndex={0} onScroll={e=>{
      const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<6;
    }}>
      <table aria-label="项目日志记录"><thead><tr><th>时间（UTC）</th><th>服务 / 副本</th><th>内容</th></tr></thead>
        <tbody>{lines.map((line,i)=><tr key={i}>
          <td><time dateTime={line.at} title={line.at}>{line.at.slice(11,23)}</time></td>
          <td><code>{line.service} {line.replica}</code></td><td>{line.text}</td>
        </tr>)}</tbody>
      </table>
      {!lines.length && <p role="status">{!frame?(error?'日志暂不可用':'正在读取…'):keyword?'没有匹配的日志':'暂无日志'}</p>}
    </div>
    <small>每个副本最近 300 行</small>
  </section>;
}
