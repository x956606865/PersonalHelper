import { shelfDescription } from './shelf-size';
import { TapeEnds } from './pinboard-crafts';
import { PrintPhoto } from './pinboard-print';
import { PaperLayers, PhotoTrim } from './pinboard-papers';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import { useRef, useState } from 'react';
import { usePinGrid } from './use-pin-grid';
import type { PointerEvent } from 'react';
import { noteFontFamily } from './pinboard-fonts';
import type { CraftRect, NoteFont, PhotoStyle, PinPosition, ViewRect, WallPin } from '../../contracts/pinboard';
import type { Navigate } from '../app';
import { CollageFace, canStore, colorStyle } from './pinboard-collage';
import { MarkFace } from './pinboard-stationery';
import { PinMenu, type DecorAction, type PinAdjustment } from './pinboard-menu';
import { NoteResizeHandle } from './pinboard-note-resize';
import { WallPanelContent } from './pinboard-panels';
import { useWallLinks } from './pinboard-links';
import { Icon } from '../components/icon';

type Move = { id: number; position: PinPosition };
type Drag = { id: number; pointerId: number; grab: PinPosition; start: PinPosition; clientStart: PinPosition };

export function PinboardNotes({ onReshape, pins, defaultFont, onDecorate, onChooseFont, onCopy, onRemove, onMove, onPreviewPhoto, onPocket, onPick, onEditPanel, navigate, onPhotoStyle, onAdjust, onSetLock, onResizeNote }: {
  onReshape: (pin:WallPin,rect:CraftRect)=>void;
  onDecorate: (action: DecorAction, pin: WallPin, position: PinPosition) => void;
  defaultFont: NoteFont; onChooseFont: (pin: WallPin) => void;
  onPreviewPhoto: (id: number, source: number) => void;
  onPocket: (id: number, pocketId: number | null) => void; onPick: (color: string) => void;
  onResizeNote: (pin: WallPin, rect: ViewRect | null) => void;
  onSetLock: (id: number, position: PinPosition | null) => void;
  onAdjust: (id: number, property: PinAdjustment, value: number) => Promise<void>;
  onPhotoStyle: (id: number, style: PhotoStyle) => void;
  navigate: Navigate; onEditPanel: (pin: WallPin) => void;
  pins: WallPin[]; onCopy: (pin: WallPin) => void; onRemove: (pin: WallPin) => void;
  onMove: (move: Move) => void;
}) {
  const toast = useToast();
  const saveFile = (pin: WallPin) => {
    if (pin.fileName) void api.pinboard.saveFile(pin.id,pin.fileName).catch(() => toast('error','文件保存失败'));
  };
  const movedPointer = useRef(false);
  const photoClicks = useRef(0);
  const { clearRows } = useWallLinks();
  const [resize, setResize] = useState<{ id: number; rect: ViewRect & {angle?:number} } | null>(null);
  const [adjustment, setAdjustment] = useState<Partial<Pick<WallPin, PinAdjustment>> | null>(null);
  const [menu, setMenu] = useState<{ pin: WallPin; card: HTMLElement; x: number; y: number } | null>(null);
  const grid = usePinGrid(pins);
  const drag = useRef<Drag | null>(null);
  const [hoverPocket, setHoverPocket] = useState<number | null>(null);
  const [preview, setPreview] = useState<Move | null>(null);

  function pointerPosition(event: PointerEvent): PinPosition {
    const world = grid.current!.closest<HTMLElement>('.pin-world')!;
    const rect = world.getBoundingClientRect();
    const scale = rect.width / world.offsetWidth;
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  }

  function start(event: PointerEvent<HTMLElement>, pin: WallPin) {
    movedPointer.current = false;
    if (pin.locked || event.button !== 0 || !event.isPrimary) return;
    if ((event.target as Element).closest('.wall-text, .wall-panel-content, button:not(.wall-tape)')) return;
    const card = event.currentTarget;
    const start = { x: pin.x ?? card.offsetLeft, y: pin.y ?? card.offsetTop };
    const point = pointerPosition(event);
    drag.current = { id: pin.id, pointerId: event.pointerId, start, clientStart: { x: event.clientX, y: event.clientY }, grab: { x: point.x - start.x, y: point.y - start.y } };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function update(event: PointerEvent, drop: boolean) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = pointerPosition(event);
    const position = { x: point.x - active.grab.x, y: point.y - active.grab.y };
    const move = { id: active.id, position };
    if (Math.hypot(event.clientX - active.clientStart.x, event.clientY - active.clientStart.y) > 4) movedPointer.current = true;
    let pocket: number | null = null;
    const pin = pins.find(p => p.id === active.id);
    if (movedPointer.current && pin && canStore(pin)) {
      const bag = document.elementsFromPoint(event.clientX, event.clientY).find(el => el.matches('[data-collage="pocket"]'));
      if (bag) pocket = Number((bag as HTMLElement).dataset.pinId);
    }
    setHoverPocket(drop ? null : pocket);
    if (drop) {
      drag.current = null;
      setPreview(null);
      if (pocket !== null) { onPocket(active.id, pocket); return; }
      if (Math.hypot(position.x - active.start.x, position.y - active.start.y) > 0.25) onMove(move);
    } else setPreview(move);
  }

  return <><div className="pin-grid" ref={grid}>{pins.filter(pin => !pin.filmSourceOnly && pin.pocketId === null).map(pin => {
    const moving = preview?.id === pin.id;
    const rect = resize?.id === pin.id ? resize.rect : pin;
    const position = moving ? preview.position : rect;
    const draft = menu?.pin.id === pin.id ? adjustment : null;
    const angle = draft?.angle ?? (resize?.id===pin.id ? resize.rect.angle : undefined) ?? pin.angle;
    const backing=pin.collage?.kind==='backing', tape=pin.collage?.kind==='washi';
    // Keep underlays below wires, ordinary notes above wires, and tape above overlays.
    const band=pin.collage?.kind==='backing' ? (pin.collage.overlay ? 3 : 0) : tape ? 4 : 2;
    const layer=moving || resize?.id===pin.id ? 'var(--wall-band) - 1' : pin.layer;
    const zIndex=`calc(${band} * var(--wall-band) + ${layer})`;
    const scale = (draft?.scalePercent ?? pin.scalePercent) / 100;
    const translation = position.x === null ? '' : `translate(calc(${position.x}px - var(--slot-x)), calc(${position.y}px - var(--slot-y)))`;
    return <article key={pin.id} data-pin-id={pin.id} data-collage={pin.collage?.kind} data-drop-pocket={hoverPocket === pin.id || undefined}
      data-sheet={pin.text !== null && !pin.markStyle && (pin.stationery.stacked || (pin.stationery.edge && pin.stationery.edge!=='straight')) || undefined}
      data-custom-paper={pin.stationery.paperColor ? true : undefined} data-custom-tape={pin.stationery.tapeColor ? true : undefined} data-mark={pin.markStyle ?? undefined}
      data-paper={pin.stationery.color} data-pattern={pin.stationery.pattern} data-tape={pin.stationery.tape}
      onClick={event => {
        if (pin.preview) photoClicks.current = movedPointer.current ? 0 : event.detail === 1 ? 1 : photoClicks.current + 1;
      }}
      onDoubleClick={event => {
        if (pin.preview && pin.photoStyle !== 'sticker' && !(event.target as Element).closest('button') &&
            photoClicks.current >= 2) onPreviewPhoto(pin.id, pin.id);
      }} data-sized={rect.width != null || undefined} data-fixed-height={rect.height != null || undefined} data-locked={pin.locked || undefined} data-photo-style={pin.preview ? pin.photoStyle : undefined}
      onContextMenu={event => {
        if ((event.target as Element).closest('input, textarea, select, [contenteditable="true"]')) return;
        setAdjustment(null);
        event.preventDefault();
        setMenu({ pin, card: event.currentTarget, x: event.clientX, y: event.clientY });
      }}
      className={'wall-note tint-' + (pin.id % 3) + (pin.preview ? ' wall-photo' : '')}
      onPointerDown={e => start(e, pin)} onPointerMove={e => update(e, false)} onPointerUp={e => update(e, true)}
        onLostPointerCapture={() => { drag.current = null; setPreview(null); setHoverPocket(null); }}
      style={{ ...colorStyle(pin.stationery), width: rect.width ?? undefined, height: rect.height ?? undefined, zIndex,
        transform: `${translation} rotate(${angle}deg) scale(${scale})` }}>
      {pin.text !== null && !pin.markStyle && <PaperLayers style={pin.stationery}/>}
      {pin.preview && <PhotoTrim style={pin.photoStyle}/>}
      <i className="wall-anchor left" aria-hidden /><i className="wall-anchor right" aria-hidden />
      <button type="button" className="wall-tape" aria-label={pin.locked ? '便利贴已锁定' : '移动便利贴'}
        title={pin.locked ? '已锁定，右键可解锁' : '拖动便利贴，也可用方向键移动'}
        onKeyDown={e => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu({ pin, card: e.currentTarget.closest('article')!, x: rect.left, y: rect.bottom });
            return;
          }
          if (pin.locked) return;
          const steps: Record<string, [number, number]> = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
          const step = steps[e.key];
          if (!step) return;
          e.preventDefault();
          const card = e.currentTarget.closest('article')!;
          onMove({ id: pin.id, position: { x: (pin.x ?? card.offsetLeft) + step[0], y: (pin.y ?? card.offsetTop) + step[1] } });
        }}>{pin.locked ? <Icon name="lock" size={12} /> : !pin.markStyle && !pin.preview && <Icon name="grip" size={14} />}</button>
      {pin.collage ? <CollageFace pin={pin} pins={pins} preview={id => onPreviewPhoto(id,pin.id)} canPreview={() => !movedPointer.current}
        pick={onPick} release={id => onPocket(id,null)} edit={() => onDecorate('editFilm',pin,{x:0,y:0})} /> : pin.markStyle ? <MarkFace mark={{ style: pin.markStyle, text: pin.text! }}
        font={pin.textFont ?? (pin.markStyle === 'torn' ? defaultFont : undefined)} /> : pin.panel ? <WallPanelContent id={pin.id} panel={pin.panel} navigate={navigate} onEdit={() => onEditPanel(pin)} onRemove={() => onRemove(pin)} />
        : pin.preview ? <PrintPhoto finish={pin.stationery.finish} src={pin.preview} alt={pin.photoStyle === 'sticker' ? '手账贴纸' : '钉上的图片'} /> : pin.fileName ? <div className="wall-file">
          <Icon name="file" size={20}/><div><strong title={pin.fileName}>{pin.fileName}</strong>
          <small>{shelfDescription(pin.fileSize ?? 0)}</small></div>
          <button type="button" className="btn btn-icon btn-ghost" title="保存原文件" aria-label={'保存 ' + pin.fileName} onClick={() => saveFile(pin)}><Icon name="download" size={16}/></button>
        </div> : <p className="wall-text" style={{ fontFamily: noteFontFamily(pin.textFont ?? defaultFont) }} tabIndex={0}>{pin.text}</p>}
      {pin.photoStamp && <span className="photo-imprint"><MarkFace mark={pin.photoStamp} /></span>}
      {!pin.collage && !pin.markStyle && !pin.panel && !pin.preview && !pin.fileName && <footer><time dateTime={new Date(pin.created).toISOString()}>{new Date(pin.created).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</time>
        <button className="btn btn-xs btn-ghost" onClick={() => onCopy(pin)}><Icon name="copy" size={14} />复制</button>
        <button className="btn btn-xs btn-icon btn-ghost" title="移除便利贴" aria-label="移除便利贴" onClick={() => onRemove(pin)}><Icon name="trash" size={14} /></button>
      </footer>}
      {tape && !pin.locked && <TapeEnds pin={pin} preview={rect=>setResize(rect?{id:pin.id,rect}:null)} save={rect=>onReshape(pin,rect)}/>}
      {((pin.text !== null && !pin.markStyle) || pin.panel?.type === 'today-tasks' || backing) && !pin.locked && <NoteResizeHandle pin={pin}
        onPreview={rect => setResize(rect ? { id: pin.id, rect } : null)} onSave={rect => backing ? onReshape(pin,{...rect,angle:pin.angle}) : onResizeNote(pin, rect)} />}
    </article>;
  })}</div>
    {menu && <PinMenu key={menu.pin.id} x={menu.x} y={menu.y} pin={menu.pin} preview={setAdjustment} apply={(property, value) => onAdjust(menu.pin.id, property, value)}
      decorate={action => onDecorate(action, menu.pin, { x: menu.pin.x ?? menu.card.offsetLeft, y: menu.pin.y ?? menu.card.offsetTop })}
      chooseFont={() => onChooseFont(menu.pin)} restoreHeight={() => onResizeNote(menu.pin, null)}
      clearCompleted={menu.pin.panel?.type === 'today-tasks' ? () => {
        const rows = Array.from(menu.card.querySelectorAll<HTMLElement>('[data-row-id][data-done]'), row => Number(row.dataset.rowId));
        void clearRows(menu.pin.id, rows);
      } : undefined}
      toggleLock={() => onSetLock(menu.pin.id, menu.pin.locked ? null : {
        x: menu.pin.x ?? menu.card.offsetLeft, y: menu.pin.y ?? menu.card.offsetTop,
      })}
      close={() => { setMenu(null); setAdjustment(null); }} change={style => onPhotoStyle(menu.pin.id, style)}
      saveSticker={() => {
        if (menu.pin.preview) void api.pinboard.saveSticker(menu.pin.preview).then(
          () => toast('success','已保存到贴纸库'), () => toast('error','贴纸保存失败，请重试'));
      }}
      saveFile={() => saveFile(menu.pin)} copy={() => onCopy(menu.pin)} remove={() => onRemove(menu.pin)} />}
  </>;
}
