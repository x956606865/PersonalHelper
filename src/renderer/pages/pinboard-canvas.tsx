import { useEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import type { WallBackground } from '../../contracts/pinboard';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';
import { BackgroundDialog } from './pinboard-background';
import { Icon } from '../components/icon';

type View = { x: number; y: number; scale: number };
const origin: View = { x: 0, y: 0, scale: 1 };
const minScale = 0.25;
const maxScale = 3;

function readView(key: string): View {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && v.scale >= minScale && v.scale <= maxScale) return v;
  } catch { /* First visit or unavailable preferences. */ }
  return origin;
}

export function PinboardCanvas({ wallId, children }: { wallId: number; children: ReactNode }) {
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
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(view)); } catch { /* Current view still works. */ }
  }, [key, view]);
  useEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('.photo-menu')) return;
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
    if (target.closest('button, .photo-menu') || (event.button === 0 && target.closest('.wall-note'))) return;
    event.preventDefault();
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

  const material = background.startsWith('data:') ? 'custom' : background;
  const tile = material === 'dots' ? 16 : 320;
  return <><section data-material={material} ref={viewport} className={'pin-surface' + (dragging ? ' dragging' : '')} aria-label="已钉上的便利贴"
    style={material === 'custom' ? { backgroundImage: `url("${background}")`, backgroundSize: 'cover', backgroundPosition: 'center' } :
      { backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${tile * view.scale}px ${tile * view.scale}px` }}
    onPointerDown={start} onPointerMove={move}
    onLostPointerCapture={() => { drag.current = null; setDragging(false); }}>
    <div className="pin-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>{children}</div>
    <button type="button" className="btn btn-secondary wall-background-button" title="墙面背景" onClick={() => setChoosing(true)}><Icon name="image" size={14} />背景</button>
    <button type="button" className="btn btn-secondary pin-reset" aria-label="复位墙面视图"
      title="滚轮缩放，拖动空白处平移。点击恢复初始视图" onClick={() => setView(origin)}>
      <Icon name="rotate" size={14} />{Math.round(view.scale * 100)}%
    </button>
  </section>
    {choosing && <BackgroundDialog initial={background} onClose={() => setChoosing(false)} onSave={async value => {
      await api.pinboard.setBackground(wallId, value);
      setBackground(value);
    }} />}
  </>;
}
