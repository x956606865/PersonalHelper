import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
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

function curve(from: PinPosition, to: PinPosition, side: number, cotton=false) {
  if (cotton) {
    const sag=Math.min(92, Math.max(12,Math.hypot(to.x-from.x,to.y-from.y)*.19));
    return `M ${from.x} ${from.y} Q ${(from.x+to.x)/2} ${(from.y+to.y)/2+sag} ${to.x} ${to.y}`;
  }
  const bend = Math.max(32, Math.min(180, Math.abs(to.x - from.x) * 0.5));
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x + side * bend} ${to.y}, ${to.x} ${to.y}`;
}

export function WallLinks({ wallId, pinCount, children, exporting }: { exporting:boolean; wallId: number; pinCount: number; children: ReactNode }) {
  const knot=useId().replace(/:/g,'');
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
      function path(rowId: number, targetId?: number, cursor?: PinPosition, cotton=false) {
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
            return curve(from, useLeft ? left : right, useLeft ? -1 : 1,cotton);
          }
        }
        return cursor ? curve(from, point(cursor.x, cursor.y), -1) : '';
      }
      setPaths(links.map(link => ({ link, path: path(link.rowId, link.targetId,undefined,link.style==='cotton') })).filter(item => item.path));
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
      <defs><marker id={knot} viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse">
        <circle cx="4" cy="4" r="3" fill="#785749" stroke="#f6e3c8" strokeWidth=".8"/>
        <path d="M2.5 5 5 2.5" stroke="#dbc6ab" strokeWidth=".9"/></marker></defs>
      {paths.map(({ link, path }) => <g key={link.rowId + '-' + link.targetId}>
        {link.style==='cotton' ? <g className="cotton-thread" strokeLinecap="round" strokeLinejoin="round">
          <path d={path} stroke="#564c3939" strokeWidth="4" transform="translate(0 1.3)"/>
          <path d={path} stroke="color-mix(in srgb,var(--wall-accent,#b77861) 72%,#655245)" strokeWidth="3.5"/>
          <path stroke="#f7e5c6" strokeOpacity=".85" strokeWidth="1.65" strokeDasharray="1.2 3.3" d={path} markerStart={`url(#${knot})`} markerEnd={`url(#${knot})`}/>
        </g> : <path className="wire" d={path} />}
        <path className="wire-hit" stroke="transparent" d={path} onContextMenu={event => {
          event.preventDefault(); event.stopPropagation(); setMenu({ link, x: event.clientX, y: event.clientY });
        }} />
      </g>)}
      {!exporting && temporary && <path className="wire wire-draft" d={temporary} />}
    </svg>
    <div className="wall-link-events" onPointerMove={event => update(event, false)} onPointerUp={event => update(event, true)}
      onLostPointerCapture={() => setDraft(null)} onPointerCancel={() => setDraft(null)}>{children}</div>
    {menu && <WallPopover x={menu.x} y={menu.y} close={() => setMenu(null)} label="待办连线">
      {(['curve','cotton'] as const).map(style=><button key={style} role="menuitemradio" aria-checked={(menu.link.style??'curve')===style} onClick={()=>{
        const link={...menu.link,style};setMenu(null);
        void api.pinboard.setLinkStyle(link).then(()=>invalidate(n=>n+1),()=>toast('error','连线样式保存失败'));
      }}><span>{(menu.link.style??'curve')===style?'✓':''}</span>{style==='curve'?'曲线':'棉线'}</button>)}
      <hr/><button type="button" role="menuitem" onClick={() => {
        const link = menu.link; setMenu(null);
        void api.pinboard.disconnect(link).then(() => invalidate(n => n + 1), () => toast('error', '断开连线失败'));
      }}>断开连线</button>
    </WallPopover>}
  </Context.Provider>;
}
