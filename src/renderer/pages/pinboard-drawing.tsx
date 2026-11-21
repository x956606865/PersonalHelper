import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import type { Drawing, WallPalette, WallPin } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import type { WallView } from './pinboard-minimap';

import { SceneColors } from './pinboard-colors';

type Stroke = Drawing['strokes'][number];
type Point = Stroke['points'][number];
const defaultWidths = {pencil:2.4, marker:15, crayon:10};
const brushNames = {pencil:'铅笔', marker:'荧光笔', crayon:'蜡笔'} as const;

const brushStorage = 'reipanel.pinboard.brushes';
const defaultColors = {pencil:'#544740',marker:'#e5bc52',crayon:'#bb8659'};

function readBrushes() {
  let brush:Stroke['brush']='pencil';
  const colors={...defaultColors}, widths={...defaultWidths};
  try {
    const saved=JSON.parse(localStorage.getItem(brushStorage) ?? 'null');
    for (const name of Object.keys(brushNames) as Stroke['brush'][]) {
      if (saved?.brush===name) brush=name;
      const color=saved?.colors?.[name], width=saved?.widths?.[name];
      if (typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color)) colors[name]=color;
      if (typeof width==='number' && width>=1 && width<=48) widths[name]=width;
    }
  } catch { /* Start with the studio palette when browser storage is unavailable. */ }
  return {brush,colors,widths};
}

// A small repeating tile of uneven wax flecks keeps each stroke continuous around corners.
const waxFlecks = (() => {
  let seed=37;
  function random() { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296; }
  return Array.from({length:160},()=>{
    const x=random()*16,y=random()*16,w=.3+random()*1.4,h=.3+random();
    return `M${x.toFixed(1)} ${y.toFixed(1)}l${w.toFixed(1)} -.2v${h.toFixed(1)}l-${w.toFixed(1)} .3z`;
  }).join(' ');
})();

function Ink({stroke}: {stroke:Stroke}) {
  const id=useId().replace(/:/g,'');
  const [first,...rest] = stroke.points;
  if (!first) return null;
  const size=stroke.width ?? defaultWidths[stroke.brush];
  const crayon=stroke.brush==='crayon', paint=crayon?`url(#${id})`:stroke.color;
  const opacity=stroke.brush==='marker'?.4:.94;
  return <>{crayon && <defs><pattern id={id} patternUnits="userSpaceOnUse" width="16" height="16">
    <rect width="16" height="16" fill={stroke.color} opacity=".42"/>
    <path d={waxFlecks} fill={stroke.color}/></pattern></defs>}
    {!rest.length ? <circle cx={first[0]} cy={first[1]} r={size/2} fill={paint} opacity={opacity}/>
      : <path d={'M'+first.join(' ')+' L'+rest.map(p=>p.join(' ')).join(' ')} fill="none" stroke={paint} strokeWidth={size}
        strokeLinecap={stroke.brush==='marker'?'square':'round'} strokeLinejoin="round" opacity={opacity}/>}
  </>;
}

export function DrawingFace({drawing}: {drawing:Drawing}) {
  return <svg className="wall-ink" width={drawing.width} height={drawing.height} aria-label="手绘涂鸦">
    {drawing.strokes.map((stroke,i) => <Ink key={i} stroke={stroke}/>)}
  </svg>;
}

function crop(strokes: Stroke[]) {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of strokes) {
    const pad = (stroke.width ?? defaultWidths[stroke.brush]) + 1;
    for (const [px,py] of stroke.points) {
      x = Math.min(x,px-pad); y = Math.min(y,py-pad);
      right = Math.max(right,px+pad); bottom = Math.max(bottom,py+pad);
    }
  }
  const drawing: Drawing = {kind:'drawing',width:right-x,height:bottom-y,
    strokes:strokes.map(s => ({...s,points:s.points.map(([px,py]) => [px-x,py-y])}))};
  return {x,y,drawing};
}

export function DrawingEditor({wallId,palette,view,onSaved,close}: {wallId:number;palette:WallPalette;view:WallView;onSaved:(pin:WallPin)=>void;close:()=>void}) {
  const [strokes,setStrokes] = useState<Stroke[]>([]);
  const [{brush,colors,widths},setTools]=useState(readBrushes);
  useEffect(()=>{
    try {localStorage.setItem(brushStorage,JSON.stringify({brush,colors,widths}));} catch { /* Drawing still works without local preferences. */ }
  },[brush,colors,widths]);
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
      const stroke={brush,width:widths[brush],color:colors[brush],points:[point(e)]};
      active.current={pointer:e.pointerId,stroke}; setDraft(stroke);
    }} onPointerMove={e=>{if(active.current?.pointer===e.pointerId){append(e);setDraft({...active.current.stroke});}}}
      onPointerUp={e=>{if(active.current?.pointer===e.pointerId){append(e);const {stroke}=active.current;setStrokes(s=>[...s,stroke]);cancelStroke();}}}
      onPointerCancel={cancelStroke} onLostPointerCapture={cancelStroke}>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
        {strokes.map((s,i)=><Ink key={i} stroke={s}/>)}{draft && <Ink stroke={draft}/>}
      </g>
    </svg>
    <div className="wall-art-tools" role="group" aria-label="涂鸦工具" onPointerDown={e=>e.stopPropagation()}>
      <div className="brush-settings">
        <div className="brush-picks">{(Object.keys(brushNames) as Stroke['brush'][]).map(b=>
          <button key={b} type="button" aria-pressed={b===brush} onClick={()=>setTools(t=>({...t,brush:b}))}>{brushNames[b]}</button>)}</div>
        <label className="brush-size">粗细<input type="range" aria-label="画笔粗细" min={1} max={48} step=".1" value={widths[brush]}
          onChange={e=>setTools({brush,colors,widths:{...widths,[brush]:Number(e.target.value)}})}/><output>{widths[brush]} px</output></label>
      </div>
      <SceneColors wall={palette} color={colors[brush]} choose={color=>setTools({brush,widths,colors:{...colors,[brush]:color}})}/>
      <div className="brush-actions">
      <button type="button" disabled={!strokes.length || busy} onClick={()=>setStrokes(s=>s.slice(0,-1))}>撤回一笔</button>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      <button className="art-apply" type="button" disabled={busy || !strokes.length} onClick={()=>void save()}>保存涂鸦</button></div>
    </div>
  </div>;
}
