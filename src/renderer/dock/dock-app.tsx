import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../contracts/organization';
import type { Result } from '../../contracts/result';
import { api } from '../lib/bridge';
import { useLive } from '../lib/live';
import { applyTheme, readTheme, THEME_KEY } from '../app';
import { Icon } from '../components/icon';
import { ToastHost } from '../components/ui';
import { DockCard, DockDirectoryButton } from './dock-card';
import { serviceStatus, useRuntime } from '../pages/services';
import './dock.css';

/** Grace period so moving from a marker onto the card (or back) does not collapse the preview. */
const HOVER_CLOSE_MS = 250;

async function pinnedProjects(): Promise<Result<Project[]>> {
  const pins = await api.dock.getPins(); if (!pins.ok) return pins;
  const projects = await Promise.all(pins.value.projectIds.map(id => api.projects.get({ id })));
  // A project archived between the two reads simply drops out; the next dock change re-renders.
  return { ok: true, value: projects.flatMap(result => result.ok && result.value.status === 'active' ? [result.value] : []) };
}

/**
 * PROJECT-R36/R37: marker column on the right edge. Hovering a marker previews its card read-only;
 * clicking pins the card open until ✕, a second click on the marker, or Esc.
 */
export function DockApp() {
  return <ToastHost><Dock /></ToastHost>;
}

function Dock() {
  const projects = useLive(pinnedProjects, [l => api.dock.subscribe(l), l => api.projects.subscribe(l)], []);
  const [hovered, setHovered] = useState<string>();
  const [pinned, setPinned] = useState<string>();
  const [over, setOver] = useState({ markers: false, card: false });
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pointerInside = over.markers || over.card;

  useEffect(() => {
    applyTheme(readTheme());
    const onStorage = (event: StorageEvent) => { if (event.key === THEME_KEY) applyTheme(readTheme()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // Transparent areas pass clicks to the app underneath; only the markers and the card catch the pointer.
  useEffect(() => { void api.dock.setMouseThrough({ through: !pointerInside }); }, [pointerInside]);
  useEffect(() => {
    clearTimeout(closeTimer.current);
    if (!pointerInside) closeTimer.current = setTimeout(() => setHovered(undefined), HOVER_CLOSE_MS);
    return () => clearTimeout(closeTimer.current);
  }, [pointerInside]);
  useEffect(() => {
    // Best effort: a non-activating panel may never receive keys, so ✕ and the marker stay the reliable ways out.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPinned(undefined); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const list = projects.data ?? [];
  const shownId = pinned ?? hovered;
  const shown = list.find(project => project.id === shownId);
  useEffect(() => { if (pinned && !list.some(project => project.id === pinned)) setPinned(undefined); }, [list, pinned]);

  return <div className="dock">
    {shown && <section className={`dock-card${pinned ? ' is-pinned' : ''}`} aria-label={`${shown.name} 速览`}
      // A click anywhere on a preview pins it, which is what reveals the actions.
      onClick={pinned ? undefined : () => setPinned(shown.id)}
      onMouseEnter={() => setOver(o => ({ ...o, card: true }))} onMouseLeave={() => setOver(o => ({ ...o, card: false }))}>
      <header className="dock-card-head">
        <h2 className="dock-card-title" title={shown.name}>{shown.name}</h2>
        {pinned
          ? <span className="dock-card-actions"><DockDirectoryButton projectId={shown.id} />
            <button type="button" className="dock-icon-btn" aria-label="收起" title="收起" onClick={() => { setPinned(undefined); setHovered(undefined); }}><Icon name="x" size={14} /></button></span>
          : <span className="dock-hint">点击固定后可操作</span>}
      </header>
      <DockCard key={shown.id} project={shown} interactive={Boolean(pinned)} />
    </section>}
    <nav className="dock-markers" aria-label="固定的项目"
      onMouseEnter={() => setOver(o => ({ ...o, markers: true }))} onMouseLeave={() => setOver(o => ({ ...o, markers: false }))}>
      {list.map(project => <button key={project.id} type="button" className="dock-marker" title={project.name}
        aria-pressed={pinned === project.id} aria-current={shownId === project.id ? 'true' : undefined}
        onMouseEnter={() => setHovered(project.id)}
        onClick={() => setPinned(current => current === project.id ? undefined : project.id)}>
        <MarkerStatus projectId={project.id} />
        <span className="dock-marker-label">{project.name}</span>
      </button>)}
    </nav>
  </div>;
}

/** PROJECT-R39: open-task count, plus a red dot when a service failed or left a process behind. */
function MarkerStatus({ projectId }: { projectId: string }) {
  const overview = useLive(() => api.projects.getOverview({ id: projectId }),
    [l => api.tasks.subscribe(l), l => api.projects.subscribe(l)], [projectId]);
  const runtime = useRuntime(projectId);
  const failing = [...runtime.map.values()].some(rt => rt.orphans.length > 0 || serviceStatus(rt).tone === 'bad');
  const open = overview.data?.tasks.open ?? 0;
  return <>
    {failing && <span className="dock-marker-alert" role="img" aria-label="有服务异常" />}
    {open > 0 && <span className="dock-marker-count num" aria-label={`${open} 条未完成待办`}>{open > 99 ? '99+' : open}</span>}
  </>;
}
