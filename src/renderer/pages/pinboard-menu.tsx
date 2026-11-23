import { PhotoTrim } from './pinboard-papers';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { photoStyles, pinScalePercent, type PhotoStyle, type WallPin } from '../../contracts/pinboard';
import { isStamp } from './pinboard-stationery';
import { Icon, type IconName } from '../components/icon';

const frameNames: Record<PhotoStyle,string> = { print:'拍立得白边', original:'原图', corners:'相角', postage:'邮票齿边', sketch:'手绘细框' };
const adjustments = {
  angle: { label: '旋转角度', min: -360, max: 360, step: 'any', unit: '°', reset: 0, resetLabel: '恢复水平' },
  scalePercent: { label: '缩放比例', ...pinScalePercent, step: 1, unit: '%', reset: 100, resetLabel: '恢复原大小' },
} as const;
export type DecorAction = 'editCraft' | 'editFilm' | 'appearance' | 'editMark' | 'photoStamp' | 'repeatStamp';
export type PinAdjustment = keyof typeof adjustments;

export function PinMenu({ x, y, pin, close, change, copy, saveFile, saveSticker, remove, preview, apply, toggleLock, clearCompleted, chooseFont, restoreHeight, decorate }: {
  x: number; y: number; pin: WallPin; close: () => void;
  preview: (draft: Partial<Pick<WallPin, PinAdjustment>> | null) => void;
  apply: (property: PinAdjustment, value: number) => Promise<void>;
  decorate: (action: DecorAction) => void;
  chooseFont: () => void; restoreHeight: () => void;
  clearCompleted?: () => void;
  toggleLock: () => void;
  change: (style: PhotoStyle) => void; copy: () => void; saveFile: () => void; saveSticker: () => void; remove: () => void;
}) {
  const sticker = pin.photoStyle === 'sticker';
  const [editing, setEditing] = useState<PinAdjustment | null>(null);
  const [draft, setDraft] = useState('');
  const settings = editing && adjustments[editing];
  function edit(property: PinAdjustment) {
    setDraft(String(pin[property]));
    setEditing(property);
  }
  function isValid(text: string) {
    const value = Number(text);
    return settings && text.trim() !== '' && value >= settings.min && value <= settings.max &&
      (settings.step === 'any' || Number.isInteger(value));
  }
  function update(text: string) {
    setDraft(text);
    preview(editing && isValid(text) ? { [editing]: Number(text) } : null);
  }
  const photo = !!pin.preview && !sticker;
  const sections: MenuSection[] = photo ? [{label:'照片外观',icon:'palette',items:<>
    <div className="wall-frame-picks" role="group" aria-label="照片相框">
      {photoStyles.map(option => <button type="button" role="menuitemradio" key={option} aria-label={frameNames[option]} aria-checked={pin.photoStyle === option}
        onClick={() => { close(); change(option); }}>
        <i className="wall-frame-thumb" aria-hidden><i className="wall-photo" data-photo-style={option}>
          <img className="wall-image" alt="" src={pin.preview!} draggable={false}/><PhotoTrim style={option}/>
        </i></i>{option === 'print' ? '拍立得' : frameNames[option]}
      </button>)}
    </div>
    <hr/>
    <button role="menuitem" onClick={() => { close(); decorate('appearance'); }}><Icon name="sticker" size={14}/>照片印刷与胶带…</button>
    <button role="menuitem" onClick={() => { close(); decorate('photoStamp'); }}><Icon name="stamp" size={14}/>照片印章…</button>
  </>}] : [];
  const pinActions = <>
    <div className="wall-menu-group">
      <button type="button" role="menuitem" disabled={pin.locked} onClick={() => edit('angle')}><Icon name="rotate" size={14}/>旋转角度…</button>
      {!pin.panel && <button type="button" role="menuitem" disabled={pin.locked} onClick={() => edit('scalePercent')}><Icon name="resize" size={14}/>缩放比例…</button>}
      <button type="button" role="menuitem" title={pin.locked ? '允许移动和旋转' : '固定位置、角度和大小'} onClick={() => { toggleLock(); close(); }}>
        <Icon name={pin.locked ? 'unlock' : 'lock'} size={14}/>{pin.locked ? '解锁' : '锁定'}</button>
    </div>
    <hr/>
    <button type="button" className="wall-menu-remove" role="menuitem" onClick={() => { close(); remove(); }}><Icon name="trash" size={14}/>{pin.markStyle ? (isStamp(pin.markStyle) ? '移除印章' : '移除题签') : sticker ? '移除贴纸' : pin.collage?.kind === 'drawing' ? '移除涂鸦' : photo ? '移除照片' : pin.fileName ? '移除文件' : pin.panel ? '移除面板' : '移除便利贴'}</button>
  </>;
  return <WallPopover x={x} y={y} close={close} editing={editing} sections={sections} footer={pinActions}
    label={settings ? settings.label : sticker ? '手账贴纸' : photo ? '照片' : '便利贴'}>
    {editing && settings ? <form className="pin-adjustment-form" onSubmit={async event => {
      event.preventDefault();
      if (isValid(draft)) { await apply(editing, Number(draft)); close(); }
    }}>
      <label>{settings.label} <input className="input" aria-label={settings.label} type="number" step={settings.step} min={settings.min} max={settings.max}
        value={draft} onChange={event => update(event.target.value)} /> {settings.unit}</label>
      <input type="range" min={settings.min} max={settings.max} step="1" value={isValid(draft) ? Number(draft) : pin[editing]}
        aria-label={'预览' + settings.label} onChange={event => update(event.target.value)} />
      <div><button type="button" onClick={() => update(String(settings.reset))}>{settings.resetLabel}</button>
        <button type="submit" disabled={!isValid(draft)}>应用</button></div>
    </form> : <>
    <div className="wall-menu-group">
      {!pin.panel && !pin.collage && (!pin.fileName || pin.preview) && <button type="button" role="menuitem" onClick={() => { close(); copy(); }}><Icon name="copy" size={14}/>{pin.preview ? '复制图片' : '复制文字'}</button>}
      {sticker && <button type="button" role="menuitem" onClick={() => { close(); saveSticker(); }}><Icon name="sticker" size={14}/>保存到贴纸库</button>}
      {pin.fileName && <button type="button" role="menuitem" onClick={() => { close(); saveFile(); }}><Icon name="download" size={14}/>保存原文件…</button>}
    </div>
    <div className="wall-menu-group">
    {(pin.collage?.kind === 'backing' || pin.collage?.kind === 'washi') && <button type="button" role="menuitem" onClick={()=>{close();decorate('editCraft');}}>
      <Icon name="palette" size={14}/>{pin.collage.kind === 'backing'?'底纸材质…':'胶带花色…'}</button>}
    {pin.collage?.kind === 'film' && <button type="button" role="menuitem" onClick={() => { close(); decorate('editFilm'); }}><Icon name="pencil" size={14} />编辑胶片条…</button>}
    {pin.markStyle && <button type="button" role="menuitem" onClick={() => { close(); decorate('editMark'); }}><Icon name="pencil" size={14} />{isStamp(pin.markStyle) ? '编辑印章…' : '编辑题签…'}</button>}
    {isStamp(pin.markStyle) && <button type="button" role="menuitem" onClick={() => { close(); decorate('repeatStamp'); }}><Icon name="stamp" size={14} />再盖一枚</button>}
    {!pin.markStyle && pin.text !== null && <button type="button" role="menuitem" onClick={() => { close(); decorate('appearance'); }}><Icon name="sticker" size={14}/>纸张与胶带…</button>}
    {pin.panel?.type === 'today-tasks' && <button type="button" role="menuitem" onClick={() => { close(); chooseFont(); }}><Icon name="type" size={14} />待办贴字体与字号…</button>}
    {pin.text !== null && !isStamp(pin.markStyle) && <button type="button" role="menuitem" onClick={() => { close(); chooseFont(); }}><Icon name="type" size={14} />文字贴字体…</button>}
    {pin.panel?.type === 'today-tasks' && pin.height !== null && <button type="button" role="menuitem" disabled={pin.locked} onClick={() => { close(); restoreHeight(); }}><Icon name="resize" size={14} />恢复自动高度</button>}
    {clearCompleted && <button type="button" role="menuitem" onClick={() => { close(); clearCompleted(); }}><Icon name="listChecks" size={14} />清除全部已完成项</button>}
    </div></>}
  </WallPopover>;
}

type MenuSection = {label:string;icon:IconName;items:ReactNode};

export function WallPopover({ x, y, label, close, editing, trigger, children, sections, footer }: {
  sections?:MenuSection[]; footer?:ReactNode;
  x: number; y: number; label: string; close: () => void; editing?: PinAdjustment | null; trigger?: HTMLElement | null; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const child = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const focusChild = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const section = !editing && sections?.find(item => item.label === folder);

  function openFolder(button: HTMLButtonElement, focus: boolean) {
    window.clearTimeout(closeTimer.current);
    anchor.current = button;
    if (button.dataset.folder === folder && focus) child.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    focusChild.current = focus;
    setFolder(button.dataset.folder!);
  }
  function closeFolder() {
    window.clearTimeout(closeTimer.current);
    setFolder(null);
    anchor.current?.focus({ preventScroll: true });
  }
  const clamp = (position: number, extent: number, viewport: number) => Math.max(4, Math.min(position, viewport - extent - 4));
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.showPopover();
    function position() {
      menu.style.left = clamp(x, menu.offsetWidth, window.innerWidth) + 'px';
      menu.style.top = clamp(y, menu.offsetHeight, window.innerHeight) + 'px';
    }
    position();
    if (editing) menu.querySelector('input')?.select();
    else menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [x, y, editing]);

  useLayoutEffect(() => {
    const menu = child.current, button = anchor.current, parent = ref.current;
    if (!menu || !button || !parent) return;
    menu.showPopover();
    function position() {
      const rect = parent!.getBoundingClientRect(), row = button!.getBoundingClientRect();
      const right = rect.right - 1, left = rect.left - menu!.offsetWidth + 1;
      menu!.style.left = clamp(right + menu!.offsetWidth <= window.innerWidth - 4 ? right : left, menu!.offsetWidth, window.innerWidth) + 'px';
      menu!.style.top = clamp(row.top - 4, menu!.offsetHeight, window.innerHeight) + 'px';
    }
    position();
    if (focusChild.current) menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    parent.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      parent.removeEventListener('scroll', position);
    };
  }, [folder, editing]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node) && !trigger?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    return () => {
      window.clearTimeout(closeTimer.current);
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [close, trigger]);

  return <div ref={ref} popover="manual" className="photo-menu" role={editing ? 'dialog' : 'menu'} aria-label={label}
    onPointerOver={event => {
      if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>('button');
      if (!button || (event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) return;
      window.clearTimeout(closeTimer.current);
      if (child.current?.contains(button)) return;
      if (button.dataset.folder) openFolder(button, false);
      else if (folder) closeTimer.current = window.setTimeout(() => setFolder(null), 180);
    }}
    onKeyDown={event => {
      if (section && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
        event.preventDefault(); event.stopPropagation(); closeFolder(); return;
      }
      if (event.key === 'ArrowRight' && event.target instanceof HTMLButtonElement && event.target.dataset.folder) {
        event.preventDefault(); openFolder(event.target, true); return;
      }
      if (event.key === 'Escape' || (!editing && event.key === 'Tab')) { event.stopPropagation(); trigger?.focus(); close(); return; }
      if (editing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
      const menu = (event.target as HTMLElement).closest('[role="menu"]');
      const buttons = [...menu!.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(b => b.closest('[role="menu"]') === menu);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      event.preventDefault();
      const next = buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
      if (menu === ref.current && next !== anchor.current) setFolder(null);
      next?.focus();
    }}>
    {children}
    {!editing && <>
      {!!sections?.length && <div className="wall-menu-group">{sections.map(item =>
        <button type="button" role="menuitem" key={item.label} aria-haspopup="menu" aria-expanded={folder === item.label} data-folder={item.label}
          onClick={event => openFolder(event.currentTarget, true)}>
          <Icon name={item.icon} size={14}/>{item.label}<Icon className="wall-menu-chevron" name="chevronRight" size={12}/>
        </button>)}</div>}
      {footer}
      {section && <div ref={child} className="photo-menu wall-submenu" popover="manual" role="menu" aria-label={section.label}
        onPointerEnter={() => window.clearTimeout(closeTimer.current)}>{section.items}</div>}
    </>}
  </div>;
}
