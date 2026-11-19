import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { PinPosition, WallPin } from '../../contracts/pinboard';
import type { Navigate } from '../app';
import { WallPanelContent } from './pinboard-panels';
import { Icon } from '../components/icon';

type Move = { id: number; position: PinPosition };
type Drag = { id: number; pointerId: number; grab: PinPosition; start: PinPosition };

export function PinboardNotes({ pins, onCopy, onRemove, onMove, onEditPanel, navigate }: {
  navigate: Navigate; onEditPanel: (pin: WallPin) => void;
  pins: WallPin[]; onCopy: (pin: WallPin) => void; onRemove: (pin: WallPin) => void;
  onMove: (move: Move) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Move | null>(null);

  // Leave each card in grid flow to preserve its neighbours' slots. A moved card's
  // translation subtracts its current grid origin so its saved canvas point stays fixed.
  useLayoutEffect(() => {
    const el = grid.current!;
    function measure() {
      for (const card of el.querySelectorAll<HTMLElement>('.wall-note')) {
        card.style.setProperty('--slot-x', card.offsetLeft + 'px');
        card.style.setProperty('--slot-y', card.offsetTop + 'px');
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pins]);

  function pointerPosition(event: PointerEvent): PinPosition {
    const world = grid.current!.parentElement!;
    const rect = world.getBoundingClientRect();
    const scale = rect.width / world.offsetWidth;
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  }

  function start(event: PointerEvent<HTMLElement>, pin: WallPin) {
    if (event.button !== 0 || !event.isPrimary) return;
    if ((event.target as Element).closest('.wall-text, .wall-panel-content, button:not(.wall-tape)')) return;
    const card = event.currentTarget;
    const start = { x: pin.x ?? card.offsetLeft, y: pin.y ?? card.offsetTop };
    const point = pointerPosition(event);
    drag.current = { id: pin.id, pointerId: event.pointerId, start, grab: { x: point.x - start.x, y: point.y - start.y } };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function update(event: PointerEvent, drop: boolean) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = pointerPosition(event);
    const position = { x: point.x - active.grab.x, y: point.y - active.grab.y };
    const move = { id: active.id, position };
    if (drop) {
      drag.current = null;
      setPreview(null);
      if (Math.hypot(position.x - active.start.x, position.y - active.start.y) > 0.25) onMove(move);
    } else setPreview(move);
  }

  return <div className="pin-grid" ref={grid}>{pins.map(pin => {
    const moving = preview?.id === pin.id;
    const position = moving ? preview.position : pin;
    return <article key={pin.id} className={'wall-note tint-' + (pin.id % 3)}
      onPointerDown={e => start(e, pin)} onPointerMove={e => update(e, false)} onPointerUp={e => update(e, true)}
        onLostPointerCapture={() => { drag.current = null; setPreview(null); }}
      style={{ zIndex: moving ? 2147483647 : pin.layer,
        transform: position.x === null ? undefined : `translate(calc(${position.x}px - var(--slot-x)), calc(${position.y}px - var(--slot-y)))` }}>
      <button type="button" className="wall-tape" aria-label="移动便利贴" title="拖动便利贴，也可用方向键移动"
        onKeyDown={e => {
          const steps: Record<string, [number, number]> = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
          const step = steps[e.key];
          if (!step) return;
          e.preventDefault();
          const card = e.currentTarget.closest('article')!;
          onMove({ id: pin.id, position: { x: (pin.x ?? card.offsetLeft) + step[0], y: (pin.y ?? card.offsetTop) + step[1] } });
        }}><Icon name="grip" size={14} /></button>
      {pin.panel ? <WallPanelContent id={pin.id} panel={pin.panel} navigate={navigate} onEdit={() => onEditPanel(pin)} onRemove={() => onRemove(pin)} />
        : pin.preview ? <img className="wall-image" draggable={false} src={pin.preview} alt="钉上的图片" /> : <p className="wall-text">{pin.text}</p>}
      {!pin.panel && <footer><time dateTime={new Date(pin.created).toISOString()}>{new Date(pin.created).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</time>
        <button className="btn btn-xs btn-ghost" onClick={() => onCopy(pin)}><Icon name="copy" size={14} />复制</button>
        <button className="btn btn-xs btn-icon btn-ghost" title="移除便利贴" aria-label="移除便利贴" onClick={() => onRemove(pin)}><Icon name="trash" size={14} /></button>
      </footer>}
    </article>;
  })}</div>;
}
