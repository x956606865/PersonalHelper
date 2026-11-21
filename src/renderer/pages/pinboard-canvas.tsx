import { useEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import type { PinPosition, WallBackground } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import { PinboardMinimap, type WallView } from './pinboard-minimap';
import { WallLinks } from './pinboard-links';
import { WallPopover } from './pinboard-menu';
import { BackgroundDialog } from './pinboard-background';
import { Icon } from '../components/icon';

const origin: WallView = { x: 0, y: 0, scale: 1 };
const minScale = 0.25;
const maxScale = 3;

function readView(key: string): WallView {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && v.scale >= minScale && v.scale <= maxScale) return v;
  } catch { /* First visit or unavailable preferences. */ }
  return origin;
}

const creationActions = [
  { kind: 'text', label: '写便利贴', icon: 'pencil' },
  { kind: 'paste', label: '钉上剪贴板', icon: 'pin' },
  { kind: 'sticker', label: '手账贴纸', icon: 'sticker' },
  { kind: 'film', label: '制作胶片条…', icon: 'image' },
  { kind: 'pocket', label: '添加收纳袋', icon: 'sticker' },
  { kind: 'panel', label: '添加面板', icon: 'grid' },
] as const;

export function PinboardCanvas({ wallId, pinCount, children, switcher, loaded, onAdd, onChooseFont }: {
  wallId: number; pinCount: number; children: ReactNode; switcher: ReactNode; loaded: boolean;
  onChooseFont: () => void;
  onAdd: (kind: typeof creationActions[number]['kind'], point: PinPosition) => void;
}) {
  const key = 'reipanel.pinboard.view.' + wallId;
  const [view, setView] = useState(() => readView(key));
  const [background, setBackground] = useState<WallBackground>('dots');
  const [choosing, setChoosing] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let active = true;
    api.pinboard.background(wallId).then(value => { if (active) setBackground(value); },
      () => { if (active) toast('error', '墙面背景读取失败'); });
    return () => { active = false; };
  }, [wallId, toast]);
  const viewport = useRef<HTMLElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; point: PinPosition } | null>(null);
  function openMenu(x: number, y: number) {
    const el = viewport.current!;
    const rect = el.getBoundingClientRect();
    setMenu({ x, y, point: {
      x: (x - rect.left - el.clientLeft - view.x) / view.scale,
      y: (y - rect.top - el.clientTop - view.y) / view.scale,
    } });
  }
  const [exporting, setExporting] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(view)); } catch { /* Current view still works. */ }
  }, [key, view]);
  useEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('.photo-menu, .wall-switcher, .pin-map')) return;
      const scroller = (event.target as Element).closest('.wall-text, .wall-task-list');
      if (scroller && scroller.scrollHeight > scroller.clientHeight && !event.ctrlKey && !event.metaKey) return;
      setMenu(null);
      event.preventDefault();
      const bounds = el.getBoundingClientRect();
      const x = event.clientX - bounds.left - el.clientLeft;
      const y = event.clientY - bounds.top - el.clientTop;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      setView(previous => {
        const scale = Math.min(maxScale, Math.max(minScale, previous.scale * Math.exp(-event.deltaY * unit * 0.002)));
        const ratio = scale / previous.scale;
        return { scale, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  function start(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    const target = event.target as Element;
    if (target.closest('button, .photo-menu, .pin-map') || (event.button === 0 && target.closest('.wall-note'))) return;
    if (event.button === 1) event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  }

  function move(event: PointerEvent<HTMLElement>) {
    const last = drag.current;
    if (!last || last.id !== event.pointerId) return;
    const dx = event.clientX - last.x;
    const dy = event.clientY - last.y;
    drag.current = { id: last.id, x: event.clientX, y: event.clientY };
    setView(previous => ({ ...previous, x: previous.x + dx, y: previous.y + dy }));
  }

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

  function zoomBy(factor: number) {
    const surface = viewport.current!;
    setView(current => {
      const scale = Math.max(minScale, Math.min(maxScale, current.scale * factor));
      const ratio = scale / current.scale;
      return { scale, x: surface.clientWidth / 2 * (1 - ratio) + current.x * ratio,
        y: surface.clientHeight / 2 * (1 - ratio) + current.y * ratio };
    });
  }

  const material = background.startsWith('data:') ? 'custom' : background;
  const tile = material === 'dots' ? 16 : 320;
  return <><header className="wall-toolbar">
    <h1>便利贴墙 <span>(•ᴗ•)</span></h1>
    <div className="wall-toolbar-actions">
      {creationActions.slice(0, 2).map(action => <button key={action.kind} className="btn btn-xs btn-ghost" type="button"
        title={action.label} aria-label={action.label} disabled={!loaded} onClick={() => {
          const surface = viewport.current!;
          onAdd(action.kind, { x: (surface.clientWidth / 2 - view.x) / view.scale - 100,
            y: (surface.clientHeight / 2 - view.y) / view.scale - 65 });
        }}><Icon name={action.icon} size={14} /><span>{action.label}</span></button>)}
    <div className="wall-zoom" role="group" aria-label="墙面缩放">
      <button type="button" title="缩小墙面" aria-label="缩小墙面" disabled={view.scale <= minScale} onClick={() => zoomBy(0.8)}>−</button>
      <button type="button" className="pin-reset" title="复位墙面视图" aria-label="复位墙面视图" onClick={() => setView(origin)}>{Math.round(view.scale * 100)}%</button>
      <button type="button" title="放大墙面" aria-label="放大墙面" disabled={view.scale >= maxScale} onClick={() => zoomBy(1.25)}>+</button>
    </div>
    </div>
  </header><section data-exporting={exporting || undefined} data-material={material} ref={viewport} tabIndex={0} className={'pin-surface' + (dragging ? ' dragging' : '')} aria-label="已钉上的便利贴"
    style={material === 'custom' ? { backgroundImage: `url("${background}")`, backgroundSize: 'cover', backgroundPosition: 'center' } :
      { backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${tile * view.scale}px ${tile * view.scale}px` }}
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
    onPointerDown={start} onPointerMove={move}
    onLostPointerCapture={() => { drag.current = null; setDragging(false); }}>
    <div ref={world} className="pin-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}><WallLinks wallId={wallId} pinCount={pinCount}>{children}</WallLinks></div>
    {switcher}
    <PinboardMinimap world={world} surface={viewport} view={view} onView={setView} />
    {menu && <WallPopover x={menu.x} y={menu.y} label="墙面操作" close={() => setMenu(null)}>
      {creationActions.map(action => <button type="button" role="menuitem" key={action.kind} disabled={!loaded}
        onClick={() => { setMenu(null); onAdd(action.kind, menu.point); }}><Icon name={action.icon} size={14} />{action.label}</button>)}
      <hr />
      <button type="button" role="menuitem" onClick={() => { setMenu(null); setChoosing(true); }}><Icon name="image" size={14} />墙面背景</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); onChooseFont(); }}><Icon name="type" size={14} />默认文字贴字体…</button>
      <button type="button" role="menuitem" disabled={exporting} onClick={() => { setMenu(null); void exportView(); }}><Icon name="download" size={14} />导出当前视图</button>
    </WallPopover>}
  </section>
    {choosing && <BackgroundDialog initial={background} onClose={() => setChoosing(false)} onSave={async value => {
      await api.pinboard.setBackground(wallId, value);
      setBackground(value);
    }} />}
  </>;
}
