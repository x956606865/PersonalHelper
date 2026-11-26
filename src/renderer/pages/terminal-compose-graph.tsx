import {useId,useLayoutEffect,useRef,useState} from 'react';
import type {PointerEvent} from 'react';
import type {ComposeGraph,ComposeLink,DockerRequest,DockerView} from '../../contracts/terminal-docker';
import {Icon} from '../components/icon';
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

export function ComposeCanvas({initial,scope,request,back}:{initial:ComposeGraph;scope:string;request:(r:DockerRequest)=>Promise<DockerView|null>;back:()=>void}){
  const [graph,setGraph]=useState(initial);
  const key='reipanel.compose.layout.'+JSON.stringify([scope,graph.project,graph.file]);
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
  const [preview,setPreview]=useState<Preview>();
  const [applyConfirm,setApplyConfirm]=useState(false);
  const [notice,setNotice]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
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
    if(move){setPositions(prev=>({...prev,[move.name]:{
      x:Math.max(12,Math.min(width-nodeWidth-12,end.x-move.offset.x)),
      y:Math.max(12,Math.min(height-nodeHeight-12,end.y-move.offset.y))}}));}
    else if(wire)setWire({...wire,end});
  }
  function release(e:PointerEvent){
    if(moving.current)localStorage.setItem(key,JSON.stringify(positions));
    moving.current=undefined;
    if(wire){
      const name=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-service-node]')?.dataset.serviceNode;
      if(name && name!==wire.from)add(wire.from,name);else setWire(undefined);
    }
  }
  async function change(action:'preview'|'save'|'apply'){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(action==='preview'){
        const result=await request({kind:'composePreview',links,revision:graph.revision});
        if(result?.kind==='composePreview')setPreview(result);
      }else if(action==='save' && preview){
        const result=await request({kind:'composeSave',ticket:preview.ticket});
        if(result?.kind==='composeGraph'){setGraph(result);setLinks([]);setPreview(undefined);setNotice('配置已保存');}
      }else if(action==='apply'){
        await request({kind:'composeApply',revision:graph.revision});setApplyConfirm(false);setNotice('配置已应用');
      }
    }catch(e){setError(issue(e));}finally{lock.current=false;setBusy(false);}
  }
  const source=(name:string)=>({x:positions[name]!.x+nodeWidth,y:positions[name]!.y+nodeHeight/2});
  const dest=(name:string)=>({x:positions[name]!.x,y:positions[name]!.y+nodeHeight/2});
  return <section className="compose-editor" aria-label="Compose 编排">
    <div className="compose-head"><button className="btn btn-ghost btn-icon btn-sm" aria-label="返回服务列表" disabled={busy} onClick={back}><Icon name="arrowLeft" size={14}/></button>
      <strong>{graph.project}</strong><code>{graph.file}</code>
      {!preview && !applyConfirm && <div className="compose-actions">
        {!!links.length && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>{setLinks(links.slice(0,-1));setError('');}}>撤销连线</button>}
        <button className="btn btn-secondary btn-sm" disabled={!links.length || busy} onClick={()=>void change('preview')}>保存</button>
        <button className="btn btn-primary btn-sm" disabled={!!links.length || busy} onClick={()=>setApplyConfirm(true)}>应用</button>
      </div>}</div>
    {error && <p className="docker-error" role="alert">{error}</p>}
    {preview ? <><strong>保存前核对差异</strong><FileDiff before={preview.before} after={preview.after} beforeLabel={graph.file} afterLabel={graph.file}/>
      <div className="compose-actions"><button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setPreview(undefined)}>取消</button>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void change('save')}>确认保存</button></div></> :
    applyConfirm ? <div className="docker-confirm"><strong>对 {graph.project} 执行 docker compose up -d？</strong><div>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setApplyConfirm(false)}>取消</button>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void change('apply')}>确认应用</button></div></div> : <>
      <div className="compose-viewport" ref={viewport}><div className="compose-scale-frame" style={{width:width*scale,height:height*scale}}><div ref={board} className="compose-board" aria-label="服务画布" style={{width,height,transform:`scale(${scale})`}}
        onPointerMove={drag} onPointerUp={release} onPointerCancel={()=>{moving.current=undefined;setWire(undefined);}}>
        <svg width={width} height={height} className="compose-wires" aria-label="服务依赖"><defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="context-stroke"/></marker></defs>
          {all.filter(l=>positions[l.from] && positions[l.to]).map(l=><path key={l.from+'/'+l.to} aria-label={l.from+' 依赖 '+l.to} className={links.includes(l)?'draft':''}
            d={line(source(l.from),dest(l.to))} markerEnd={'url(#'+marker+')'}/>)}
          {wire && <path className="draft" d={line(source(wire.from),wire.end)}/>}
        </svg>
        {graph.services.map(name=><div key={name} data-service-node={name} className="compose-node" style={{left:positions[name]!.x,top:positions[name]!.y,width:nodeWidth,height:nodeHeight}}>
          <button className="compose-port input-port" aria-label={name+' 依赖目标'} title="作为依赖目标" onClick={()=>{if(wire)add(wire.from,name);}}/>
          <div className="compose-node-title" onPointerDown={e=>{
            if(e.button!==0)return;
            const pos=localPoint(e);moving.current={name,offset:{x:pos.x-positions[name]!.x,y:pos.y-positions[name]!.y}};
            setWire(undefined);e.currentTarget.setPointerCapture(e.pointerId);
          }}><Icon name="box" size={16}/><strong>{name}</strong></div>
          <button className="compose-port output-port" aria-label={name+' 添加依赖'} title="拖到所依赖的服务" onPointerDown={e=>{
            if(e.button!==0)return;
            setWire({from:name,end:source(name)});e.currentTarget.setPointerCapture(e.pointerId);
          }} onKeyDown={e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();setWire({from:name,end:source(name)});}}}/>
        </div>)}
      </div></div></div><p className="compose-hint" role="status">{notice || (links.length ? links.map(l=>l.from+' → '+l.to).join('、')+' · 待保存' : '拖动节点调整布局，从右侧圆点拖到目标服务以添加依赖。')}</p>
    </>}
  </section>;
}
