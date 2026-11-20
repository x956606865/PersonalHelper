import { useRef, useState } from 'react';
import { wallBackgroundPresets, type WallBackground, type WallBackgroundPreset } from '../../contracts/pinboard';
import { Icon } from '../components/icon';
import { Dialog, useToast } from '../components/ui';

const presetNames: Record<WallBackgroundPreset, string> = { dots: '点阵', felt: '鼠尾草毛毡', 'felt-yellow': '麦黄毛毡' };

async function wallpaperFromFile(file: File): Promise<WallBackground> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.88) as WallBackground;
  } finally { bitmap.close(); }
}

export function BackgroundDialog({ initial, onSave, onClose }: {
  initial: WallBackground; onSave: (value: WallBackground) => Promise<void>; onClose: () => void;
}) {
  const [choice, setChoice] = useState(initial);
  const [custom, setCustom] = useState(initial.startsWith('data:') ? initial : undefined);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();

  async function importFile(file?: File) {
    if (!file) return;
    setBusy(true);
    try {
      const value = await wallpaperFromFile(file);
      setCustom(value);
      setChoice(value);
    } catch { toast('error', '无法读取这张图片，请选择 PNG、JPEG 或 WebP 文件'); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true);
    try { await onSave(choice); onClose(); }
    catch { toast('error', '墙面背景保存失败'); setBusy(false); }
  }

  return <Dialog title="墙面背景" onClose={() => { if (!busy) onClose(); }} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={onClose}>取消</button>
    <button className="btn btn-primary" disabled={busy} onClick={save}>应用</button>
  </>}>
    <div className="wall-swatches">
      {wallBackgroundPresets.map(value => <button type="button" key={value} disabled={busy} aria-pressed={choice === value} onClick={() => setChoice(value)}>
        <span className={'wall-sample sample-' + value} />{presetNames[value]}
      </button>)}
      <button type="button" disabled={busy} aria-pressed={!!custom && choice === custom} onClick={() => custom ? setChoice(custom) : fileInput.current?.click()}>
        <span className="wall-sample sample-custom" style={custom ? { backgroundImage: `url("${custom}")` } : undefined}>{!custom && <Icon name="image" size={20} />}</span>自选图片
      </button>
    </div>
    <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="背景图片" hidden
      onChange={event => { void importFile(event.target.files?.[0]); event.target.value = ''; }} />
    {custom && choice === custom && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>更换图片</button>}
  </Dialog>;
}
