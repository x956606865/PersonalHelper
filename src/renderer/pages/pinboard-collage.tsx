import { CraftFace } from './pinboard-crafts';
import { DrawingFace } from './pinboard-drawing';
import { useState, type CSSProperties } from 'react';
import type { Film, WallPin, Stationery } from '../../contracts/pinboard';
import { Dialog, useToast } from '../components/ui';
import { isStamp } from './pinboard-stationery';

type Frame = Film['frames'][number];
export const isPhoto = (pin: WallPin) => !!pin.preview && pin.photoStyle !== 'sticker';
export const canStore = (pin: WallPin) => !pin.locked && !pin.panel && !pin.collage;
export type ColorSlot = 'paperColor' | 'tapeColor' | 'inkColor';
export const colorStyle = (style: Stationery) => ({
  '--picked-paper': style.paperColor, '--picked-tape': style.tapeColor, '--picked-ink': style.inkColor,
} as CSSProperties);

function FrameImage({ frame, photo }: { frame: Frame; photo?: WallPin }) {
  return photo?.preview ? <img src={photo.preview} alt="胶片照片" draggable={false}
    style={{ objectPosition: frame.x + '% ' + frame.y + '%', transformOrigin: frame.x + '% ' + frame.y + '%', transform: 'scale(' + frame.zoom + ')' }} /> : null;
}

export function FilmDialog({ pins, initial, save, close }: { pins: WallPin[]; initial?: Film; save: (film: Film) => Promise<void>; close: () => void }) {
  const [film, setFilm] = useState<Film>(initial ?? { kind: 'film', direction: 'horizontal', frames: [] });
  const [active, setActive] = useState<number | null>(initial?.frames[0]?.photoId ?? null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const photos = pins.filter(p => isPhoto(p) && (!p.filmSourceOnly || initial?.frames.some(f => f.photoId === p.id)));
  const frame = film.frames.find(f => f.photoId === active);
  function toggle(id: number) {
    const index = film.frames.findIndex(f => f.photoId === id);
    const frames = index < 0 ? [...film.frames, { photoId: id, x: 50, y: 50, zoom: 1 }] : film.frames.filter(f => f.photoId !== id);
    setFilm({ ...film, frames });
    setActive(index < 0 ? id : frames[0]?.photoId ?? null);
  }
  function change(property: 'x' | 'y' | 'zoom', value: number) {
    setFilm({ ...film, frames: film.frames.map(f => f.photoId === active ? { ...f, [property]: value } : f) });
  }
  return <Dialog title="胶片条" onClose={() => { if (!busy) close(); }} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || film.frames.length < 3} onClick={async () => {
      setBusy(true);
      try { await save(film); close(); } catch { toast('error','胶片保存失败'); setBusy(false); }
    }}>{initial ? '保存' : '钉上胶片'}</button></>}>
    <fieldset className="collage-field"><legend>按入片顺序选择 3–5 张照片</legend>
      {photos.length < 3 && <p>先从剪贴板钉上照片，还差 {3 - photos.length} 张。</p>}
      <div className="film-options">{photos.map((photo,i) => {
        const index = film.frames.findIndex(f => f.photoId === photo.id);
        return <button key={photo.id} aria-label={'选择照片 ' + (i+1)} aria-pressed={index >= 0} disabled={index < 0 && film.frames.length >= 5}
          onClick={() => toggle(photo.id)}><img src={photo.preview!} alt="" />{index >= 0 && <b>{index+1}</b>}</button>;
      })}</div>
    </fieldset>
    <div className="stationery-choices">{(['horizontal','vertical'] as const).map(d =>
      <button key={d} className="btn btn-secondary btn-sm" aria-pressed={d === film.direction} onClick={() => setFilm({...film, direction:d})}>{d === 'horizontal' ? '横向' : '纵向'}</button>)}</div>
    {!!film.frames.length && <fieldset className="collage-field"><legend>调整单格裁切</legend>
      <div className="film-proof">{film.frames.map((f,i) => <button className="film-frame" key={f.photoId} aria-pressed={f.photoId === active}
        aria-label={'调整第 ' + (i+1) + ' 格'} onClick={() => setActive(f.photoId)}><FrameImage frame={f} photo={photos.find(p => p.id === f.photoId)} /></button>)}</div>
      {frame && <div className="crop-sliders">{([['x','水平'],['y','垂直'],['zoom','放大']] as const).map(([prop,label]) =>
        <label key={prop}>{label}<input type="range" min={prop === 'zoom' ? 1 : 0} max={prop === 'zoom' ? 3 : 100} step={prop === 'zoom' ? .05 : 1}
          value={frame[prop]} onChange={e => change(prop,Number(e.target.value))} /></label>)}</div>}
    </fieldset>}
  </Dialog>;
}

export function ColorDialog({ color, pins, close, apply }: {
  color: string; pins: WallPin[]; close: () => void; apply: (pin: WallPin, slot: ColorSlot) => Promise<void>;
}) {
  const [slot, setSlot] = useState<ColorSlot>('paperColor');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const targets = pins.filter(p => !p.filmSourceOnly && p.pocketId === null && (slot === 'inkColor' ? isStamp(p.markStyle) || p.photoStamp :
    (p.text !== null && !p.markStyle) || (slot === 'tapeColor' && isPhoto(p))));
  return <Dialog title="应用色样" footer={<button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>} onClose={() => { if (!busy) close(); }}>
    <div className="color-roles"><i style={{background:color}} title={color} />
      {([['paperColor','纸张'],['tapeColor','胶带'],['inkColor','印泥']] as const).map(([s,label]) =>
        <button key={s} className="btn btn-secondary" aria-pressed={s === slot} onClick={() => setSlot(s)}>{label}</button>)}</div>
    <div className="color-targets">{targets.map(p => <button className="btn btn-secondary" key={p.id} disabled={busy} onClick={async () => {
      setBusy(true); try { await apply(p,slot); close(); } catch { toast('error','颜色保存失败'); setBusy(false); }
    }}>{p.preview && <img src={p.preview} alt="" />}<span>{p.text ?? p.photoStamp?.text ?? '照片'}</span></button>)}
      {!targets.length && <p>墙上还没有可以应用这种颜色的{slot === 'inkColor' ? '印章' : '贴'}。</p>}</div>
  </Dialog>;
}

export function CollageFace({ pin, pins, preview, canPreview, edit, pick, release }: {
  pin: WallPin; pins: WallPin[]; preview: (id: number) => void; canPreview: () => boolean; edit: () => void;
  pick: (color: string) => void; release: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const collage = pin.collage!;
  if (collage.kind === 'washi' || collage.kind === 'backing') return <CraftFace craft={collage}/>;
  if (collage.kind === 'drawing') return <DrawingFace drawing={collage}/>;
  if (collage.kind === 'palette') return <div className="sample-card">{collage.colors.map(color =>
    <button key={color} aria-label={'应用色样 ' + color} title={color} style={{background:color}} onClick={() => pick(color)} />)}</div>;
  if (collage.kind === 'film') return <div className={'film-strip ' + collage.direction}>
    {collage.frames.map((frame,i) => <div className="film-cell" key={frame.photoId}><button className="film-frame" type="button" aria-label={'预览第 '+(i+1)+' 格原图'}
      onDoubleClick={() => { if (canPreview()) preview(frame.photoId); }} onKeyDown={e => { if (e.key === 'Enter') preview(frame.photoId); }}>
      <FrameImage frame={frame} photo={pins.find(p => p.id === frame.photoId)} /></button><small aria-hidden>{String(i+1).padStart(2,'0')} ▸</small></div>)}
    {!collage.frames.length && <button className="btn btn-secondary" onClick={edit}>选择照片</button>}
  </div>;
  const contents = pins.filter(p => p.pocketId === pin.id);
  return <div className="pocket-wrap" data-open={open || undefined}>
    <button className="pocket-cover" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? '合上收纳袋' : '展开收纳袋'}>
      <span className="pocket-peeks">{contents.slice(0,3).map((p,i) => <span key={p.id} style={{'--i':i} as CSSProperties}>
        {p.preview ? <img src={p.preview} alt="" draggable={false} /> : p.fileName ?? p.text}</span>)}</span>
      <span className="pocket-front"><span>{contents.length ? contents.length + ' 件' : '拖入照片或纸贴'}</span></span>
    </button>
    {open && !!contents.length && <div className="pocket-spread">{contents.map(p => <div key={p.id}>
      {isPhoto(p) ? <button className="pocket-item" aria-label="预览袋内照片" onClick={() => preview(p.id)}><img src={p.preview!} alt="" /></button>
        : <span className="pocket-item">{p.preview ? <img src={p.preview} alt="贴纸" /> : p.fileName ?? p.text}</span>}
      <button className="pocket-release" onClick={() => release(p.id)}>取出</button></div>)}</div>}
  </div>;
}
