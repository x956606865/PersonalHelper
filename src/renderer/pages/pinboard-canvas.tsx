import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PinPosition, WallBackground } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import { PinboardMinimap } from './pinboard-minimap';
import { WallLinks } from './pinboard-links';
import { WallPopover } from './pinboard-menu';
import { BackgroundDialog } from './pinboard-background';
import { Icon } from '../components/icon';

import { useWallViewport, origin, minScale, maxScale } from './use-wall-viewport';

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
  const [background, setBackground] = useState<WallBackground>('dots');
  const [choosing, setChoosing] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let active = true;
    const load = () => api.pinboard.background(wallId).then(value => { if (active) setBackground(value); },
      () => { if (active) toast('error', '墙面背景读取失败'); });
    void load();
    const unsubscribe = api.pinboard.subscribe(id => { if (!id || id === wallId) void load(); });
    return () => { active = false; unsubscribe(); };
  }, [wallId, toast]);
  const world = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; point: PinPosition } | null>(null);
  const dismissMenu = useCallback(() => setMenu(null), []);
  const {view, setView, viewport, dragging, gestures, zoomBy} = useWallViewport(wallId, dismissMenu);
  function openMenu(x: number, y: number) {
    const el = viewport.current!;
    const rect = el.getBoundingClientRect();
    setMenu({ x, y, point: {
      x: (x - rect.left - el.clientLeft - view.x) / view.scale,
      y: (y - rect.top - el.clientTop - view.y) / view.scale,
    } });
  }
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
    {...gestures}>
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
