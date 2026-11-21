import { api } from '../lib/bridge';
import { useEffect, useRef, useState } from 'react';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';
import type { MarkKind } from './pinboard-stationery';
import { journalStickers } from './pinboard-sticker-art';

async function readSticker(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally { bitmap.close(); }
}

export function StickerDialog({ onAdd, onChooseMark, onClose }: { onChooseMark: (kind: MarkKind) => void; onAdd: (png: string) => Promise<void>; onClose: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const [cutouts, setCutouts] = useState<string[]>([]);
  useEffect(() => { void api.pinboard.cutouts().then(setCutouts, () => toast('error','收藏的贴纸读取失败')); }, [toast]);
  async function add(source: string | File) {
    setBusy(true);
    try {
      await onAdd(typeof source === 'string' ? source : await readSticker(source));
      onClose();
    } catch { toast('error', '无法添加贴纸，请重试'); }
    finally { setBusy(false); }
  }
  return <Dialog title="手账贴纸" onClose={() => { if (!busy) onClose(); }} footer={<>
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}><Icon name="upload" size={14} />导入图片</button>
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>关闭</button>
  </>}>
    <div className="sticker-picker">{journalStickers.map(({ name, png }) =>
      <button type="button" disabled={busy} key={name} onClick={() => add(png)}><img src={png} alt="" />{name}</button>)}</div>
    {cutouts.length > 0 && <fieldset className="collage-field"><legend>我的剪贴</legend><div className="sticker-picker">{cutouts.map((png,i) =>
      <button key={i} type="button" disabled={busy} aria-label={'添加收藏贴纸 ' + (i+1)} onClick={() => add(png)}><img src={png} alt="" /></button>)}</div></fieldset>}
    <div className="sticker-tools">
      <button className="btn btn-secondary" disabled={busy} onClick={() => onChooseMark('label')}><Icon name="type" size={16} />题签纸条…</button>
      <button className="btn btn-secondary" disabled={busy} onClick={() => onChooseMark('stamp')}><Icon name="stamp" size={16} />手账印章…</button>
    </div>
    <input ref={fileInput} type="file" accept="image/png,image/webp,image/jpeg" hidden aria-label="导入贴纸图片"
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void add(file); }} />
  </Dialog>;
}
