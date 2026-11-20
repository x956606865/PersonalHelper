import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PhotoStyle, WallPin } from '../../contracts/pinboard';
import { Icon } from '../components/icon';

export function PinMenu({ x, y, pin, close, change, copy, remove, preview, rotate, toggleLock }: {
  x: number; y: number; pin: WallPin; preview: (angle: number | null) => void; rotate: (angle: number) => Promise<void>; close: () => void;
  toggleLock: () => void;
  change: (style: PhotoStyle) => void; copy: () => void; remove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(pin.angle));
  const angle = Number(draft);
  const valid = draft.trim() !== '' && Number.isFinite(angle) && Math.abs(angle) <= 360;
  function update(text: string) {
    setDraft(text);
    const value = Number(text);
    preview(text.trim() && Number.isFinite(value) && Math.abs(value) <= 360 ? value : null);
  }
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.showPopover();
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4)) + 'px';
    if (editing) { menu.querySelector('input')?.select(); }
    else menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [x, y, editing]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [close]);

  return <div ref={ref} popover="manual" className="photo-menu" role={editing ? 'dialog' : 'menu'} aria-label={editing ? '旋转角度' : pin.preview ? '照片' : '便利贴'}
    onKeyDown={event => {
      if (event.key === 'Escape' || (!editing && event.key === 'Tab')) { close(); return; }
      if (editing) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
    {editing ? <form className="pin-angle-form" onSubmit={async event => {
      event.preventDefault();
      if (valid) { await rotate(angle); close(); }
    }}>
      <label>旋转角度 <input className="input" aria-label="旋转角度" type="number" step="any" min="-360" max="360"
        value={draft} onChange={event => update(event.target.value)} /> °</label>
      <input type="range" min="-360" max="360" step="1" value={valid ? angle : pin.angle}
        aria-label="预览旋转角度" onChange={event => update(event.target.value)} />
      <div><button type="button" onClick={() => update('0')}>恢复水平</button>
        <button type="submit" disabled={!valid}>应用</button></div>
    </form> : <>
    {pin.preview && (['print', 'original'] as const).map(option => <button type="button" role="menuitemradio" key={option}
      aria-checked={pin.photoStyle === option} onClick={() => { close(); change(option); }}>
      <span>{pin.photoStyle === option && <Icon name="check" size={14} />}</span>{option === 'print' ? '拍立得白边' : '原图'}
    </button>)}
    {pin.preview && <hr />}
    <button type="button" role="menuitem" disabled={pin.locked} onClick={() => setEditing(true)}><Icon name="rotate" size={14} />旋转角度…</button>
    <button type="button" role="menuitem" onClick={() => { toggleLock(); close(); }}>
      <Icon name={pin.locked ? 'unlock' : 'lock'} size={14} />{pin.locked ? '解锁' : '锁定位置和角度'}
    </button>
    {!pin.panel && <button type="button" role="menuitem" onClick={() => { close(); copy(); }}><Icon name="copy" size={14} />{pin.preview ? '复制图片' : '复制文字'}</button>}
    <button type="button" role="menuitem" onClick={() => { close(); remove(); }}><Icon name="trash" size={14} />{pin.preview ? '移除照片' : pin.panel ? '移除面板' : '移除便利贴'}</button></>}
  </div>;
}
