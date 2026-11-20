import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Navigate } from '../app';
import { WallPanelDialog } from './pinboard-panels';
import { NameDialog } from './todo';
import { PinboardNotes } from './pinboard-notes';
import { PinboardCanvas } from './pinboard-canvas';
import type { PhotoStyle, PinPosition, Wall, WallPanel, WallPin } from '../../contracts/pinboard';
import { Icon } from '../components/icon';
import { Dialog, Spinner, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import './pinboard.css';

export function PinboardPage({ navigate }: { navigate: Navigate }) {
  const [walls, setWalls] = useState<Wall[]>([]);
  const [selected, setSelected] = useState(() => Number(localStorage.getItem('reipanel.pinboard.active')));
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    setFailed(false);
    try { setWalls(await api.pinboard.walls()); } catch { setFailed(true); }
  }
  useEffect(() => { void load(); }, []);
  function select(id: number) {
    setSelected(id);
    localStorage.setItem('reipanel.pinboard.active', String(id));
  }
  const active = walls.find(wall => wall.id === selected) ?? walls[0];
  if (!active) return <main className="page"><h1 className="page-title">便利贴墙</h1>
    {failed ? <button className="btn btn-secondary" onClick={load}>读取失败，重新读取</button> : <Spinner />}
  </main>;
  return <>
    <WallPage navigate={navigate} key={active.id} wallId={active.id}>
      <div className="page-tabs dash-tabs wall-tabs" role="tablist" aria-label="便利贴墙">
        {walls.map(wall => <button type="button" role="tab" key={wall.id} title={wall.name} aria-selected={wall.id === active.id}
          onClick={() => select(wall.id)}><span className="ellipsis dash-tab-name">{wall.name}</span></button>)}
        <button type="button" className="dash-tab-add" aria-label="新建便利贴墙" title="新建便利贴墙" onClick={() => setCreating(true)}><Icon name="plus" size={14} /></button>
      </div>
    </WallPage>
    {creating && <NameDialog title="新建便利贴墙" label="墙名称" confirm="创建" onClose={() => setCreating(false)} onSubmit={async name => {
      try {
        const wall = await api.pinboard.createWall(name);
        setWalls(previous => [...previous, wall]);
        select(wall.id);
        return { ok: true };
      } catch { return { ok: false }; }
    }} />}
  </>;
}

function WallPage({ wallId, children, navigate }: { wallId: number; navigate: Navigate; children: ReactNode }) {
  const toast = useToast();
  const [pins, setPins] = useState<WallPin[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [editingPanel, setEditingPanel] = useState<WallPin | 'new' | null>(null);
  const [removing, setRemoving] = useState<WallPin | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try { setPins(await api.pinboard.list(wallId)); setLoaded(true); }
    catch { setFailed(true); }
  }, [wallId]);
  useEffect(() => { void load(); }, [load]);

  const paste = useCallback(async () => {
    try {
      const pin = await api.pinboard.paste(wallId);
      if (pin) setPins(previous => [pin, ...previous]);
      else toast('info', '剪贴板里没有可钉上的文字或图片');
    } catch { toast('error', '粘贴失败，请再试一次'); }
  }, [toast, wallId]);

  useEffect(() => {
    if (!loaded) return;
    const onPaste = (event: ClipboardEvent) => {
      if (document.querySelector('.dialog-backdrop:not(.leaving) [role="dialog"]') || (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable="true"]'))) return;
      event.preventDefault();
      void paste();
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [loaded, paste]);

  async function save() {
    if (!draft?.trim() || saving) return;
    setSaving(true);
    try {
      const pin = await api.pinboard.addText(draft, wallId);
      setPins(previous => [pin, ...previous]);
      setDraft(null);
    } catch { toast('error', '便利贴保存失败，请再试一次'); }
    finally { setSaving(false); }
  }

  async function savePanel(panel: WallPanel) {
    if (editingPanel === 'new') {
      const pin = await api.pinboard.addPanel(wallId, panel);
      setPins(previous => [pin, ...previous]);
    } else if (editingPanel) {
      await api.pinboard.updatePanel(editingPanel.id, panel);
      setPins(previous => previous.map(pin => pin.id === editingPanel.id ? { ...pin, panel } : pin));
    }
  }

  async function remove() {
    if (!removing) return;
    try {
      await api.pinboard.remove(removing.id);
      setPins(previous => previous.filter(pin => pin.id !== removing.id));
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
    try {
      await api.pinboard.setLock(id, position);
      setPins(previous => previous.map(pin => pin.id === id ? { ...pin, ...position, locked: position !== null } : pin));
    } catch { toast('error', '便利贴锁定状态保存失败'); }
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

  async function copy(pin: WallPin) {
    try { await api.pinboard.copy(pin.id); toast('success', pin.preview ? '图片已复制' : '文字已复制'); }
    catch { toast('error', '复制失败，请再试一次'); }
  }

  return <main className="page pin-wall"><div className="page-inner">
    <header className="page-head"><h1 className="page-title">便利贴墙</h1>
      <div className="head-actions">
        <button className="btn btn-secondary" disabled={!loaded} onClick={() => setEditingPanel('new')}><Icon name="grid" />添加面板</button>
        <button className="btn btn-secondary" disabled={!loaded} onClick={() => setDraft('')}><Icon name="pencil" />写便利贴</button>
        <button className="btn btn-primary" disabled={!loaded} onClick={paste}><Icon name="pin" />钉上剪贴板</button>
      </div>
    </header>
    {children}
    <PinboardCanvas wallId={wallId}>
      {failed ? <div className="wall-empty">读取便利贴失败<button className="btn btn-secondary" onClick={load}>重新读取</button></div>
        : !loaded ? <Spinner /> : !pins.length ? <div className="wall-empty"><Icon name="pin" size={40} /><p>写下第一张便利贴，或按 ⌘V 钉上文字和图片。</p></div> :
        <PinboardNotes onSetLock={setLock} onAdjust={adjust} onPhotoStyle={changePhotoStyle} navigate={navigate} onEditPanel={setEditingPanel} pins={pins} onCopy={copy} onRemove={setRemoving} onMove={move} />}
    </PinboardCanvas>
  </div>
    {editingPanel && <WallPanelDialog initial={editingPanel === 'new' ? undefined : editingPanel.panel ?? undefined}
      onSave={savePanel} onClose={() => setEditingPanel(null)} />}
    {draft !== null && <Dialog title="写便利贴" onClose={() => { if (!saving) setDraft(null); }} footer={<>
      <button className="btn btn-secondary" disabled={saving} onClick={() => setDraft(null)}>取消</button>
      <button className="btn btn-primary" disabled={!draft.trim() || saving} onClick={save}>钉上</button>
    </>}><textarea className="textarea" aria-label="便利贴内容" placeholder="写点什么…" value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /></Dialog>}
    {removing && <Dialog title={removing.panel ? "移除这张面板？" : removing.preview ? "移除这张照片？" : "移除这张便利贴？"} onClose={() => setRemoving(null)} footer={<>
      <button className="btn btn-secondary" onClick={() => setRemoving(null)}>取消</button>
      <button className="btn btn-danger" onClick={remove}>移除</button>
    </>} />}
  </main>;
}
