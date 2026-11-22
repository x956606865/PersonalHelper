import { CraftDialog, initialCraft } from './pinboard-crafts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Navigate } from '../app';
import { WallPanelDialog } from './pinboard-panels';
import { NameDialog } from './todo';
import { PinboardNotes } from './pinboard-notes';
import { TaskFontDialog } from './pinboard-task-fonts';
import { FontDialog, noteFontFamily, readDefaultFont, defaultFontKey } from './pinboard-fonts';
import { FilmDialog, ColorDialog } from './pinboard-collage';
import { PhotoPreview } from './pinboard-photo';
import { MarkDialog, StationeryDialog, isStamp, type MarkKind } from './pinboard-stationery';
import { StickerDialog } from './pinboard-stickers';
import { GenerateStickerDialog } from './pinboard-generate-sticker';
import { WallPopover, type DecorAction } from './pinboard-menu';
import { PinboardCanvas } from './pinboard-canvas';
import type { Craft, CraftRect, WallPalette, TaskTypography, PhotoStyle, PinPosition, ViewRect, Wall, WallPanel, WallPin } from '../../contracts/pinboard';
import { Icon } from '../components/icon';
import { Dialog, Spinner, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import './pinboard.css';
import './pinboard-stationery.css';
import './pinboard-collage.css';
import './pinboard-art.css';
import './pinboard-studio.css';

type WallClipboard = {
  paste(wallId: number, data?: DataTransfer | null): Promise<WallPin | null | false>;
  copy(id: number, image: boolean): Promise<void | false>;
};
export function PinboardPage({ navigate, clipboard = api.pinboard, initialWallId }: { navigate: Navigate; initialWallId?: number; clipboard?: WallClipboard }) {
  const [walls, setWalls] = useState<Wall[]>([]);
  const [selected, setSelected] = useState(() => initialWallId ?? Number(localStorage.getItem('reipanel.pinboard.active')));
  const [inboxOpen, setInboxOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    setFailed(false);
    try { setWalls(await api.pinboard.walls()); } catch { setFailed(true); }
  }
  useEffect(() => { void load(); return api.pinboard.subscribe(() => void load()); }, []);
  function select(id: number) {
    setSelected(id);
    localStorage.setItem('reipanel.pinboard.active', String(id));
  }
  if (walls.length && initialWallId === selected && !walls.some(w => w.id === selected)) {
    return <main className="page"><h1 className="page-title">找不到这面墙</h1><button className="btn btn-secondary" onClick={() => select(walls[0]!.id)}>查看其他墙</button></main>;
  }
  const active = walls.find(wall => wall.id === selected) ?? walls[0];
  if (!active) return <main className="page"><h1 className="page-title">便利贴墙</h1>
    {failed ? <button className="btn btn-secondary" onClick={load}>读取失败，重新读取</button> : <Spinner />}
  </main>;
  return <>
    <WallPage inboxOpen={inboxOpen} setInboxOpen={setInboxOpen} clipboard={clipboard} navigate={navigate} key={active.id} wallId={active.id} wallName={active.name}>
      <WallSwitcher walls={walls} active={active} onSelect={select} onCreate={() => setCreating(true)} />
    </WallPage>
    {creating && <NameDialog title="新建便利贴墙" label="墙名称" confirm="创建" onClose={() => setCreating(false)} onSubmit={async name => {
      try {
        const wall = await api.pinboard.createWall(name);
        setWalls(previous => [...previous.filter(w => w.id !== wall.id), wall]);
        select(wall.id);
        return { ok: true };
      } catch { return { ok: false }; }
    }} />}
  </>;
}

function WallSwitcher({ walls, active, onSelect, onCreate }: {
  walls: Wall[]; active: Wall; onSelect: (id: number) => void; onCreate: () => void;
}) {
  const [anchor, setAnchor] = useState<PinPosition | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return <div className="wall-switcher">
    <button ref={trigger} type="button" className="btn btn-secondary" title="切换便利贴墙" aria-label={`切换便利贴墙：${active.name}`}
      aria-haspopup="menu" aria-expanded={!!anchor} onClick={event => {
        if (anchor) { setAnchor(null); return; }
        const rect = event.currentTarget.getBoundingClientRect();
        setAnchor({ x: rect.left, y: rect.bottom + 4 });
      }}>
      <span className="ellipsis">{active.name}</span><Icon name="chevronDown" size={12} />
    </button>
    {anchor && <WallPopover {...anchor} label="切换便利贴墙" trigger={trigger.current} close={() => setAnchor(null)}>
      {walls.map(wall => <button type="button" key={wall.id} role="menuitemradio" aria-checked={wall.id === active.id}
        onClick={() => { setAnchor(null); onSelect(wall.id); }}>
        <span>{wall.id === active.id && <Icon name="check" size={14} />}</span><b className="wall-menu-name">{wall.name}</b>
      </button>)}
      <hr /><button role="menuitem" type="button" onClick={() => { setAnchor(null); onCreate(); }}><Icon name="plus" size={14} />新建便利贴墙</button>
    </WallPopover>}
  </div>;
}

function WallPage({ wallId, wallName, children, navigate, clipboard, inboxOpen, setInboxOpen }: { inboxOpen: boolean; setInboxOpen: (open: boolean) => void; clipboard: WallClipboard; wallId: number; wallName: string; navigate: Navigate; children: ReactNode }) {
  const toast = useToast();
  const [craftEditor,setCraftEditor] = useState<{initial:Craft;pin?:WallPin} | null>(null);
  const [palette,setPalette] = useState<WallPalette>(null);
  const [pins, setPins] = useState<WallPin[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [defaultFont, setDefaultFont] = useState(readDefaultFont);
  useEffect(() => {
    function syncFont(event: StorageEvent) {
      if (event.key === defaultFontKey || event.key === null) setDefaultFont(readDefaultFont());
    }
    window.addEventListener('storage', syncFont);
    return () => window.removeEventListener('storage', syncFont);
  }, []);
  const [taskFonts, setTaskFonts] = useState<{ id: number; typography: TaskTypography } | null>(null);
  const [fontTarget, setFontTarget] = useState<WallPin | 'default' | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [editingPanel, setEditingPanel] = useState<WallPin | 'new' | null>(null);
  const [photo, setPhoto] = useState<number | null>(null);
  const [filmEditor, setFilmEditor] = useState<WallPin | 'new' | null>(null);
  const [swatch, setSwatch] = useState<string | null>(null);
  const photoPoint = useRef<PinPosition | null>(null);
  function previewPhoto(id: number, source: number) {
    const pin = pins.find(p => p.id === source);
    const card = document.querySelector<HTMLElement>(`article[data-pin-id="${source}"]`);
    photoPoint.current = card && pin ? {x:(pin.x ?? card.offsetLeft) + 36, y:(pin.y ?? card.offsetTop) + card.offsetHeight + 14} : null;
    setPhoto(id);
  }
  async function storePin(id: number, pocketId: number | null) {
    try {
      await api.pinboard.setPocket(id,pocketId);
      setPins(previous => previous.map(p => p.id === id ? {...p,pocketId} : p));
    } catch { toast('error','收纳状态保存失败'); }
  }
  const [materials, setMaterials] = useState<WallPin | null>(null);
  const [markEditor, setMarkEditor] = useState<{ kind: MarkKind; pin?: WallPin } | null>(null);
  const [stickersOpen, setStickersOpen] = useState(false);
  const [generatingSticker, setGeneratingSticker] = useState(false);
  const [removing, setRemoving] = useState<WallPin | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [items,colors] = await Promise.all([api.pinboard.list(wallId),api.pinboard.palette(wallId)]);
      setPins(items);setPalette(colors);setLoaded(true);
    }
    catch { setFailed(true); }
  }, [wallId]);
  useEffect(() => {
    void load();
    return api.pinboard.subscribe(id => { if (!id || id === wallId) void load(); });
  }, [load, wallId]);

  const insertionPoint = useRef<PinPosition | null>(null);
  const addPin = useCallback(async (pin: WallPin, point: PinPosition | null) => {
    if (point) {
      try {
        const layer = await api.pinboard.move(pin.id, point);
        pin = { ...pin, ...point, layer };
      } catch { toast('error', '已添加，位置保存失败'); }
    }
    setPins(previous => [pin, ...previous.filter(p => p.id !== pin.id)]);
  }, [toast]);

  const paste = useCallback(async (point: PinPosition | null = null, data?: DataTransfer | null) => {
    try {
      const pin = await clipboard.paste(wallId, data);
      if (pin === false) return;
      if (pin) await addPin(pin, point);
      else toast('info', '剪贴板里没有可钉上的文字或图片');
    } catch { toast('error', '粘贴失败，请再试一次'); }
  }, [addPin, toast, wallId, clipboard]);

  useEffect(() => {
    if (!loaded) return;
    const onPaste = (event: ClipboardEvent) => {
      if (document.querySelector('.dialog-backdrop:not(.leaving) [role="dialog"], dialog[open]') || (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable="true"]'))) return;
      event.preventDefault();
      void paste(null, event.clipboardData);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [loaded, paste]);

  async function save() {
    if (!draft?.trim() || saving) return;
    setSaving(true);
    try {
      const pin = await api.pinboard.addText(draft, wallId);
      await addPin(pin, insertionPoint.current);
      setDraft(null);
    } catch { toast('error', '便利贴保存失败，请再试一次'); }
    finally { setSaving(false); }
  }

  async function savePanel(panel: WallPanel) {
    if (editingPanel === 'new') {
      const pin = await api.pinboard.addPanel(wallId, panel);
      await addPin(pin, insertionPoint.current);
    } else if (editingPanel) {
      await api.pinboard.updatePanel(editingPanel.id, panel);
      setPins(previous => previous.map(pin => pin.id === editingPanel.id ? { ...pin, panel } : pin));
    }
  }

  async function remove() {
    if (!removing) return;
    try {
      await api.pinboard.remove(removing.id);
      await load();
      setRemoving(null);
    } catch { toast('error', '便利贴移除失败，请再试一次'); }
  }

  async function move({ id, position }: { id: number; position: PinPosition }) {
    setPins(previous => previous.map(pin => pin.id === id ? { ...pin, ...position } : pin));
    try {
      const layer = await api.pinboard.move(id, position);
      setPins(previous => previous.map(pin => pin.id === id ? { ...pin, layer } : pin));
    } catch {
      toast('error', '便利贴位置保存失败');
      void load();
    }
  }

  async function setLock(id: number, position: PinPosition | null) {
    setPins(previous => previous.map(pin => pin.id === id ? { ...pin, ...position, locked: position !== null } : pin));
    try { await api.pinboard.setLock(id, position); }
    catch { toast('error', '便利贴锁定状态保存失败'); void load(); }
  }

  async function resizeNote(pin: WallPin, rect: ViewRect | null) {
    setPins(previous => previous.map(item => item.id === pin.id ? { ...item, ...(rect ?? { height: null }) } : item));
    try {
      if (pin.panel?.type === 'today-tasks') await api.pinboard.resizeTaskPanel(pin.id, rect);
      else if (rect) await api.pinboard.resizeText(pin.id, rect);
    } catch { toast('error', '便利贴尺寸保存失败'); void load(); }
  }

  async function reshape(pin: WallPin, rect: CraftRect) {
    setPins(previous => previous.map(p => p.id === pin.id ? {...p,...rect} : p));
    try { await api.pinboard.reshapeCraft(pin.id,rect); }
    catch { toast('error','拼贴尺寸保存失败'); void load(); }
  }

  async function adjust(id: number, property: 'angle' | 'scalePercent', value: number) {
    try {
      if (property === 'angle') await api.pinboard.setAngle(id, value);
      else await api.pinboard.setScalePercent(id, value);
      setPins(previous => previous.map(pin => pin.id === id ? { ...pin, [property]: value } : pin));
    } catch { toast('error', property === 'angle' ? '旋转角度保存失败' : '缩放比例保存失败'); }
  }

  async function changePhotoStyle(id: number, photoStyle: PhotoStyle) {
    try {
      await api.pinboard.setPhotoStyle(id, photoStyle);
      setPins(previous => previous.map(pin => pin.id === id ? { ...pin, photoStyle } : pin));
    } catch { toast('error', '照片样式保存失败'); }
  }

  async function decorate(action: DecorAction, pin: WallPin, position: PinPosition) {
    if (action === 'editCraft' && (pin.collage?.kind === 'backing' || pin.collage?.kind === 'washi')) {setCraftEditor({initial:pin.collage,pin});return;}
    if (action === 'editFilm') { setFilmEditor(pin); return; }
    if (action === 'appearance') { setMaterials(pin); return; }
    if (action === 'repeatStamp' && pin.markStyle && pin.text) {
      try {
        const copy = await api.pinboard.addMark(wallId, { style: pin.markStyle, text: pin.text });
        if (pin.stationery.inkColor) {
          copy.stationery = {...copy.stationery, inkColor:pin.stationery.inkColor};
          await api.pinboard.setStationery(copy.id,copy.stationery);
        }
        await addPin(copy, { x: position.x + 20, y: position.y + 40 });
      } catch { toast('error', '印章添加失败'); }
      return;
    }
    setMarkEditor({ kind: action === 'photoStamp' || isStamp(pin.markStyle) ? 'stamp' : 'label', pin });
  }

  async function copy(pin: WallPin) {
    try { if (await clipboard.copy(pin.id, !!pin.preview) !== false) toast('success', pin.preview ? '图片已复制' : '文字已复制'); }
    catch { toast('error', '复制失败，请再试一次'); }
  }
  async function placeSticker(png:string) {
    const pin = await api.pinboard.addSticker(wallId,png);
    await addPin(pin,insertionPoint.current);
  }

  const visiblePins = taskFonts ? pins.map(pin => pin.id === taskFonts.id && pin.panel?.type === 'today-tasks'
    ? { ...pin, panel: { ...pin.panel, typography: taskFonts.typography } } : pin) : pins;
  return <main className="page pin-wall" aria-label="便利贴墙">
    <PinboardCanvas inboxOpen={inboxOpen} setInboxOpen={setInboxOpen} onPlaced={load} palette={palette} setPalette={setPalette} wallName={wallName} onImported={pin => void addPin(pin,null)} onChooseFont={() => setFontTarget('default')} pins={pins} wallId={wallId} switcher={children} loaded={loaded} onAdd={(kind, point) => {
      insertionPoint.current = point;
      if (kind === 'text') setDraft('');
      else if (kind === 'paste') void paste(point);
      else if (kind === 'backing' || kind === 'washi') setCraftEditor({initial:initialCraft(kind)});
      else if (kind === 'film') setFilmEditor('new');
      else if (kind === 'pocket') void api.pinboard.addCollage(wallId,{kind:'pocket'}).then(pin => addPin(pin,point)).catch(() => toast('error','收纳袋添加失败'));
      else if (kind === 'panel') setEditingPanel('new');
      else if (kind === 'generateSticker') setGeneratingSticker(true);
      else setStickersOpen(true);
    }}>
      {failed ? <div className="wall-empty">读取便利贴失败<button className="btn btn-secondary" onClick={load}>重新读取</button></div>
        : !loaded ? <Spinner /> : !pins.length ? <div className="wall-empty"><Icon name="pin" size={40} /><p>拖入文件，或右键空白处添加。</p></div> :
        <PinboardNotes onReshape={reshape} onDecorate={decorate} defaultFont={defaultFont} onChooseFont={pin => {
          if (pin.panel?.type === 'today-tasks') setTaskFonts({ id: pin.id, typography: pin.panel.typography ?? {} });
          else setFontTarget(pin);
        }} onPreviewPhoto={previewPhoto} onPick={setSwatch} onPocket={storePin} onResizeNote={resizeNote} onSetLock={setLock} onAdjust={adjust} onPhotoStyle={changePhotoStyle} navigate={navigate} onEditPanel={setEditingPanel} pins={visiblePins} onCopy={copy} onRemove={setRemoving} onMove={move} />}
    </PinboardCanvas>
    {craftEditor && <CraftDialog initial={craftEditor.initial} editing={!!craftEditor.pin} close={()=>setCraftEditor(null)} save={async craft=>{
      if (craftEditor.pin) {
        const id=craftEditor.pin.id;
        await api.pinboard.editCraft(id,craft);
        setPins(previous=>previous.map(pin=>pin.id===id?{...pin,collage:craft}:pin));
      } else await addPin(await api.pinboard.addCollage(wallId,craft),insertionPoint.current);
    }}/>}
    {taskFonts && <TaskFontDialog pinId={taskFonts.id} value={taskFonts.typography} change={typography => setTaskFonts({ id: taskFonts.id, typography })}
      close={() => setTaskFonts(null)} save={async () => {
        const panel: WallPanel = { type: 'today-tasks', typography: taskFonts.typography };
        await api.pinboard.updatePanel(taskFonts.id, panel);
        setPins(previous => previous.map(pin => pin.id === taskFonts.id ? { ...pin, panel } : pin));
        setTaskFonts(null);
      }} />}
    {fontTarget && <FontDialog pin={fontTarget === 'default' ? undefined : fontTarget} defaultFont={fontTarget !== 'default' && fontTarget.markStyle === 'embossed' ? 'mono' : defaultFont}
      onClose={() => setFontTarget(null)} onSave={async font => {
        if (fontTarget === 'default') {
          if (!font) return;
          localStorage.setItem(defaultFontKey, font);
          setDefaultFont(font);
        } else {
          await api.pinboard.setTextFont(fontTarget.id, font);
          setPins(previous => previous.map(pin => pin.id === fontTarget.id ? { ...pin, textFont: font } : pin));
        }
      }} />}
    {photo !== null && <PhotoPreview id={photo} close={() => setPhoto(null)}
      onCut={async (png,collect) => addPin(await api.pinboard.addCutout(wallId,{png,collect}), photoPoint.current)}
      onPalette={async colors => addPin(await api.pinboard.addCollage(wallId,{kind:'palette',colors}),photoPoint.current)} />}
    {filmEditor && <FilmDialog pins={pins} initial={filmEditor !== 'new' && filmEditor.collage?.kind === 'film' ? filmEditor.collage : undefined}
      close={() => setFilmEditor(null)} save={async film => {
        if (filmEditor === 'new') await addPin(await api.pinboard.addCollage(wallId,film),insertionPoint.current);
        else {
          await api.pinboard.editFilm(filmEditor.id,film);
          setPins(previous => previous.map(pin => pin.id === filmEditor.id ? {...pin,collage:film} : pin));
        }
      }} />}
    {swatch && <ColorDialog color={swatch} pins={pins} close={() => setSwatch(null)} apply={async (target,slot) => {
      const stationery = {...target.stationery,[slot]:swatch};
      await api.pinboard.setStationery(target.id,stationery);
      setPins(previous => previous.map(p => p.id === target.id ? {...p,stationery} : p));
    }} />}
    {materials && <StationeryDialog palette={palette} pin={materials} defaultFont={defaultFont} close={() => setMaterials(null)} save={async stationery => {
      await api.pinboard.setStationery(materials.id, stationery);
      setPins(previous => previous.map(pin => pin.id === materials.id ? { ...pin, stationery } : pin));
    }} />}
    {markEditor && <MarkDialog kind={markEditor.kind} photo={!!markEditor.pin?.preview} font={defaultFont} textFont={markEditor.pin?.textFont}
      initial={markEditor.pin?.markStyle ? { style: markEditor.pin.markStyle, text: markEditor.pin.text! } : markEditor.pin?.photoStamp ?? undefined}
      close={() => setMarkEditor(null)} save={async mark => {
        const edited = markEditor.pin;
        if (edited?.preview) {
          if (mark && mark.style !== 'date' && mark.style !== 'phrase') throw new Error('请选择印章');
          await api.pinboard.setPhotoStamp(edited.id, mark);
          setPins(previous => previous.map(pin => pin.id === edited.id ? { ...pin, photoStamp: mark } : pin));
        } else if (edited && mark) {
          await api.pinboard.updateMark(edited.id, mark);
          setPins(previous => previous.map(pin => pin.id === edited.id ? { ...pin, markStyle: mark.style, text: mark.text } : pin));
        } else if (mark) {
          await addPin(await api.pinboard.addMark(wallId, mark), insertionPoint.current);
        }
      }} />}
    {stickersOpen && <StickerDialog onChooseMark={kind => { setStickersOpen(false); setMarkEditor({ kind }); }} onClose={() => setStickersOpen(false)} onAdd={placeSticker} />}
    {generatingSticker && <GenerateStickerDialog onClose={() => setGeneratingSticker(false)} onAdd={placeSticker}
      onBind={() => navigate({page:'settings',section:'ai'})}/>}
    {editingPanel && <WallPanelDialog initial={editingPanel === 'new' ? undefined : editingPanel.panel ?? undefined}
      onSave={savePanel} onClose={() => setEditingPanel(null)} />}
    {draft !== null && <Dialog title="写便利贴" onClose={() => { if (!saving) setDraft(null); }} footer={<>
      <button className="btn btn-secondary" disabled={saving} onClick={() => setDraft(null)}>取消</button>
      <button className="btn btn-primary" disabled={!draft.trim() || saving} onClick={save}>钉上</button>
    </>}><textarea className="textarea" style={{ fontFamily: noteFontFamily(defaultFont) }} aria-label="便利贴内容" placeholder="写点什么…" value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /></Dialog>}
    {removing && <Dialog title={removing.markStyle ? (isStamp(removing.markStyle) ? '移除这枚印章？' : '移除这张题签？') : removing.panel ? "移除这张面板？" : removing.photoStyle === 'sticker' ? "移除这张贴纸？" : removing.preview ? "移除这张照片？" : "移除这张便利贴？"} onClose={() => setRemoving(null)} footer={<>
      <button className="btn btn-secondary" onClick={() => setRemoving(null)}>取消</button>
      <button className="btn btn-danger" onClick={remove}>移除</button>
    </>} />}
  </main>;
}
