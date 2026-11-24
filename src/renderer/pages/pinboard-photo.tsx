import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PinPosition } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';
import { cutPhoto, photoColors } from './pinboard-photo-tools';

export function PhotoPreview({ id, close, onCut, onPalette }: {
  id: number; close: () => void; onCut: (png: string, collect: boolean) => Promise<void>; onPalette: (colors: string[]) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [src, setSrc] = useState('');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [cutting, setCutting] = useState(false);
  const [points, setPoints] = useState<PinPosition[]>([]);
  const drawing = useRef(false);
  const [border, setBorder] = useState(4);
  const [collect, setCollect] = useState(true);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    api.pinboard.originalPhoto(id).then(image => { if (active) setSrc(image); }, () => { if (active) setError('无法读取照片原图'); });
    return () => { active = false; element.close(); };
  }, [id]);
  function point(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
  }
  async function save(kind: 'cut' | 'palette') {
    if (!image.current || busy) return;
    setBusy(true); setError('');
    try {
      if (kind === 'cut') await onCut(cutPhoto(image.current, points, border), collect);
      else {
        const colors = photoColors(image.current);
        if (!colors.length) throw new Error('照片中没有可提取的颜色');
        await onPalette(colors);
      }
      close();
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败，请重试'); }
    finally { setBusy(false); }
  }
  return <dialog className="wall-photo-preview" ref={dialog} aria-label="照片预览"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }} onClick={e => { if (!busy && e.target === e.currentTarget) close(); }}>
    {src && <div className="cut-stage"><img ref={image} src={src} alt="照片原图" draggable={false} onLoad={() => setReady(true)} />
      {cutting && <svg aria-label="圈选贴纸轮廓" viewBox="0 0 1 1" preserveAspectRatio="none"
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; setPoints([point(e)]);
        }} onPointerMove={e => { if (drawing.current && e.isPrimary) { const p = point(e); setPoints(previous => [...previous, p]); } }}
        onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; setPoints([]); }}>
        {points.length > 1 && <polygon points={points.map(p => p.x + ',' + p.y).join(' ')} />}
      </svg>}</div>}
    <div className="photo-tools">
      {error && <span role="alert">{error}</span>}
      {!src && !error && <span>正在读取原图…</span>}
      {ready && (cutting ? <>
        <span>沿贴纸边缘圈一圈</span>
        <label>白边 <select className="compact-select" value={border} onChange={e => setBorder(Number(e.target.value))}><option value="0">无</option><option value="4">细</option><option value="9">宽</option></select></label>
        <label><input type="checkbox" checked={collect} onChange={e => setCollect(e.target.checked)} /> 收藏到贴纸库</label>
        <button className="btn btn-secondary" disabled={busy} onClick={() => { setCutting(false); setPoints([]); }}>返回</button>
        <button className="btn btn-primary" disabled={busy || points.length < 3} onClick={() => void save('cut')}>钉上贴纸</button>
      </> : <>
        <button className="btn btn-secondary" disabled={busy} onClick={() => setCutting(true)}>剪成贴纸</button>
        <button className="btn btn-secondary" disabled={busy} onClick={() => void save('palette')}>提取色卡</button>
      </>)}
    </div>
    <button className="btn btn-icon" type="button" aria-label="关闭照片预览" disabled={busy} onClick={close}><Icon name="x" /></button>
  </dialog>;
}
