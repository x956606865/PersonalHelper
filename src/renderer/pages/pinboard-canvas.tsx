import { PinboardInbox, inboxDragType } from './pinboard-inbox';
import { PrintPalette } from './pinboard-print';
import { DrawingEditor } from './pinboard-drawing';
import { ThemePicker, paletteStyle } from './pinboard-theme';
import { ATTACHMENT_MAX_BYTES } from '../../contracts/task-notes';
import { PhoneShare } from './pinboard-phone';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { PinPosition, WallBackground, WallPalette, WallPin } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import { PinboardMinimap } from './pinboard-minimap';
import { WallLinks } from './pinboard-links';
import { WallPopover } from './pinboard-menu';
import { BackgroundDialog } from './pinboard-background';
import { Icon } from '../components/icon';

import { useWallViewport, origin, minScale, maxScale } from './use-wall-viewport';

const creationActions = [
  { kind: 'text', group: 'quick', label: '写便利贴', icon: 'pencil' },
  { kind: 'paste', group: 'quick', label: '钉上剪贴板', icon: 'pin' },
  { kind: 'generateSticker', group:'quick', label:'生成贴纸', icon:'sticker' },
  { kind: 'sticker', group: 'craft', label: '手账贴纸', icon: 'sticker' },
  { kind: 'backing', group: 'craft', label: '拼贴底纸…', icon: 'grid' },
  { kind: 'washi', group: 'craft', label: '自由胶带…', icon: 'sticker' },
  { kind: 'film', group: 'craft', label: '制作胶片条…', icon: 'image' },
  { kind: 'pocket', group: 'craft', label: '添加收纳袋', icon: 'sticker' },
  { kind: 'panel', group: 'panel', label: '添加面板', icon: 'grid' },
] as const;

export function PinboardCanvas({ wallId, wallName, palette, setPalette, onImported, pins, children, switcher, loaded, onAdd, onChooseFont, inboxOpen, setInboxOpen, onPlaced }: {
  inboxOpen: boolean; setInboxOpen: (open: boolean) => void;
  onPlaced: () => Promise<void>;
  palette:WallPalette; setPalette:(value:WallPalette)=>void;
  wallId: number; wallName: string; onImported: (pin: WallPin) => void; pins: WallPin[]; children: ReactNode; switcher: ReactNode; loaded: boolean;
  onChooseFont: () => void;
  onAdd: (kind: typeof creationActions[number]['kind'], point: PinPosition) => void;
}) {
  const [background, setBackground] = useState<WallBackground>('dots');
  const [trial, setTrial] = useState<WallPalette | undefined>();
  const [drawing, setDrawing] = useState(false);
  const activePalette = trial === undefined ? palette : trial;
  const [choosing, setChoosing] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let active = true;
    const load = () => api.pinboard.background(wallId).then(bg => {
      if (active) setBackground(bg);
    },
      () => { if (active) toast('error', '墙面背景读取失败'); });
    void load();
    const unsubscribe = api.pinboard.subscribe(id => { if (!id || id === wallId) void load(); });
    return () => { active = false; unsubscribe(); };
  }, [wallId, toast]);
  const world = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; point: PinPosition } | null>(null);
  const dismissMenu = useCallback(() => setMenu(null), []);
  const {view, setView, viewport, dragging, gestures, zoomBy} = useWallViewport(wallId, dismissMenu);
  function startDrawing() { setMenu(null); setTrial(undefined); setDrawing(true); }
  const [sharing,setSharing] = useState(false);
  const [dragFiles,setDragFiles] = useState(false);
  const [uploading,setUploading] = useState(0);
  const filePicker = useRef<HTMLInputElement>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const pickerPoint = useRef<PinPosition | null>(null);

  async function importFiles(files: File[], at: PinPosition | null) {
    if (!files.length) return;
    setUploading(n => n + files.length);
    let imported = 0;
    for (const file of files) {
      try {
        const position = at && {x:at.x + imported * 24, y:at.y + imported * 24};
        const source = position && await api.shelf?.source(file);
        if (source && position) {
          await api.pinboard.placeInbox(source, wallId, position);
          await onPlaced();
        } else {
          if (file.size > ATTACHMENT_MAX_BYTES) throw new Error('请先从桌面端暂存大文件，再钉到墙上');
          onImported(await api.pinboard.addFile(wallId,file.name,await file.arrayBuffer(),position));
        }
        imported++;
      } catch (error) { toast('error',file.name + '：' + (error instanceof Error ? error.message : '文件读取失败')); }
      finally { setUploading(n => n - 1); }
    }
    if (imported) toast('success','已钉上 ' + imported + ' 个文件');
  }
  function selected(input: HTMLInputElement, at: PinPosition | null) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    const surface = viewport.current!;
    const center = {x:(surface.clientWidth / 2 - view.x) / view.scale - 112,
      y:(surface.clientHeight / 2 - view.y) / view.scale - 120};
    void importFiles(files, at ?? center);
  }
  function worldPoint(x: number, y: number) {
    const el = viewport.current!;
    const rect = el.getBoundingClientRect();
    return {
      x: (x - rect.left - el.clientLeft - view.x) / view.scale,
      y: (y - rect.top - el.clientTop - view.y) / view.scale,
    };
  }
  const [inboxRevision, setInboxRevision] = useState(0);
  async function placeInbox(id: number, point: PinPosition) {
    try {
      await api.pinboard.placeInbox(id, wallId, point);
      setInboxRevision(n => n + 1);
      await onPlaced();
    } catch (error) {
      setInboxRevision(n => n + 1);
      toast('error', error instanceof Error ? error.message : '放置失败，请重试');
    }
  }
  function openMenu(x: number, y: number) { setMenu({x,y,point:worldPoint(x,y)}); }
  const [exporting, setExporting] = useState(false);
  async function exportView() {
    setExporting(true);
    try {
      // Let Chromium paint the board without its navigation overlays before capturePage.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const surface = viewport.current;
      if (!surface) return;
      const rect = surface.getBoundingClientRect();
      const x = Math.max(0, rect.left + surface.clientLeft), y = Math.max(0, rect.top + surface.clientTop);
      const width = Math.min(innerWidth, rect.left + surface.clientLeft + surface.clientWidth) - x;
      const height = Math.min(innerHeight, rect.top + surface.clientTop + surface.clientHeight) - y;
      if (await api.pinboard.exportView({ x, y, width, height })) toast('success', '当前视图已导出');
    } catch { toast('error', '视图导出失败，请重试'); }
    finally { setExporting(false); }
  }

  function creationItems(group: typeof creationActions[number]['group'], point: PinPosition) {
    return creationActions.filter(action => action.group === group && (action.kind !== 'generateSticker' || api.windowKind === 'main')).map(action =>
      <button type="button" role="menuitem" key={action.kind} disabled={!loaded} onClick={() => {
        setMenu(null); onAdd(action.kind, point);
      }}><Icon name={action.icon} size={14}/>{action.label}</button>);
  }
  const material = background.startsWith('data:') ? 'custom' : background;
  const tile = material === 'dots' ? 16 : 320;
  return <><header className="wall-toolbar">
    <h1>便利贴墙 <span>(•ᴗ•)</span></h1>
    <div className="wall-toolbar-actions">
      {creationActions.filter(action => action.group === 'quick' && (action.kind !== 'generateSticker' || api.windowKind === 'main')).map(action => <button key={action.kind} className="btn btn-xs btn-ghost" type="button"
        title={action.label} aria-label={action.label} disabled={!loaded} onClick={() => {
          const surface = viewport.current!;
          onAdd(action.kind, { x: (surface.clientWidth / 2 - view.x) / view.scale - 100,
            y: (surface.clientHeight / 2 - view.y) / view.scale - 65 });
        }}><Icon name={action.icon} size={14} /><span>{action.label}</span></button>)}
    <button className="btn btn-xs btn-ghost" aria-pressed={drawing} aria-label="手绘涂鸦" title="手绘涂鸦" onClick={startDrawing}><Icon name="brush" size={14}/><span>涂鸦</span></button>
    <button className="btn btn-xs btn-ghost wall-phone-share" aria-label="手机投放" title="手机投放" onClick={() => setSharing(true)}><Icon name="qr" size={14}/><span>手机投放</span></button>
    <button type="button" className="btn btn-xs btn-ghost" aria-label="收集箱" title="收集箱" aria-expanded={inboxOpen} onClick={() => setInboxOpen(!inboxOpen)}>
      <Icon name="inbox" size={14}/><span>收集箱</span>
    </button>
    <div className="wall-zoom" role="group" aria-label="墙面缩放">
      <button type="button" title="缩小墙面" aria-label="缩小墙面" disabled={view.scale <= minScale} onClick={() => zoomBy(0.8)}>−</button>
      <button type="button" className="pin-reset" title="复位墙面视图" aria-label="复位墙面视图" onClick={() => setView(origin)}>{Math.round(view.scale * 100)}%</button>
      <button type="button" title="放大墙面" aria-label="放大墙面" disabled={view.scale >= maxScale} onClick={() => zoomBy(1.25)}>+</button>
    </div>
    </div>
  </header><div className="wall-workspace"><section data-exporting={exporting || undefined} data-material={material} ref={viewport} tabIndex={0} className={'pin-surface' + (dragging ? ' dragging' : '')} aria-label="已钉上的便利贴"
    data-palette={activePalette ? true : undefined}
    style={{...paletteStyle(activePalette), ...(material === 'custom' ? { backgroundImage: `url("${background}")`, backgroundSize: 'cover', backgroundPosition: 'center' } :
      { backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${tile * view.scale}px ${tile * view.scale}px` })}}
    data-file-drag={dragFiles || undefined}
    onDragOver={event => {
      if (event.dataTransfer.types.includes(inboxDragType)) {
        event.preventDefault(); event.dataTransfer.dropEffect = 'move'; return;
      }
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragFiles(true);
    }}
    onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragFiles(false); }}
    onDrop={event => {
      if (event.dataTransfer.types.includes(inboxDragType)) {
        event.preventDefault();
        void placeInbox(Number(event.dataTransfer.getData(inboxDragType)), worldPoint(event.clientX, event.clientY)); return;
      }
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); setDragFiles(false);
      const files = Array.from(event.dataTransfer.items).filter(item => !item.webkitGetAsEntry?.()?.isDirectory)
        .map(item => item.getAsFile()).filter((file): file is File => !!file);
      if (event.dataTransfer.items.length && !files.length) { toast('info','请拖入文件'); return; }
      void importFiles(event.dataTransfer.items.length ? files : Array.from(event.dataTransfer.files),worldPoint(event.clientX,event.clientY));
    }}
    onContextMenu={event => {
      if (event.defaultPrevented || (event.target as Element).closest('.wall-note, .wall-switcher, .photo-menu, .pin-map, button, input, textarea')) return;
      event.preventDefault();
      openMenu(event.clientX, event.clientY);
    }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenu(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }}
    {...gestures}>
    <div ref={world} className="pin-world" style={{
      transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
      '--wall-band': pins.reduce((max,pin)=>Math.max(max,pin.layer),0)+2,
    } as CSSProperties}><PrintPalette.Provider value={activePalette}><WallLinks exporting={exporting} wallId={wallId} pinCount={pins.length}>{children}</WallLinks></PrintPalette.Provider></div>
    {switcher}
    {drawing && <DrawingEditor palette={activePalette} wallId={wallId} view={view} close={()=>setDrawing(false)} onSaved={onImported}/>}
    {trial !== undefined && <ThemePicker value={trial} pins={pins} preview={setTrial} close={()=>setTrial(undefined)} apply={async()=>{
      await api.pinboard.setPalette(wallId,trial);setPalette(trial);setTrial(undefined);
    }}/>}
    <input hidden type="file" multiple ref={filePicker} aria-label="选择要钉上的文件" onChange={e => selected(e.currentTarget,pickerPoint.current)}/>
    <input hidden type="file" accept="image/*" multiple ref={photoPicker} aria-label="从相册选照片" onChange={e => selected(e.currentTarget,null)}/>
    <input hidden type="file" accept="image/*" capture="environment" ref={camera} aria-label="拍照投放" onChange={e => selected(e.currentTarget,null)}/>
    <div className="wall-phone-actions">
      <button className="btn btn-secondary" onClick={() => camera.current?.click()}><Icon name="camera" size={16}/>拍照</button>
      <button className="btn btn-secondary" onClick={() => photoPicker.current?.click()}><Icon name="image" size={16}/>选照片</button>
    </div>
    {uploading > 0 && <span className="wall-import-status" role="status">正在钉上文件 · {uploading}</span>}
    <PinboardMinimap world={world} surface={viewport} view={view} onView={setView} />
    {menu && <WallPopover key={menu.x+','+menu.y} x={menu.x} y={menu.y} label="墙面操作" close={dismissMenu}
      sections={[
        {label:'手账素材',icon:'sticker',items:<>
          {creationItems('craft', menu.point)}
          <button type="button" role="menuitem" onClick={startDrawing}><Icon name="brush" size={14}/>手绘涂鸦</button>
        </>},
        {label:'墙面外观',icon:'palette',items:<>
          <button type="button" role="menuitem" onClick={()=>{setMenu(null);setTrial(palette);}}><Icon name="palette" size={14}/>整墙配色…</button>
          <button type="button" role="menuitem" onClick={()=>{setMenu(null);setChoosing(true);}}><Icon name="image" size={14}/>墙面背景</button>
          <button type="button" role="menuitem" onClick={()=>{setMenu(null);onChooseFont();}}><Icon name="type" size={14}/>默认文字贴字体…</button>
        </>},
      ]} footer={<><hr/><button type="button" role="menuitem" disabled={exporting} onClick={() => { setMenu(null); void exportView(); }}>
        <Icon name="download" size={14}/>导出当前视图</button></>}>
      <div className="wall-menu-group">
        {creationItems('quick',menu.point)}
        <button type="button" role="menuitem" onClick={()=>{pickerPoint.current=menu.point;setMenu(null);filePicker.current?.click();}}>
          <Icon name="paperclip" size={14}/>钉上文件…</button>
        {creationItems('panel',menu.point)}
      </div>
    </WallPopover>}
  </section>
    {inboxOpen && <PinboardInbox revision={inboxRevision} close={() => setInboxOpen(false)} place={id => {
      const rect = viewport.current!.getBoundingClientRect();
      const point = worldPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return placeInbox(id, { x: point.x - 100, y: point.y - 65 });
    }}/>}
  </div>
    {sharing && <PhoneShare wallId={wallId} wallName={wallName} close={() => setSharing(false)}/>}
    {choosing && <BackgroundDialog initial={background} onClose={() => setChoosing(false)} onSave={async value => {
      await api.pinboard.setBackground(wallId, value);
      setBackground(value);
    }} />}
  </>;
}
