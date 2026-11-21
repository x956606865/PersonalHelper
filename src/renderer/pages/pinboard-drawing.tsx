import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Drawing, WallPin } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import type { WallView } from './pinboard-minimap';

type Stroke = Drawing['strokes'][number];
type Point = Stroke['points'][number];
const width = {pencil:2.4, marker:15};

function Ink({stroke}: {stroke:Stroke}) {
  const [first,...rest] = stroke.points;
  if (!first) return null;
  if (!rest.length) return <circle cx={first[0]} cy={first[1]} r={width[stroke.brush]/2} fill={stroke.color} opacity={stroke.brush === 'marker' ? .4 : .94}/>;
  const d = 'M' + first.join(' ') + ' L' + rest.map(p => p.join(' ')).join(' ');
  return <path d={d} fill="none" stroke={stroke.color} strokeWidth={width[stroke.brush]}
    strokeLinecap={stroke.brush === 'marker' ? 'square' : 'round'} strokeLinejoin="round" opacity={stroke.brush === 'marker' ? .4 : .94}/>;
}

export function DrawingFace({drawing}: {drawing:Drawing}) {
  return <svg className="wall-ink" width={drawing.width} height={drawing.height} aria-label="手绘涂鸦">
    {drawing.strokes.map((stroke,i) => <Ink key={i} stroke={stroke}/>)}
  </svg>;
}

function crop(strokes: Stroke[]) {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of strokes) {
    const pad = width[stroke.brush] + 1;
    for (const [px,py] of stroke.points) {
      x = Math.min(x,px-pad); y = Math.min(y,py-pad);
      right = Math.max(right,px+pad); bottom = Math.max(bottom,py+pad);
    }
  }
  const drawing: Drawing = {kind:'drawing',width:right-x,height:bottom-y,
    strokes:strokes.map(s => ({...s,points:s.points.map(([px,py]) => [px-x,py-y])}))};
  return {x,y,drawing};
}

export function DrawingEditor({wallId,view,onSaved,close}: {wallId:number;view:WallView;onSaved:(pin:WallPin)=>void;close:()=>void}) {
  const [strokes,setStrokes] = useState<Stroke[]>([]);
  const [brush,setBrush] = useState<Stroke['brush']>('pencil');
  const [colors,setColors] = useState({pencil:'#544740',marker:'#e5bc52'});
  const active = useRef<{pointer:number;stroke:Stroke} | null>(null);
  const [draft,setDraft] = useState<Stroke | null>(null);
  const [busy,setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    function key(e:KeyboardEvent) {
      if (busy) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !active.current) {
        e.preventDefault(); setStrokes(current => current.slice(0,-1));
      }
    }
    window.addEventListener('keydown',key); return () => window.removeEventListener('keydown',key);
  },[close,busy]);
  function point(e:PointerEvent<SVGSVGElement>):Point {
    const rect=e.currentTarget.getBoundingClientRect();
    return [Math.round((e.clientX-rect.left-view.x)/view.scale*10)/10,Math.round((e.clientY-rect.top-view.y)/view.scale*10)/10];
  }
  function append(e:PointerEvent<SVGSVGElement>) {
    const s=active.current;
    if (!s || s.pointer!==e.pointerId) return;
    const p=point(e),last=s.stroke.points[s.stroke.points.length-1]!;
    if (Math.hypot(p[0]-last[0],p[1]-last[1])*view.scale >= .8) s.stroke.points.push(p);
  }
  function cancelStroke() { active.current=null; setDraft(null); }
  async function save() {
    if (!strokes.length || busy) return;
    setBusy(true);
    try { onSaved(await api.pinboard.addDrawing(wallId,crop(strokes))); close(); }
    catch { toast('error','涂鸦保存失败'); setBusy(false); }
  }
  return <div className="wall-drawing-editor" onContextMenu={e=>{e.preventDefault(); e.stopPropagation();}}>
    <svg className="wall-drawing-sheet" aria-label="涂鸦画布" onPointerDown={e=>{
      e.stopPropagation();
      if (busy || e.button!==0 || !e.isPrimary || active.current) return;
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
      const stroke={brush,color:colors[brush],points:[point(e)]};
      active.current={pointer:e.pointerId,stroke}; setDraft(stroke);
    }} onPointerMove={e=>{if(active.current?.pointer===e.pointerId){append(e);setDraft({...active.current.stroke});}}}
      onPointerUp={e=>{if(active.current?.pointer===e.pointerId){append(e);const {stroke}=active.current;setStrokes(s=>[...s,stroke]);cancelStroke();}}}
      onPointerCancel={cancelStroke} onLostPointerCapture={cancelStroke}>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
        {strokes.map((s,i)=><Ink key={i} stroke={s}/>)}{draft && <Ink stroke={draft}/>}
      </g>
    </svg>
    <div className="wall-art-tools" role="group" aria-label="涂鸦工具" onPointerDown={e=>e.stopPropagation()}>
      {(['pencil','marker'] as const).map(b=><button key={b} type="button" aria-pressed={b===brush} onClick={()=>setBrush(b)}>{b==='pencil'?'铅笔':'荧光笔'}</button>)}
      <input type="color" value={colors[brush]} aria-label="笔触颜色" onChange={e=>setColors({...colors,[brush]:e.target.value})}/>
      <button type="button" disabled={!strokes.length || busy} onClick={()=>setStrokes(s=>s.slice(0,-1))}>撤回一笔</button>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      <button className="art-apply" type="button" disabled={busy || !strokes.length} onClick={()=>void save()}>保存涂鸦</button>
    </div>
  </div>;
}
