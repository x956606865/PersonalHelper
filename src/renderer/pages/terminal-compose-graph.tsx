import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import type {PointerEvent} from 'react';
import type {ComposeContainerImpact,ComposeGraph,ComposeLink,ComposeInstance,DockerRequest,DockerView} from '../../contracts/terminal-docker';
import {composeTagPattern,type ComposeImageChange} from '../../contracts/terminal-docker';
import {Icon} from '../components/icon';
import {ComposeServiceDetail,conditions,nodeStatus,waitingLinks} from './terminal-compose-health';
import {ComposeMounts} from './terminal-compose-mounts';
import {ComposeEnvironment} from './terminal-compose-environment';
import {ComposePorts,validPort,type PortDraft} from './terminal-compose-ports';
import {FileDiff} from '../components/file-diff';

type Point={x:number;y:number};
type Positions=Record<string,Point>;
type Preview=Extract<DockerView,{kind:'composePreview'}>;
const width=638,nodeWidth=148,nodeHeight=58;
const issue=(err:unknown)=>String(err).replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/,'');
function initialPositions(names:string[],key:string):Positions {
  let saved:Positions={};
  try{saved=JSON.parse(localStorage.getItem(key) || '{}') ?? {};}catch{/* Use the grid. */}
  return Object.fromEntries(names.map((name,i)=>{
    const p=saved[name],height=canvasHeight(names.length);
    return [name,p && Number.isFinite(p.x) && Number.isFinite(p.y) ?
      {x:Math.max(12,Math.min(width-nodeWidth-12,p.x)),y:Math.max(12,Math.min(height-nodeHeight-12,p.y))} :
      {x:30+210*(i%3),y:45+128*Math.floor(i/3)+(i%3===1?54:0)}];
  }));
}
const canvasHeight=(count:number)=>Math.max(225,Math.ceil(count/3)*128+100);
function line(from:Point,to:Point){
  const bend=Math.max(38,Math.abs(to.x-from.x)*0.44);
  return 'M '+from.x+' '+from.y+' C '+(from.x+bend)+' '+from.y+', '+(to.x-bend)+' '+to.y+', '+to.x+' '+to.y;
}

export function ComposeCanvas({initial,scope,host,request,back,backLabel,showLogs,showProjectLogs,openShell}:{showProjectLogs:()=>void;openShell:(id:string,name:string)=>void;showLogs:(id:string,name:string)=>void;initial:ComposeGraph;scope:string;host:string;request:(r:DockerRequest)=>Promise<DockerView|null>;back:()=>void;backLabel:string}){
  const [graph,setGraph]=useState(initial);
  const readOnly=graph.files.length>1;
  const key='reipanel.compose.layout.'+JSON.stringify([scope,graph.project,...graph.files]);
  const [positions,setPositions]=useState(()=>{
    const order=new Set<string>();
    function place(name:string){
      if(order.has(name))return;
      order.add(name);
      initial.links.filter(link=>link.from===name).forEach(link=>place(link.to));
    }
    initial.services.filter(name=>initial.links.some(link=>link.from===name) && !initial.links.some(link=>link.to===name)).forEach(place);
    initial.services.forEach(place);
    return initialPositions([...order],key);
  });
  const [links,setLinks]=useState<ComposeLink[]>([]);
  const [ports,setPorts]=useState<PortDraft[]>([]);
  const [images,setImages]=useState<ComposeImageChange[]>([]);
  const [replicaDrafts,setReplicaDrafts]=useState<Record<string,string>>({});
  const replicaEntries=Object.entries(replicaDrafts);
  const validReplicas=replicaEntries.every(([,value])=>/^\d+$/.test(value) && Number.isSafeInteger(Number(value)));
  function editReplicas(service:string,value:string){
    setReplicaDrafts(previous=>{
      const next={...previous};
      if(value===String(graph.replicas[service]!.count))delete next[service];
      else next[service]=value;
      return next;
    });
    setNotice('');setError('');
  }
  const validTags=images.every(change=>composeTagPattern.test(change.tag));
  const dirty=links.length>0 || ports.length>0 || images.length>0 || replicaEntries.length>0;
  function editTag(service:string,tag:string){
    setImages(previous=>{
      const rest=previous.filter(change=>change.service!==service);
      return tag===graph.images[service]?.tag?rest:[...rest,{service,tag}];
    });
    setNotice('');setError('');
  }
  function editPort(draft:PortDraft){
    setPorts(previous=>{
      const rest=previous.filter(p=>p.service!==draft.service || p.index!==draft.index);
      return draft.value===graph.ports[draft.service]?.[draft.index]?.published ? rest : [...rest,draft];
    });
    setError('');setNotice('');
  }
  const [preview,setPreview]=useState<Preview>();
  const [applyConfirm,setApplyConfirm]=useState<{service?:string;containers:ComposeContainerImpact[];warnings:string[]}>();
  const [notice,setNotice]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [instances,setInstances]=useState<ComposeInstance[]>();
  const [selected,setSelected]=useState<string>();
  const [refresh,setRefresh]=useState(0),[reading,setReading]=useState(true),[readError,setReadError]=useState('');
  const readinessTargets=useRef(new Set<string>());
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout> | undefined;
    setReading(true);setReadError('');
    async function readRuntime(){
      try{
        const result=await request({kind:'composeRuntime'});
        if(!active || result?.kind!=='composeRuntime')return;
        setInstances(result.instances);setReadError('');
        const pending=result.instances.filter(c=>readinessTargets.current.has(c.name) &&
          (c.state==='created' || c.state==='restarting' || (c.state==='running' && c.health==='starting')));
        readinessTargets.current=new Set(pending.map(c=>c.name));
      }catch(e){
        if(active){setReadError(issue(e));setInstances(undefined);}
      }finally{
        if(active){
          setReading(false);
          if(readinessTargets.current.size)timer=setTimeout(readRuntime,2000);
        }
      }
    }
    void readRuntime();
    return ()=>{active=false;clearTimeout(timer);};
  },[request,refresh,graph.revision]);
  const waiting=waitingLinks(graph.links,instances ?? []);
  const dragged=useRef(false);
  const [wire,setWire]=useState<{from:string;end:Point}>();
  const board=useRef<HTMLDivElement>(null),viewport=useRef<HTMLDivElement>(null);
  const [scale,setScale]=useState(1);
  useLayoutEffect(()=>{
    const el=viewport.current;
    if(!el)return;
    const measure=()=>setScale(Math.max(0.72,Math.min(1,el.clientWidth/width)));
    measure();
    const observer=new ResizeObserver(measure);observer.observe(el);
    return ()=>observer.disconnect();
  },[preview,applyConfirm]);
  const moving=useRef<{name:string;offset:Point}|undefined>(undefined);
  const lock=useRef(false);
  const marker=useId().replaceAll(':','');
  const all=[...graph.links,...links];
  const height=canvasHeight(graph.services.length);

  function localPoint(e:PointerEvent):Point{
    const rect=board.current!.getBoundingClientRect();
    return {x:(e.clientX-rect.left)/scale,y:(e.clientY-rect.top)/scale};
  }
  function add(from:string,to:string){
    setWire(undefined);
    if(from===to || all.some(l=>l.from===from && l.to===to))return;
    const visited=new Set<string>();
    function reaches(n:string):boolean{
      if(n===from)return true;
      if(visited.has(n))return false;
      visited.add(n);return all.some(l=>l.from===n && reaches(l.to));
    }
    if(reaches(to)){setError('这条连线会形成循环依赖。');return;}
    setLinks(prev=>[...prev,{from,to}]);setError('');setNotice('');
  }
  function drag(e:PointerEvent){
    const end=localPoint(e),move=moving.current;
    if(move){
      if(!dragged.current && Math.hypot(end.x-move.offset.x-positions[move.name]!.x,end.y-move.offset.y-positions[move.name]!.y)<3)return;
      dragged.current=true;setPositions(prev=>({...prev,[move.name]:{
      x:Math.max(12,Math.min(width-nodeWidth-12,end.x-move.offset.x)),
      y:Math.max(12,Math.min(height-nodeHeight-12,end.y-move.offset.y))}}));}
    else if(wire)setWire({...wire,end});
  }
  function release(e:PointerEvent){
    if(moving.current && dragged.current)localStorage.setItem(key,JSON.stringify(positions));
    moving.current=undefined;
    if(wire){
      const name=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-service-node]')?.dataset.serviceNode;
      if(name && name!==wire.from)add(wire.from,name);else setWire(undefined);
    }
  }
  async function change(action:'preview'|'save'|'applyPreview'|'apply',service?:string){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(action==='preview'){
        const result=await request({kind:'composePreview',links,images,replicas:replicaEntries.map(([service,value])=>({service,count:Number(value)})),revision:graph.revision,ports:ports.map(p=>({service:p.service,index:p.index,published:Number(p.value)}))});
        if(result?.kind==='composePreview')setPreview(result);
      }else if(action==='save' && preview){
        const result=await request({kind:'composeSave',ticket:preview.ticket});
        if(result?.kind==='composeGraph'){setGraph(result);setLinks([]);setPorts([]);setImages([]);setReplicaDrafts({});setPreview(undefined);setNotice('配置已保存');}
      }else if(action==='applyPreview'){
        const result=await request({kind:'composeApplyPreview',revision:graph.revision,service});
        if(result?.kind==='composeApplyPreview')setApplyConfirm({service,containers:result.containers,warnings:result.warnings});
      }else if(action==='apply' && applyConfirm){
        try{
          await request({kind:'composeApply',revision:graph.revision,service:applyConfirm.service});
          setNotice(applyConfirm.service?'已应用到 '+applyConfirm.service:'配置已应用');
        }finally{
          for(const container of applyConfirm.containers)readinessTargets.current.add(container.name);
          setInstances(undefined);setApplyConfirm(undefined);setRefresh(n=>n+1);
        }
      }
    }catch(e){setError(issue(e));}finally{lock.current=false;setBusy(false);}
  }
  let hint='拖动节点调整布局，从右侧圆点拖到目标服务以添加依赖。';
  if(links.length)hint=links.map(l=>l.from+' → '+l.to).join('、')+' · 待保存';
  if(ports.length){
    const services=[...new Set(ports.map(p=>p.service))].join('、');
    hint=ports.every(validPort)?services+' 端口映射 · 待保存':'宿主机端口须为 1 至 65535 的整数。';
  }
  if(images.length)hint=validTags?images.map(change=>change.service+' 镜像标签').join('、')+' · 待保存':'请输入有效的镜像标签，例如 v2 或 1.2.0。';
  if(replicaEntries.length)hint=validReplicas?replicaEntries.map(([service])=>service+' 副本数').join('、')+' · 待保存':'副本数须为非负整数。';
  const selectedInstances=instances?.filter(c=>c.service===selected).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  const runningCount=selectedInstances?.filter(c=>c.state==='running').length;
  const replicas=selected?graph.replicas[selected]:undefined;
  const selectedImage=selected?graph.images[selected]:undefined;
  const tag=images.find(change=>change.service===selected)?.tag ?? selectedImage?.tag;
  const source=(name:string)=>({x:positions[name]!.x+nodeWidth,y:positions[name]!.y+nodeHeight/2});
  const dest=(name:string)=>({x:positions[name]!.x,y:positions[name]!.y+nodeHeight/2});
  return <section className="compose-editor" aria-label="Compose 编排">
    <div className="compose-head"><button className="btn btn-ghost btn-icon btn-sm" aria-label={backLabel} disabled={busy} onClick={back}><Icon name="arrowLeft" size={14}/></button>
      <strong>{graph.project}</strong>{readOnly ? <span className="compose-readonly">只读</span> : <code>{graph.files[0]}</code>}
      {!preview && !applyConfirm && <div className="compose-actions">
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={showProjectLogs}>项目日志</button>
        <button className="btn btn-ghost btn-icon btn-sm" title="刷新运行状态" aria-label="刷新运行状态" disabled={busy || reading} onClick={()=>setRefresh(n=>n+1)}><Icon name="refresh" size={14}/></button>
        {!readOnly && <>{!!links.length && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>{setLinks(links.slice(0,-1));setError('');}}>撤销连线</button>}
        <button className="btn btn-secondary btn-sm" disabled={!dirty || !validReplicas || !validTags || !ports.every(validPort) || busy} onClick={()=>void change('preview')}>保存</button>
        <button className={selected?"btn btn-secondary btn-sm":"btn btn-primary btn-sm"} disabled={dirty || busy} onClick={()=>void change('applyPreview')}>{selected?'应用整个项目':'应用'}</button></>}
      </div>}</div>
    {readOnly && <ol className="compose-sources" aria-label="配置文件生效顺序">{graph.files.map((file,index)=>
      <li key={index}><code>{file}</code></li>)}</ol>}
    {(error || readError) && <p className="docker-error" role="alert">{error || readError}</p>}
    {preview ? <><strong>保存前核对差异</strong><FileDiff before={preview.before} after={preview.after} beforeLabel={graph.files[0]!} afterLabel={graph.files[0]!}/>
      <div className="compose-actions"><button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setPreview(undefined)}>取消</button>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void change('save')}>确认保存</button></div></> :
    applyConfirm ? <section className="compose-impact" aria-label="应用预览">
      <header><strong>预计受影响的容器</strong><span>{graph.project} · {applyConfirm.service ?? '整个项目'}</span></header>
      {applyConfirm.containers.length ? <ul>{applyConfirm.containers.map(c=><li key={c.name}><code>{c.name}</code><strong>{c.action}</strong></li>)}</ul>
        : <p>没有容器需要变更</p>}
      {!!applyConfirm.warnings.length && <details className="compose-impact-warnings"><summary>Compose 提示（{applyConfirm.warnings.length}）</summary>
        {applyConfirm.warnings.map(message=><p key={message}>{message}</p>)}</details>}
      <div className="compose-apply-target">
      {applyConfirm.service && replicas && runningCount!==undefined && runningCount!==replicas.count &&
        <strong>{applyConfirm.service} 副本数：{runningCount} → {replicas.count}</strong>}
      <code>docker compose up -d{applyConfirm.service?' --no-deps '+applyConfirm.service:''}</code></div><div className="compose-actions">
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setApplyConfirm(undefined)}>取消</button>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void change('apply')}>确认应用</button></div></section> : <>
      <div className="compose-viewport" ref={viewport}><div className="compose-scale-frame" style={{width:width*scale,height:height*scale}}><div ref={board} className="compose-board" aria-label="服务画布" style={{width,height,transform:`scale(${scale})`}}
        onPointerMove={drag} onPointerUp={release} onPointerCancel={()=>{moving.current=undefined;setWire(undefined);}}>
        <svg width={width} height={height} className="compose-wires" aria-label="服务依赖"><defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="context-stroke"/></marker></defs>
          {all.filter(l=>positions[l.from] && positions[l.to]).map(l=><path key={l.from+'/'+l.to} aria-label={l.from+' 依赖 '+l.to} className={links.includes(l)?'draft':waiting.some(w=>w===l)?'waiting':''}
            d={line(source(l.from),dest(l.to))} markerEnd={'url(#'+marker+')'}/>)}
          {waiting.map(link=>{
            const a=source(link.from),b=dest(link.to);
            return <text key={link.from+'/'+link.to} x={(a.x+b.x)/2} y={(a.y+b.y)/2-8} textAnchor="middle">等待{conditions[link.condition]}</text>;
          })}
          {wire && <path className="draft" d={line(source(wire.from),wire.end)}/>}
        </svg>
        {graph.services.map(name=><div key={name} data-service-node={name} className="compose-node" style={{left:positions[name]!.x,top:positions[name]!.y,width:nodeWidth,height:nodeHeight}}>
          {!readOnly && <button className="compose-port input-port" aria-label={name+' 依赖目标'} title="作为依赖目标" onClick={()=>{if(wire)add(wire.from,name);}}/>}
          <button type="button" className="compose-node-title" aria-label={'查看 '+name+' 运行详情'} aria-pressed={selected===name}
            onClick={e=>{if(e.detail===0 || !dragged.current)setSelected(name);}} onPointerDown={e=>{
            if(e.button!==0)return;
            dragged.current=false;const pos=localPoint(e);moving.current={name,offset:{x:pos.x-positions[name]!.x,y:pos.y-positions[name]!.y}};
            setWire(undefined);e.currentTarget.setPointerCapture(e.pointerId);
          }}><Icon name="box" size={16}/><span className="compose-node-copy"><strong>{name}</strong>
              <small data-problem={waiting.some(l=>l.from===name) || instances?.some(c=>c.service===name && c.state==='running' && c.health==='unhealthy')}>
                {instances ? nodeStatus(instances.filter(c=>c.service===name),waiting.filter(l=>l.from===name)) : reading?'正在读取…':'状态未知'}
              </small></span></button>
          {!readOnly && <button className="compose-port output-port" aria-label={name+' 添加依赖'} title="拖到所依赖的服务" onPointerDown={e=>{
            if(e.button!==0)return;
            setWire({from:name,end:source(name)});e.currentTarget.setPointerCapture(e.pointerId);
          }} onKeyDown={e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();setWire({from:name,end:source(name)});}}}/>}
        </div>)}
      </div></div></div>{!readOnly && <p className="compose-hint" role="status">{notice || hint}</p>}
      {selected && <section className="compose-selected">
        {replicas && <div className="compose-replicas">
          {readOnly ? <span>配置副本数 <output>{replicas.count}</output></span> : <label>配置副本数 <input className="input" type="text" inputMode="numeric" aria-label={selected+' 配置副本数'}
            readOnly={!replicas.editable} title={replicas.editable?undefined:'请在源文件中修改此配置'}
            value={replicaDrafts[selected] ?? replicas.count} onChange={event=>editReplicas(selected,event.target.value)}/></label>}
          <span>实际运行数 <output aria-label={selected+' 实际运行数'}>{runningCount ?? '—'}</output></span>
        </div>}
        {selectedInstances && <ComposeServiceDetail openShell={openShell} showLogs={showLogs} name={selected} instances={selectedInstances} waiting={waiting.filter(l=>l.from===selected)}/>}
        <ComposeEnvironment key={selected} service={selected} instances={selectedInstances} loading={reading} request={request}/>
        <ComposeMounts service={selected} host={host} configured={graph.mounts[selected] ?? []}
          instances={selectedInstances} loading={reading}/>
        {selectedImage && <div className="compose-image-config"><strong>配置镜像</strong>
          {selectedImage.editable ? <div><code>{selectedImage.repository}</code>
            <label>标签<input className="input" aria-label={selected+' 镜像标签'} value={tag ?? ''} aria-invalid={!composeTagPattern.test(tag ?? '')}
              onChange={e=>editTag(selected,e.target.value)}/></label></div> : <code title="请在源文件中修改此引用">{selectedImage.reference}</code>}
        </div>}
        <ComposePorts name={selected} ports={graph.ports[selected] ?? []} drafts={ports} edit={editPort}/>
        {!readOnly && <div className="compose-actions"><button className="btn btn-primary btn-sm" disabled={dirty || busy} onClick={()=>void change('applyPreview',selected)}>应用到 {selected}</button></div>}
      </section>}
    </>}
  </section>;
}
