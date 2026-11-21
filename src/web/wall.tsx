import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import type { PinPosition, Wall, WallPin } from '../contracts/pinboard';
import type { WebWall } from '../contracts/lan-web';
import { request } from './api';
import '../renderer/pages/pinboard.css';
import '../renderer/pages/pinboard-stationery.css';

import { useWallViewport, origin, minScale, maxScale } from '../renderer/pages/use-wall-viewport';
import { PinboardMinimap } from '../renderer/pages/pinboard-minimap';
import { usePinGrid } from '../renderer/pages/use-pin-grid';
import { Icon } from '../renderer/components/icon';

function PinFace({pin, wall}: {pin: WallPin; wall: WebWall}) {
  if (pin.preview) return <><img draggable={false} className="wall-image" src={pin.preview} alt={pin.photoStyle === 'sticker' ? '贴纸' : '照片'} />
    {pin.photoStamp && <span className="photo-imprint"><span className="mark-face" data-style={pin.photoStamp.style}>{pin.photoStamp.text}</span></span>}</>;
  if (pin.collage?.kind === 'palette') return <div className="web-palette">{pin.collage.colors.map((color,i) => <i key={i} style={{background:color}} />)}</div>;
  if (pin.collage?.kind === 'film') return <div className={'web-film ' + pin.collage.direction}>{pin.collage.frames.map(frame => {
    const source = wall.pins.find(p => p.id === frame.photoId)?.preview;
    return source && <img key={frame.photoId} src={source} alt="胶片照片" style={{objectPosition:frame.x+'% '+frame.y+'%'}} />;
  })}</div>;
  if (pin.collage?.kind === 'pocket') return <details><summary>收纳袋</summary>{wall.pins.filter(p => p.pocketId === pin.id).map(p =>
    <div key={p.id}><PinFace pin={p} wall={wall} /></div>)}</details>;
  if (pin.panel?.type === 'today-tasks') return <><strong>今日待办</strong>{wall.rows[pin.id]?.map(row =>
    <div key={row.id}>{row.completedOccurrence ? '✓ ' : '· '}{row.title}</div>)}</>;
  if (pin.panel?.type === 'ports') return <><strong>端口</strong><span>{pin.panel.ports.join(' · ')}</span></>;
  if (pin.panel?.type === 'project-git') return <strong>项目 Git</strong>;
  if (pin.markStyle) return <span className="mark-face" data-style={pin.markStyle}>{pin.text}</span>;
  return <p className="wall-text">{pin.text}</p>;
}

function Surface({ wall, id, switcher, tools, write, onMove }: {
  wall: WebWall; id: number; switcher: ReactNode; tools: ReactNode; write: (at: PinPosition) => void;
  onMove: (id: number, point: PinPosition) => void;
}) {
  const { view, setView, viewport, dragging, gestures, zoomBy } = useWallViewport(id);
  const world = useRef<HTMLDivElement>(null);
  const grid = usePinGrid(wall.pins);
  const drag = useRef<{ id: number; pointer: number; grab: PinPosition; start: PinPosition } | null>(null);
  const [preview,setPreview] = useState<{ id: number; point: PinPosition } | null>(null);
  function position(event: PointerEvent) {
    const rect = world.current!.getBoundingClientRect();
    return {x:(event.clientX - rect.left)/view.scale, y:(event.clientY - rect.top)/view.scale};
  }
  function start(event: PointerEvent<HTMLElement>, pin: WallPin) {
    if (pin.locked || !event.isPrimary || event.button !== 0 ||
        (event.target as Element).closest('.wall-text, details, button:not(.wall-tape)')) return;
    const at = position(event);
    const start = {x:pin.x ?? event.currentTarget.offsetLeft, y:pin.y ?? event.currentTarget.offsetTop};
    drag.current = {id:pin.id, pointer:event.pointerId, start, grab:{x:at.x-start.x, y:at.y-start.y}};
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function move(event: PointerEvent, drop: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const at = position(event);
    const point = {x:at.x-current.grab.x,y:at.y-current.grab.y};
    if (!drop) { setPreview({id:current.id,point}); return; }
    drag.current = null;
    setPreview(null);
    if (Math.hypot(point.x-current.start.x,point.y-current.start.y) > 0.25) onMove(current.id,point);
  }
  const pins = wall.pins.filter(p => !p.filmSourceOnly && !p.pocketId);
  const tile = wall.background === 'dots' ? 16 : 320;
  return <><header className="board-tools"><strong>便利贴墙 (•ᴗ•)</strong><div className="board-actions">{tools}
    <button className="btn btn-xs btn-primary" onClick={() => {
      const el = viewport.current!;
      write({x:(el.clientWidth/2-view.x)/view.scale-100,y:(el.clientHeight/2-view.y)/view.scale-65});
    }}>写便利贴</button>
    <div className="wall-zoom">
      <button aria-label="缩小墙面" disabled={view.scale <= minScale} onClick={() => zoomBy(.8)}>−</button>
      <button aria-label="复位墙面视图" onClick={() => setView(origin)}>{Math.round(view.scale*100)}%</button>
      <button aria-label="放大墙面" disabled={view.scale >= maxScale} onClick={() => zoomBy(1.25)}>＋</button>
    </div></div></header>
    <section ref={viewport} aria-label="已钉上的便利贴" className={'web-surface pin-surface' + (dragging ? ' dragging' : '')}
      {...gestures} data-material={wall.background.startsWith('data:') ? 'custom' : wall.background}
      style={wall.background.startsWith('data:') ? {backgroundImage:'url('+wall.background+')',backgroundSize:'cover'} :
        {backgroundPosition:view.x+'px '+view.y+'px',backgroundSize:tile*view.scale+'px '+tile*view.scale+'px'}}>
    <div ref={world} className="pin-world web-world" style={{transform:`translate(${view.x}px,${view.y}px) scale(${view.scale})`}}>
    {!pins.length && <p className="empty-inline">这面墙还是空的</p>}
    <div className="pin-grid" ref={grid}>{pins.map(pin => {
      const moving = preview?.id === pin.id;
      const at = moving ? preview.point : pin;
      const translation = at.x === null ? '' : `translate(calc(${at.x}px - var(--slot-x)),calc(${at.y}px - var(--slot-y)))`;
      const paper = pin.stationery, scale = pin.scalePercent / 100;
      const style = {zIndex: moving ? 2147483647 : pin.layer, width: pin.markStyle ? 'max-content' : pin.width ?? (pin.photoStyle === 'sticker' ? 130 : 240),
        height: pin.height ?? undefined, transform: translation + ' rotate('+pin.angle+'deg) scale('+scale+')',
        '--picked-paper': paper.paperColor, '--picked-tape': paper.tapeColor, color: paper.inkColor,
        fontFamily: pin.textFont?.startsWith('local:') ? '"' + CSS.escape(pin.textFont.slice(6)) + '"' : pin.textFont === 'mono' ? 'monospace' : pin.textFont === 'sans' ? 'sans-serif' : undefined
      } as CSSProperties;
      return <article key={pin.id} data-pin-id={pin.id} data-locked={pin.locked || undefined} style={style}
        onPointerDown={e => start(e,pin)} onPointerMove={e => move(e,false)} onPointerUp={e => move(e,true)}
        onLostPointerCapture={() => { drag.current = null; setPreview(null); }} className={'wall-note tint-' + (pin.id % 3) + (pin.preview ? ' wall-photo' : '')}
        data-mark={pin.markStyle ?? undefined} data-paper={paper.color} data-pattern={paper.pattern} data-tape={paper.tape} data-sized={pin.height ? true : undefined}
        data-custom-paper={paper.paperColor ? true : undefined} data-custom-tape={paper.tapeColor ? true : undefined}
        data-photo-style={pin.preview ? pin.photoStyle : undefined}>
        <button className="wall-tape" aria-label={pin.locked ? '便利贴已锁定' : '移动便利贴'} onKeyDown={e => {
          if (pin.locked) return;
          const delta = {ArrowUp:[0,-12], ArrowDown:[0,12], ArrowLeft:[-12,0], ArrowRight:[12,0]}[e.key];
          if (!delta) return;
          e.preventDefault();
          const card = e.currentTarget.closest('article')!;
          onMove(pin.id,{x:(pin.x ?? card.offsetLeft)+delta[0]!, y:(pin.y ?? card.offsetTop)+delta[1]!});
        }}>{pin.locked ? <Icon name="lock" size={12}/> : !pin.markStyle && !pin.preview && <Icon name="grip" size={14}/>}</button><PinFace pin={pin} wall={wall} />
      </article>;
    })}</div></div>
    <div className="wall-switcher">{switcher}</div>
    <PinboardMinimap surface={viewport} world={world} view={view} onView={setView}/>
  </section></>;
}

export function WebBoard() {
  const [walls,setWalls] = useState<Wall[]>([]), [id,setId] = useState(0);
  const [wall,setWall] = useState<WebWall>(), [error,setError] = useState('');
  const [draft,setDraft] = useState<string | null>(null);
  const insertion = useRef<PinPosition>(origin);
  const [busy,setBusy] = useState(false), [revision,setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    request('walls').then(r => r.json()).then((items: Wall[]) => {
      if (active) { setWalls(items); setId(old => items.some(w => w.id === old) ? old : items[0]?.id ?? 0); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  },[revision]);
  useEffect(() => {
    let active = true;
    if (id) request('walls/'+id).then(r => r.json()).then((next: WebWall) => {
      if (active) { setWall(next); setError(''); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  },[id,revision]);
  async function savePosition(pinId: number, point: PinPosition) {
    setWall(current => current && ({...current,
      pins: current.pins.map(pin => pin.id === pinId ? {...pin,...point} : pin)}));
    try {
      const response = await request(`walls/${id}/pins/${pinId}/position?x=${point.x}&y=${point.y}`, {method:'POST'});
      const {layer} = await response.json();
      setWall(current => current && ({...current, pins:current.pins.map(p => p.id === pinId ? {...p,layer:Math.max(p.layer,layer)} : p)}));
    } catch (e) { setError((e as Error).message); setRevision(n=>n+1); }
  }
  const switcher = <select aria-label="选择便利贴墙" disabled={busy || draft !== null} value={id}
    onChange={e => {setWall(undefined); setId(Number(e.target.value));}}>
      {walls.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>;
  return <section className="web-board pin-wall">
  {error && <p role="alert">{error}</p>}
  {draft !== null && <form className="web-draft" onSubmit={async e => {
    e.preventDefault(); if (busy || !draft.trim()) return;
    setBusy(true);
    try { await request(`walls/${id}/notes?x=${insertion.current.x}&y=${insertion.current.y}`,{method:'POST',headers:{'Content-Type':'text/plain; charset=utf-8'},body:draft});
      setDraft(null); setRevision(n=>n+1); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }}><textarea autoFocus aria-label="便利贴文字" maxLength={16000} placeholder="写下想钉在墙上的内容…" value={draft} onChange={e => setDraft(e.target.value)}/>
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setDraft(null)}>取消</button>
    <button className="btn btn-primary" disabled={busy || !draft.trim()}>钉上</button></form>}
  {wall ? <Surface key={id} id={id} wall={wall} switcher={switcher} onMove={savePosition}
    tools={<button className="btn btn-xs btn-secondary" onClick={() => setRevision(n=>n+1)}>刷新</button>}
    write={point => { if (draft === null) { insertion.current = point; setDraft(''); } }} /> :
    <button className="btn btn-secondary" onClick={() => setRevision(n=>n+1)}>{error ? '重试' : '正在读取墙面…'}</button>}</section>;
}
