import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { WallView } from './pinboard-minimap';

export const origin: WallView = { x: 0, y: 0, scale: 1 };
export const minScale = 0.25;
export const maxScale = 3;

function readView(key: string): WallView {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && v.scale >= minScale && v.scale <= maxScale) return v;
  } catch { /* First visit or unavailable preferences. */ }
  return origin;
}

export function useWallViewport(wallId: number, onWheel?: () => void) {
  const key = 'reipanel.pinboard.view.' + wallId;
  const [view, setView] = useState(() => readView(key));
  const viewport = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(view)); } catch { /* Current view still works. */ }
  }, [key, view]);
  useEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('.photo-menu, .wall-switcher, .pin-map, .wall-theme-picker, .wall-drawing-editor')) return;
      const scroller = (event.target as Element).closest('.wall-text, .wall-task-list');
      if (scroller && scroller.scrollHeight > scroller.clientHeight && !event.ctrlKey && !event.metaKey) return;
      onWheel?.();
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
  }, [onWheel]);

  function start(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    const target = event.target as Element;
    if (target.closest('button, select, .photo-menu, .pin-map') || (event.button === 0 && target.closest('.wall-note'))) return;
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

  function zoomBy(factor: number) {
    const surface = viewport.current!;
    setView(current => {
      const scale = Math.max(minScale, Math.min(maxScale, current.scale * factor));
      const ratio = scale / current.scale;
      return { scale, x: surface.clientWidth / 2 * (1 - ratio) + current.x * ratio,
        y: surface.clientHeight / 2 * (1 - ratio) + current.y * ratio };
    });
  }

  const gestures = {
    onPointerDown: start, onPointerMove: move,
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      if (drag.current?.id === event.pointerId) { drag.current = null; setDragging(false); }
    },
  };
  return {view, setView, viewport, dragging, gestures, zoomBy};
}
