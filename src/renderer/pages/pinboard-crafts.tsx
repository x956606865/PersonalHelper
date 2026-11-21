import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Craft, CraftRect, WallPin } from '../../contracts/pinboard';
import { Dialog, useToast } from '../components/ui';
import { SceneColors } from './pinboard-colors';

const labels = {vellum:'硫酸纸', gingham:'细格纹', fiber:'粗纤维色纸', stripe:'斜纹', sprig:'枝叶'};
export function initialCraft(kind: Craft['kind']): Craft {
  return kind === 'backing' ? {kind,material:'vellum',color:'#c2cfc4',overlay:false} : {kind,material:'sprig',color:'#889b80'};
}

export function CraftFace({craft}: {craft: Craft}) {
  return <i className={'craft-face ' + craft.kind} data-material={craft.material}
    aria-label={labels[craft.material]} style={{'--craft-color':craft.color} as CSSProperties}/>;
}

export function CraftDialog({initial,editing,close,save}: {initial: Craft;editing: boolean;close:()=>void;save:(craft:Craft)=>Promise<void>}) {
  const [draft,setDraft] = useState(initial);
  const [busy,setBusy] = useState(false);
  const toast = useToast();
  const title = draft.kind === 'backing' ? '拼贴底纸' : '自由胶带';
  return <Dialog title={title} onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy} onClick={async()=>{
      setBusy(true);
      try {await save(draft);close();} catch {toast('error',title+'保存失败');setBusy(false);}
    }}>{editing?'应用':'贴上'}</button></>}>
    <div className="craft-preview"><CraftFace craft={draft}/></div>
    <div className="stationery-choices" role="group" aria-label="材质">
      {draft.kind === 'backing' ? (['vellum','gingham','fiber'] as const).map(m =>
        <button key={m} className="btn btn-secondary" aria-pressed={m===draft.material} onClick={()=>setDraft({...draft,material:m})}>{labels[m]}</button>)
        : (['sprig','stripe','gingham'] as const).map(m =>
        <button key={m} className="btn btn-secondary" aria-pressed={m===draft.material} onClick={()=>setDraft({...draft,material:m})}>{labels[m]}</button>)}
    </div>
    <SceneColors color={draft.color} choose={color=>setDraft({...draft,color})}/>
    {draft.kind==='backing' && <label className="paper-stack-toggle"><input type="checkbox" checked={draft.overlay}
      onChange={e=>setDraft({...draft,overlay:e.target.checked})}/>覆在贴子上方</label>}
  </Dialog>;
}

type Point = {x:number; y:number};
type TapeGeometry = {anchor:Point; radians:number; width:number; height:number; scale:number; side:number};

function tapeGeometry(card:HTMLElement, pin:WallPin, side:number):TapeGeometry {
  const width=card.offsetWidth, height=card.offsetHeight;
  const scale=pin.scalePercent/100, radians=pin.angle*Math.PI/180;
  const half=side*width*scale/2;
  const anchor={x:(pin.x ?? card.offsetLeft)+width/2-half*Math.cos(radians),
    y:(pin.y ?? card.offsetTop)+height/2-half*Math.sin(radians)};
  return {anchor,radians,width,height,scale,side};
}

function fromAnchor(tape:TapeGeometry, length:number, radians:number):CraftRect {
  const width=Math.max(32,Math.min(2048,Math.round(length)));
  const half=tape.side*width*tape.scale/2;
  return {width,height:tape.height,angle:Math.atan2(Math.sin(radians),Math.cos(radians))*180/Math.PI,
    x:tape.anchor.x+half*Math.cos(radians)-width/2,
    y:tape.anchor.y+half*Math.sin(radians)-tape.height/2};
}

export function TapeEnds({pin,preview,save}: {pin:WallPin;preview:(rect:CraftRect|null)=>void;save:(rect:CraftRect)=>void}) {
  const drag=useRef<{pointer:number; start:Point; zoom:number; tape:TapeGeometry} | null>(null);
  function begin(e:PointerEvent<HTMLButtonElement>,side:number) {
    if (e.button!==0 || !e.isPrimary) return;
    e.stopPropagation();e.preventDefault();
    const card=e.currentTarget.closest('article')!, world=card.closest<HTMLElement>('.pin-world')!;
    drag.current={pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},zoom:world.getBoundingClientRect().width/world.offsetWidth,
      tape:tapeGeometry(card,pin,side)};
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function update(e:PointerEvent<HTMLButtonElement>,finish:boolean) {
    const active=drag.current;
    if (!active || active.pointer!==e.pointerId) return;
    const {tape,start,zoom}=active;
    const length=tape.side*tape.width*tape.scale;
    const dx=length*Math.cos(tape.radians)+(e.clientX-start.x)/zoom;
    const dy=length*Math.sin(tape.radians)+(e.clientY-start.y)/zoom;
    const rect=fromAnchor(tape,Math.hypot(dx,dy)/tape.scale,Math.atan2(tape.side*dy,tape.side*dx));
    if (!finish) {preview(rect);return;}
    drag.current=null;preview(null);
    if (rect.width!==tape.width || Math.abs(rect.angle-pin.angle)>.01) save(rect);
  }
  return <>{([-1,1] as const).map(side=><button key={side} className="washi-end" data-side={side} type="button"
    aria-label={side===-1?'调整胶带左端':'调整胶带右端'} title="拖动调整长度和角度，也可用方向键微调"
    onPointerDown={e=>begin(e,side)} onPointerMove={e=>update(e,false)} onPointerUp={e=>update(e,true)}
    onLostPointerCapture={()=>{drag.current=null;preview(null);}}
    onKeyDown={e=>{
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const tape=tapeGeometry(e.currentTarget.closest('article')!,pin,side);
      const extra=e.key==='ArrowLeft'?-12:e.key==='ArrowRight'?12:0;
      const degrees=e.key==='ArrowUp'?-3:e.key==='ArrowDown'?3:0;
      save(fromAnchor(tape,tape.width+side*extra,tape.radians+degrees*Math.PI/180));
    }}/>)}</>;
}
