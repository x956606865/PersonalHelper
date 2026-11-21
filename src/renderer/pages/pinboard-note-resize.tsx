import { useRef, type PointerEvent } from 'react';
import { taskNoteMinHeight, textNoteLimits, type ViewRect, type WallPin } from '../../contracts/pinboard';

type Start = { rect: ViewRect; matrix: DOMMatrix; zoom: number; minHeight: number };
function startSize(button: HTMLButtonElement, pin: WallPin): Start {
  const card = button.closest('article')!;
  const world = card.closest('.pin-world')!;
  return {
    rect: { x: pin.x ?? card.offsetLeft, y: pin.y ?? card.offsetTop, width: card.offsetWidth, height: card.offsetHeight },
    minHeight: pin.panel ? taskNoteMinHeight : textNoteLimits.minHeight,
    matrix: new DOMMatrix(getComputedStyle(card).transform),
    zoom: new DOMMatrix(getComputedStyle(world).transform).a,
  };
}

function resized(start: Start, dx: number, dy: number): ViewRect {
  const { rect, matrix } = start;
  const width = Math.round(Math.max(textNoteLimits.minWidth, Math.min(textNoteLimits.maxSize, rect.width + dx)));
  const height = Math.round(Math.max(start.minHeight, Math.min(textNoteLimits.maxSize, rect.height + dy)));
  // CSS rotates/scales around the changing center. Keep the opposite corner fixed on the wall.
  const cx = (width - rect.width) / 2, cy = (height - rect.height) / 2;
  return { width, height, x: rect.x + (matrix.a - 1) * cx + matrix.c * cy,
    y: rect.y + matrix.b * cx + (matrix.d - 1) * cy };
}

export function NoteResizeHandle({ pin, onPreview, onSave }: {
  pin: WallPin; onPreview: (rect: ViewRect | null) => void; onSave: (rect: ViewRect) => void;
}) {
  const drag = useRef<{ start: Start; x: number; y: number; pointerId: number } | null>(null);
  function update(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const delta = new DOMPoint((event.clientX - active.x) / active.start.zoom,
      (event.clientY - active.y) / active.start.zoom, 0, 0).matrixTransform(active.start.matrix.inverse());
    const rect = resized(active.start, delta.x, delta.y);
    if (!finish) { onPreview(rect); return; }
    drag.current = null;
    onPreview(null);
    if (rect.width !== active.start.rect.width || rect.height !== active.start.rect.height) onSave(rect);
  }
  return <button type="button" className="wall-resize" aria-label={pin.collage?.kind === 'backing' ? '调整底纸宽高' : pin.panel ? '调整待办贴宽高' : '调整文字贴宽高'} title="拖动调整宽高，也可用方向键微调"
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault(); event.stopPropagation();
      drag.current = { start: startSize(event.currentTarget, pin), x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => update(event, false)} onPointerUp={event => update(event, true)}
    onLostPointerCapture={() => { drag.current = null; onPreview(null); }}
    onKeyDown={event => {
      const steps: Record<string, [number, number]> = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
      const step = steps[event.key];
      if (!step) return;
      event.preventDefault(); onSave(resized(startSize(event.currentTarget, pin), ...step));
    }}><svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true"><path d="m3 10 7-7m-3 7 3-3" /></svg></button>;
}
