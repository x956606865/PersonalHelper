import { useEffect, useState } from 'react';
import type { Project, ProjectLink } from '../../contracts/organization';
import type { ServiceDefinition } from '../../contracts/services';
import type { DockDirectoryTarget } from '../../contracts/dock';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, displayTaskDate, taskDateLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import { CheckButton, Spinner, useAction } from '../components/ui';
import { directoryName } from '../pages/project-directory';
import { portStatus, serviceRunning, serviceStatus, useRuntime } from '../pages/services';
import { appliedState, targetStatus, useEnvApplied } from '../pages/env';
import type { EnvTarget } from '../../contracts/env';
import { linkLabel, useLinkActions, useProjectLinks } from '../pages/project-links';

/** PROJECT-R38: the card shows at most this many open tasks; the rest are one click away in the main window. */
const TASK_PREVIEW = 8;

type DockTab = 'tasks' | 'services' | 'links';
const tabKey = (projectId: string) => `reipanel.dock-tab.${projectId}`;
function readTab(projectId: string): DockTab {
  try { const value = localStorage.getItem(tabKey(projectId)); return value === 'services' || value === 'links' ? value : 'tasks'; } catch { return 'tasks'; }
}

/**
 * Read-only while previewing; actions appear once the card is pinned (PROJECT-R37).
 * PROJECT-R38: 待办 / 服务 (services and env) / 链接 tabs; a tab with nothing in it is hidden, and the last tab is remembered per project.
 */
export function DockCard({ project, interactive }: { project: Project; interactive: boolean }) {
  const { run, pending } = useAction();
  const open = (target: DockDirectoryTarget, key: string) => void run(key, () => api.dock.openDirectory(target));
  const defs = useLive(() => api.services.list({ projectId: project.id }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === project.id) l(); })], [project.id]);
  const targets = useLive(() => api.env.listTargets({ projectId: project.id }), [(l) => api.env.subscribe(l)], [project.id]);
  const links = useProjectLinks(project.id);
  const overview = useLive(() => api.projects.getOverview({ id: project.id }),
    [(l) => api.tasks.subscribe(l), (l) => api.projects.subscribe(l)], [project.id]);
  const [chosen, setChosen] = useState(() => readTab(project.id));
  // Only the remembered tab counts as present before its data arrives: it must not flash back to 待办, and the others must not flash in.
  const shown: Record<DockTab, boolean> = {
    tasks: true,
    services: defs.data && targets.data ? defs.data.length > 0 || targets.data.length > 0 : chosen === 'services',
    links: links.data ? links.data.items.length > 0 : chosen === 'links',
  };
  const tab = shown[chosen] ? chosen : 'tasks';
  const choose = (next: DockTab) => { setChosen(next); try { localStorage.setItem(tabKey(project.id), next); } catch { /* preference only */ } };
  const openCount = overview.data?.tasks.open;
  const tabs = ([['tasks', '待办'], ['services', '服务'], ['links', '链接']] as const).filter(([id]) => shown[id]);
  return <>
    {tabs.length > 1 && <div className="segmented dock-tabs" role="tablist" aria-label="内容">
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} aria-pressed={tab === id}
        onClick={() => choose(id)}>{label}{id === 'tasks' && openCount ? <span className="num dock-tab-count">{openCount}</span> : null}</button>)}
    </div>}
    {tab === 'tasks' && <TaskSection projectId={project.id} interactive={interactive} total={openCount} />}
    {tab === 'services' && <>
      <ServiceSection projectId={project.id} defs={defs} interactive={interactive} onOpen={open} pending={pending} />
      <EnvSection targets={targets} />
    </>}
    {tab === 'links' && <LinkSection items={links.data?.items} error={links.error && errorText(links.error)} interactive={interactive} />}
    {interactive && <button type="button" className="btn btn-sm btn-secondary dock-open-main" disabled={pending.main}
      onClick={() => void run('main', () => api.dock.openInMain({ projectId: project.id }))}>
      {pending.main ? <Spinner /> : <Icon name="arrowLeft" size={14} />}在 reiPanel 中打开</button>}
  </>;
}

function TaskSection({ projectId, interactive, total: counted }: { projectId: string; interactive: boolean; total: number | undefined }) {
  const subscribe = [(l: () => void) => api.tasks.subscribe(l), (l: () => void) => api.projects.subscribe(l)];
  const tasks = useLive(() => api.tasks.list({ view: { kind: 'project', projectId }, status: 'open', limit: TASK_PREVIEW }), subscribe, [projectId]);
  const { run, pending } = useAction();
  useClock();
  const zone = currentZone(), today = todayIn(zone);
  const items = tasks.data?.items ?? [];
  const total = counted ?? items.length;
  return <section className="dock-section" aria-label="待办">
    {tasks.error && <p className="dock-error">{errorText(tasks.error)}</p>}
    {tasks.data && !items.length && <p className="dock-empty">没有未完成的待办</p>}
    <ul className="dock-list">
      {items.map(task => {
        const overdue = task.due && displayTaskDate(task.due, zone).date < today;
        return <li key={task.id} className="dock-row">
          {interactive
            ? <CheckButton done={false} pending={pending[task.id]} label={`完成 ${task.title}`}
              onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }), { onFail: tasks.reload })} />
            : <span className="dock-bullet" aria-hidden />}
          <span className="dock-row-title" title={task.title}>{task.title}</span>
          {task.due && <span className={`dock-row-meta num${overdue ? ' danger-text' : ''}`}>{taskDateLabel(task.due, zone, today)}</span>}
        </li>;
      })}
    </ul>
    {total > items.length && <p className="dock-more">还有 {total - items.length} 条，在 reiPanel 中查看</p>}
  </section>;
}

type Opener = (target: DockDirectoryTarget, key: string) => void;

type Loaded<T> = { data?: T; error?: Parameters<typeof errorText>[0] };

function ServiceSection({ projectId, defs, interactive, onOpen, pending: openPending }: { projectId: string; defs: Loaded<ServiceDefinition[]>;
  interactive: boolean; onOpen: Opener; pending: Record<string, boolean> }) {
  const runtime = useRuntime(projectId);
  const { run, pending } = useAction();
  // Port checks run while the card is on screen (SERVICE KTD7 counts the dock as a visible window).
  useEffect(() => {
    let close: (() => Promise<void>) | undefined, gone = false;
    void api.services.watchStatus({ projectId }).then((r) => { if (!r.ok) return; if (gone) void r.value.close(); else close = r.value.close; });
    return () => { gone = true; void close?.(); };
  }, [projectId]);
  const list = defs.data ?? [];
  if (defs.data && !list.length) return null;
  return <section className="dock-section" aria-label="服务">
    {defs.error && <p className="dock-error">{errorText(defs.error)}</p>}
    <ul className="dock-list">
      {list.map(def => {
        const rt = runtime.map.get(def.id);
        const status = rt ? serviceStatus(rt) : { tone: '', text: '…' };
        const isActive = !!rt && serviceRunning(rt);
        const busy = pending[`start-${def.id}`] || pending[`stop-${def.id}`] || rt?.run.state === 'stopping' || (!!rt?.background && rt.background.phase !== 'idle');
        return <li key={def.id} className="dock-service">
          <div className="dock-row">
            <span className={`status-dot ${status.tone}`} />
            <span className="dock-row-title" title={def.name}>{def.name}</span>
            <span className="dock-row-meta">{status.text}</span>
            {interactive && <>
              <button type="button" className="dock-icon-btn" aria-label={`打开 ${def.name} 的运行目录`} title="打开运行目录"
                disabled={openPending[`dir-${def.id}`]} onClick={() => onOpen({ kind: 'service', projectId, serviceId: def.id }, `dir-${def.id}`)}>
                <Icon name="folder" size={14} /></button>
              {isActive
                ? <button type="button" className="dock-icon-btn" aria-label={`停止 ${def.name}`} title="停止" disabled={busy}
                  onClick={() => void run(`stop-${def.id}`, () => api.services.stop({ serviceId: def.id }), { onFail: runtime.reload })}>
                  {busy ? <Spinner /> : <Icon name="square" size={14} />}</button>
                : <button type="button" className="dock-icon-btn" aria-label={`启动 ${def.name}`} title={rt?.orphans.length ? '先在 reiPanel 中处理遗留进程' : '启动'}
                  disabled={busy || !rt || rt.orphans.length > 0}
                  onClick={() => void run(`start-${def.id}`, () => api.services.start({ serviceId: def.id }), { onFail: runtime.reload })}>
                  {busy ? <Spinner /> : <Icon name="play" size={14} />}</button>}
            </>}
          </div>
          {def.ports.length > 0 && <div className="dock-ports">
            {def.ports.map(port => {
              const ps = rt?.ports.find(item => item.port === port);
              const s = ps ? portStatus(ps, !!rt && serviceRunning(rt)) : { tone: '', text: '检查中' };
              return <span key={port} className="dock-port" title={s.text}><span className={`status-dot ${s.tone}`} /><span className="mono">{port}</span></span>;
            })}
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}

/** PROJECT-R40: read-only; applying stays on the env page, where conflicts and overwrites can be confirmed. */
function EnvSection({ targets }: { targets: Loaded<EnvTarget[]> }) {
  const list = targets.data ?? [];
  if (targets.data && !list.length) return null;
  return <section className="dock-section" aria-label="env">
    <h3 className="dock-section-title">env</h3>
    {targets.error && <p className="dock-error">{errorText(targets.error)}</p>}
    <ul className="dock-list">{list.map(target => <EnvRow key={target.id} target={target} />)}</ul>
  </section>;
}

function EnvRow({ target }: { target: EnvTarget }) {
  const configs = useLive(() => api.env.listConfigs({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const applied = useEnvApplied(target.id);
  const problem = targetStatus(target);
  const st = problem.tone === 'ok' && applied.data !== undefined ? appliedState(target, applied.data, configs.data) : problem;
  // The last two path segments are enough to tell frontend/.env from backend/.env.
  const short = target.displayPath.split('/').slice(-2).join('/');
  return <li className="dock-service">
    <div className="dock-row">
      <span className={`status-dot ${st.tone}`} />
      <span className="dock-row-title mono" title={target.displayPath}>{short}</span>
    </div>
    <p className="dock-note" title={st.text}>{st.text}</p>
  </li>;
}

/** PROJECT-R38: the project home sits in the card header as a folder button. */
export function DockDirectoryButton({ projectId }: { projectId: string }) {
  const home = useLive(() => api.projectDirectory.get({ id: projectId }), [(l) => api.projects.subscribe(l)], [projectId]);
  const { run, pending } = useAction();
  const dir = home.data;
  if (!dir || dir.state === 'none' || !dir.directory) return null;
  const missing = dir.state === 'missing';
  return <button type="button" className={`dock-icon-btn${missing ? ' danger-text' : ''}`} disabled={missing || pending.home}
    aria-label={missing ? '主目录不存在' : `在 Finder 中打开 ${directoryName(dir.directory)}`} title={missing ? `主目录不存在：${dir.directory}` : dir.directory}
    onClick={() => void run('home', () => api.dock.openDirectory({ kind: 'project', projectId }))}>
    {pending.home ? <Spinner /> : <Icon name="folder" size={14} />}</button>;
}

/** PROJECT-R41: links open in the browser, text is copied; rows only act once the card is pinned. */
function LinkSection({ items, error, interactive }: { items?: ProjectLink[]; error?: string | false; interactive: boolean }) {
  const activate = useLinkActions();
  return <section className="dock-section" aria-label="链接">
    {error && <p className="dock-error">{error}</p>}
    <ul className="dock-list">
      {(items ?? []).map(item => {
        const body = <>
          <Icon name={item.kind === 'link' ? 'link' : 'copy'} size={14} className="muted" />
          <span className="dock-row-title" title={item.kind === 'link' ? item.url : item.value}>{item.name}</span>
          <span className={`dock-row-meta dock-link-meta${item.kind === 'text' ? ' mono' : ''}`}>{item.kind === 'link' ? linkLabel(item.url) : item.value}</span>
        </>;
        return <li key={item.id}>{interactive
          ? <button type="button" className="dock-row dock-link" onClick={() => activate(item)}>{body}</button>
          : <div className="dock-row">{body}</div>}</li>;
      })}
    </ul>
  </section>;
}
