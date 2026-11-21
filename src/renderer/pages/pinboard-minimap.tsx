import { useEffect, useState, type RefObject } from 'react';
import type { ViewRect } from '../../contracts/pinboard';
import { Icon } from '../components/icon';

type MapPin = ViewRect & { type: 'note' | 'photo' | 'sticker' | 'panel' };

export type WallView = { x: number; y: number; scale: number };

function bounds(rects: ViewRect[]): ViewRect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.x); top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function PinboardMinimap({ surface, world, view, onView }: {
  surface: RefObject<HTMLElement | null>; world: RefObject<HTMLDivElement | null>;
  view: WallView; onView: (view: WallView) => void;
}) {
  const [layout, setLayout] = useState({ pins: [] as MapPin[], width: 0, height: 0 });
  useEffect(() => {
    const board = world.current!, viewport = surface.current!;
    let frame = 0;
    function measure() {
      const origin = board.getBoundingClientRect();
      const scale = new DOMMatrix(getComputedStyle(board).transform).a;
      const pins = Array.from(board.querySelectorAll<HTMLElement>('.wall-note'), (pin): MapPin => {
        const rect = pin.getBoundingClientRect();
        const type = pin.dataset.photoStyle === 'sticker' ? 'sticker' : pin.dataset.photoStyle ? 'photo' :
          pin.querySelector('.wall-panel-content') ? 'panel' : 'note';
        return { type, x: (rect.left - origin.left) / scale, y: (rect.top - origin.top) / scale,
          width: rect.width / scale, height: rect.height / scale };
      });
      setLayout({ pins, width: viewport.clientWidth, height: viewport.clientHeight });
    }
    function schedule() { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); }
    const resize = new ResizeObserver(schedule);
    function observeSizes() {
      resize.disconnect();
      resize.observe(viewport);
      for (const card of board.querySelectorAll('.wall-note')) resize.observe(card);
    }
    const changes = new MutationObserver(records => {
      if (records.some(record => record.type === 'childList')) observeSizes();
      if (records.some(record => record.target !== board || record.type === 'childList')) schedule();
    });
    observeSizes(); measure();
    changes.observe(board, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    return () => { changes.disconnect(); resize.disconnect(); cancelAnimationFrame(frame); };
  }, [surface, world]);

  const { width, height, pins } = layout;
  if (!width || !height || !pins.length) return null;
  const visible = { x: -view.x / view.scale, y: -view.y / view.scale, width: width / view.scale, height: height / view.scale };
  const notes = bounds(pins);
  const extent = bounds([notes, visible]);
  const ratio = Math.min(140 / extent.width, 72 / extent.height);
  const ox = (156 - extent.width * ratio) / 2 - extent.x * ratio;
  const oy = (88 - extent.height * ratio) / 2 - extent.y * ratio;
  function center(x: number, y: number, scale: number) { onView({ x: width / 2 - x * scale, y: height / 2 - y * scale, scale }); }
  function locate() {
    const scale = Math.min(1, width / (notes.width + 48), height / (notes.height + 48));
    // The wall lists newest pins first. If they cannot all fit, return to the original pin.
    const target = scale < 0.25 ? pins[pins.length - 1]! : notes;
    center(target.x + target.width / 2, target.y + target.height / 2, scale < 0.25 ? 1 : scale);
  }

  return <aside className="pin-map" aria-label="墙面小地图">
    <button type="button" className="pin-map-jump" title="点击小地图跳转" aria-label="点击小地图跳转" onClick={event => {
      if (!event.detail) { locate(); return; }
      const marker = (event.target as Element).closest('[data-map-pin]');
      if (marker) {
        const pin = pins[Number(marker.getAttribute('data-map-pin'))];
        if (pin) { center(pin.x + pin.width / 2, pin.y + pin.height / 2, view.scale); return; }
      }
      const rect = event.currentTarget.querySelector('svg')!.getBoundingClientRect();
      center(((event.clientX - rect.left) * 156 / rect.width - ox) / ratio,
        ((event.clientY - rect.top) * 88 / rect.height - oy) / ratio, view.scale);
    }}>
      <svg viewBox="0 0 156 88" aria-hidden="true">
        <rect className="map-viewport" x={visible.x * ratio + ox} y={visible.y * ratio + oy}
          width={Math.max(2, visible.width * ratio)} height={Math.max(2, visible.height * ratio)} rx="1" />
        {pins.map((pin, index) => <rect key={index} data-map-pin={index} data-type={pin.type} className="map-note" x={pin.x * ratio + ox} y={pin.y * ratio + oy}
          width={Math.max(3, pin.width * ratio)} height={Math.max(3, pin.height * ratio)} rx="1" />)}
      </svg>
    </button>
    <button type="button" className="pin-locate" onClick={locate}><Icon name="resize" size={12} />定位便利贴</button>
  </aside>;
}
