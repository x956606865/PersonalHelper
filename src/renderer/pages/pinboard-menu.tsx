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

export function PinMenu({ x, y, pin, close, change, copy, saveFile, remove, preview, apply, toggleLock, clearCompleted, chooseFont, restoreHeight, decorate }: {
  x: number; y: number; pin: WallPin; close: () => void;
  preview: (draft: Partial<Pick<WallPin, PinAdjustment>> | null) => void;
  apply: (property: PinAdjustment, value: number) => Promise<void>;
  decorate: (action: DecorAction) => void;
  chooseFont: () => void; restoreHeight: () => void;
  clearCompleted?: () => void;
  toggleLock: () => void;
  change: (style: PhotoStyle) => void; copy: () => void; saveFile: () => void; remove: () => void;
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
  const [page,setPage] = useState<string | null>(null);
  const section = sections?.find(item=>item.label===page);
  const returnFocus = useRef<string | null>(null);
  function back() {
    returnFocus.current=page;
    setPage(null);
  }
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.showPopover();
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4)) + 'px';
    if (editing) { menu.querySelector('input')?.select(); }
    else {
      const previous = Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-folder]')).find(button=>button.dataset.folder===returnFocus.current);
      const first = menu.querySelector<HTMLButtonElement>('button:enabled:not([data-back])');
      (previous ?? first)?.focus({preventScroll:true});
      returnFocus.current=null;
    }
  }, [x, y, editing, page]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node) && !trigger?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [close, trigger]);

  return <div ref={ref} popover="manual" className="photo-menu" role={editing ? 'dialog' : 'menu'} aria-label={section && !editing ? section.label : label}
    onKeyDown={event => {
      if (!editing && section && (event.key==='ArrowLeft' || event.key==='Escape')) {
        event.preventDefault(); event.stopPropagation(); back(); return;
      }
      if (event.key==='ArrowRight' && event.target instanceof HTMLButtonElement && event.target.dataset.folder) {
        event.preventDefault(); setPage(event.target.dataset.folder); return;
      }
      if (event.key === 'Escape' || (!editing && event.key === 'Tab')) { event.stopPropagation(); trigger?.focus(); close(); return; }
      if (editing) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
    {editing ? children : section ? <>
      <button type="button" role="menuitem" data-back="" className="wall-menu-back" aria-label={'返回'+label} onClick={back}><Icon name="chevronLeft" size={14}/>{section.label}</button>
      <hr/>{section.items}
    </> : <>
      {children}
      {!!sections?.length && <div className="wall-menu-group">{sections.map(item=><button type="button" role="menuitem" key={item.label} aria-haspopup="menu" data-folder={item.label}
        onClick={()=>setPage(item.label)}><Icon name={item.icon} size={14}/>{item.label}<Icon className="wall-menu-chevron" name="chevronRight" size={12}/></button>)}</div>}
      {footer}
    </>}
  </div>;
}
