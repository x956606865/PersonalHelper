import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import type { PinPosition, WallLink } from '../../contracts/pinboard';
import { useToast } from '../components/ui';
import { api } from '../lib/bridge';
import { WallPopover } from './pinboard-menu';

type RowActions = {
  start: (event: PointerEvent<HTMLButtonElement>, rowId: number, panelId: number) => void;
  clearRows: (panelId: number, rows: number[]) => Promise<void>;
  rowsVersion: number;
};
const Context = createContext<RowActions | null>(null);
export function useWallLinks() {
  const value = useContext(Context);
  if (!value) throw new Error('待办连线需要便利贴墙');
  return value;
}

type Draft = { rowId: number; panelId: number; pointerId: number; point: PinPosition; targetId?: number };
type Curve = { link: WallLink; path: string };

function curve(from: PinPosition, to: PinPosition, side: number) {
  const bend = Math.max(32, Math.min(180, Math.abs(to.x - from.x) * 0.5));
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x + side * bend} ${to.y}, ${to.x} ${to.y}`;
}

export function WallLinks({ wallId, pinCount, children }: { wallId: number; pinCount: number; children: ReactNode }) {
  const layer = useRef<SVGSVGElement>(null);
  const toast = useToast();
  const [links, setLinks] = useState<WallLink[]>([]);
  const [rowsVersion, bumpRows] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [paths, setPaths] = useState<Curve[]>([]);
  const [temporary, setTemporary] = useState('');
  const [menu, setMenu] = useState<{ link: WallLink; x: number; y: number } | null>(null);
  const [version, invalidate] = useState(0);
  useEffect(() => api.pinboard.subscribe(id => {
    if (id && id !== wallId) return;
    invalidate(n => n + 1);
    bumpRows(n => n + 1);
  }), [wallId]);
  useEffect(() => {
    let active = true;
    api.pinboard.links(wallId).then(value => { if (active) setLinks(value); },
      () => { if (active) toast('error', '连线读取失败'); });
    return () => { active = false; };
  }, [wallId, pinCount, version, toast]);

  const clearRows = useCallback(async (panelId: number, ids: number[]) => {
    if (!ids.length) return;
    try {
      await api.pinboard.clearRows(panelId, ids);
      bumpRows(value => value + 1);
      invalidate(value => value + 1);
    } catch { toast('error', '已完成项清除失败'); }
  }, [toast]);

  useLayoutEffect(() => {
    const world = layer.current!.closest<HTMLElement>('.pin-world')!;
    const grid = world.querySelector('.pin-grid');
    if (!grid || (!links.length && !draft)) { setPaths([]); setTemporary(''); return; }
    function measure() {
      const origin = world.getBoundingClientRect();
      const scale = origin.width / world.offsetWidth;
      function point(x: number, y: number) { return { x: (x - origin.left) / scale, y: (y - origin.top) / scale }; }
      function center(selector: string) {
        const rect = world.querySelector(selector)?.getBoundingClientRect();
        return rect && point(rect.left + rect.width / 2, rect.top + rect.height / 2);
      }
      function path(rowId: number, targetId?: number, cursor?: PinPosition) {
        const port = world.querySelector<HTMLElement>(`[data-port="${rowId}"]`);
        if (!port) return '';
        const list = port.closest<HTMLElement>('[data-fixed-height] .wall-task-list');
        const row = port.closest<HTMLElement>('[data-row-id]');
        if (list && row) {
          const y = row.offsetTop + port.offsetTop + port.offsetHeight / 2 - list.scrollTop;
          if (y < 0 || y > list.clientHeight) return '';
        }
        const bounds = port.getBoundingClientRect();
        const from = point(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
        if (targetId) {
          const selector = `[data-pin-id="${targetId}"] .wall-anchor.`;
          const left = center(selector + 'left'), right = center(selector + 'right');
          if (left && right) {
            const useLeft = Math.hypot(left.x - from.x, left.y - from.y) <= Math.hypot(right.x - from.x, right.y - from.y);
            return curve(from, useLeft ? left : right, useLeft ? -1 : 1);
          }
        }
        return cursor ? curve(from, point(cursor.x, cursor.y), -1) : '';
      }
      setPaths(links.map(link => ({ link, path: path(link.rowId, link.targetId) })).filter(item => item.path));
      setTemporary(draft ? path(draft.rowId, draft.targetId, draft.point) : '');
    }
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const sizes = new ResizeObserver(schedule);
    function observeSizes() {
      sizes.disconnect();
      sizes.observe(world);
      grid!.querySelectorAll('.wall-note').forEach(card => sizes.observe(card));
    }
    const updates = new MutationObserver(records => {
      if (records.some(record => record.type === 'childList')) observeSizes();
      schedule();
    });
    observeSizes();
    updates.observe(grid, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    grid.addEventListener('scroll', schedule, true);
    measure();
    return () => { grid.removeEventListener('scroll', schedule, true); updates.disconnect(); sizes.disconnect(); cancelAnimationFrame(frame); };
  }, [links, draft, children]);

  const dragging = !!draft;
  useEffect(() => {
    if (!dragging) return;
    function cancel(event: KeyboardEvent) { if (event.key === 'Escape') setDraft(null); }
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [dragging]);
  useLayoutEffect(() => {
    if (!draft?.targetId) return;
    const target = layer.current!.parentElement!.querySelector(`[data-pin-id="${draft.targetId}"]`);
    target?.setAttribute('data-link-target', '');
    return () => target?.removeAttribute('data-link-target');
  }, [draft?.targetId]);

  function start(event: PointerEvent<HTMLButtonElement>, rowId: number, panelId: number) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft({ rowId, panelId, pointerId: event.pointerId, point: { x: event.clientX, y: event.clientY } });
  }
  function update(event: PointerEvent, drop: boolean) {
    if (!draft || draft.pointerId !== event.pointerId) return;
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-pin-id]');
    const id = Number(card?.dataset.pinId);
    const targetId = id && id !== draft.panelId ? id : undefined;
    if (!drop) { setDraft({ ...draft, point: { x: event.clientX, y: event.clientY }, targetId }); return; }
    setDraft(null);
    if (targetId) void api.pinboard.connect({ rowId: draft.rowId, targetId }).then(() => invalidate(n => n + 1),
      () => toast('error', '连线保存失败'));
  }

  return <Context.Provider value={{ start, clearRows, rowsVersion }}>
    <svg ref={layer} className="wall-wires" aria-label="待办连线">
      {paths.map(({ link, path }) => <g key={link.rowId + '-' + link.targetId}>
        <path className="wire" d={path} />
        <path className="wire-hit" stroke="transparent" d={path} onContextMenu={event => {
          event.preventDefault(); event.stopPropagation(); setMenu({ link, x: event.clientX, y: event.clientY });
        }} />
      </g>)}
      {temporary && <path className="wire wire-draft" d={temporary} />}
    </svg>
    <div className="wall-link-events" onPointerMove={event => update(event, false)} onPointerUp={event => update(event, true)}
      onLostPointerCapture={() => setDraft(null)} onPointerCancel={() => setDraft(null)}>{children}</div>
    {menu && <WallPopover x={menu.x} y={menu.y} close={() => setMenu(null)} label="待办连线">
      <button type="button" role="menuitem" onClick={() => {
        const link = menu.link; setMenu(null);
        void api.pinboard.disconnect(link).then(() => invalidate(n => n + 1), () => toast('error', '断开连线失败'));
      }}>断开连线</button>
    </WallPopover>}
  </Context.Provider>;
}
