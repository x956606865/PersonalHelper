import { useEffect } from 'react';
import type { Project } from '../../contracts/organization';
import type { DockDirectoryTarget } from '../../contracts/dock';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, displayTaskDate, taskDateLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import { CheckButton, Spinner, useAction } from '../components/ui';
import { directoryName } from '../pages/project-directory';
import { active as serviceActive, portStatus, runStatus, useRuntime } from '../pages/services';
import { appliedState, targetStatus, useEnvApplied } from '../pages/env';
import type { EnvTarget } from '../../contracts/env';

/** PROJECT-R38: the card shows at most this many open tasks; the rest are one click away in the main window. */
const TASK_PREVIEW = 8;

/** Read-only while previewing; actions appear once the card is pinned (PROJECT-R37). */
export function DockCard({ project, interactive }: { project: Project; interactive: boolean }) {
  const { run, pending } = useAction();
  const open = (target: DockDirectoryTarget, key: string) => void run(key, () => api.dock.openDirectory(target));
  return <>
    <TaskSection projectId={project.id} interactive={interactive} />
    <ServiceSection projectId={project.id} interactive={interactive} onOpen={open} pending={pending} />
    <EnvSection projectId={project.id} />
    <DirectorySection projectId={project.id} interactive={interactive} onOpen={open} pending={pending} />
    {interactive && <button type="button" className="btn btn-sm btn-secondary dock-open-main" disabled={pending.main}
      onClick={() => void run('main', () => api.dock.openInMain({ projectId: project.id }))}>
      {pending.main ? <Spinner /> : <Icon name="arrowLeft" size={14} />}在 reiPanel 中打开</button>}
  </>;
}

function TaskSection({ projectId, interactive }: { projectId: string; interactive: boolean }) {
  const subscribe = [(l: () => void) => api.tasks.subscribe(l), (l: () => void) => api.projects.subscribe(l)];
  const tasks = useLive(() => api.tasks.list({ view: { kind: 'project', projectId }, status: 'open', limit: TASK_PREVIEW }), subscribe, [projectId]);
  const overview = useLive(() => api.projects.getOverview({ id: projectId }), subscribe, [projectId]);
  const { run, pending } = useAction();
  useClock();
  const zone = currentZone(), today = todayIn(zone);
  const items = tasks.data?.items ?? [];
  const total = overview.data?.tasks.open ?? items.length;
  return <section className="dock-section" aria-label="待办">
    <h3 className="dock-section-title">待办<span className="num">{total}</span></h3>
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

function ServiceSection({ projectId, interactive, onOpen, pending: openPending }: { projectId: string; interactive: boolean; onOpen: Opener; pending: Record<string, boolean> }) {
  const defs = useLive(() => api.services.list({ projectId }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === projectId) l(); })], [projectId]);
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
    <h3 className="dock-section-title">服务</h3>
    {defs.error && <p className="dock-error">{errorText(defs.error)}</p>}
    <ul className="dock-list">
      {list.map(def => {
        const rt = runtime.map.get(def.id);
        const status = rt?.orphans.length ? { tone: 'warn', text: '上次运行遗留' } : rt ? runStatus(rt.run) : { tone: '', text: '…' };
        const isActive = !!rt && serviceActive(rt.run);
        const busy = pending[`start-${def.id}`] || pending[`stop-${def.id}`] || rt?.run.state === 'stopping';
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
              const s = ps ? portStatus(ps, rt?.run.state === 'running') : { tone: '', text: '检查中' };
              return <span key={port} className="dock-port" title={s.text}><span className={`status-dot ${s.tone}`} /><span className="mono">{port}</span></span>;
            })}
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}

/** PROJECT-R40: read-only; applying stays on the env page, where conflicts and overwrites can be confirmed. */
function EnvSection({ projectId }: { projectId: string }) {
  const targets = useLive(() => api.env.listTargets({ projectId }), [(l) => api.env.subscribe(l)], [projectId]);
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

function DirectorySection({ projectId, interactive, onOpen, pending }: { projectId: string; interactive: boolean; onOpen: Opener; pending: Record<string, boolean> }) {
  const home = useLive(() => api.projectDirectory.get({ id: projectId }), [(l) => api.projects.subscribe(l)], [projectId]);
  const dir = home.data;
  if (!dir || dir.state === 'none' || !dir.directory) return null;
  return <section className="dock-section" aria-label="项目目录">
    <h3 className="dock-section-title">目录</h3>
    <div className="dock-row">
      <Icon name="folder" size={14} className="muted" />
      <span className="dock-row-title mono" title={dir.directory}>{directoryName(dir.directory)}</span>
      {dir.state === 'missing'
        ? <span className="dock-row-meta danger-text">主目录不存在</span>
        : interactive && <button type="button" className="btn btn-xs btn-ghost" disabled={pending.home}
          onClick={() => onOpen({ kind: 'project', projectId }, 'home')}>{pending.home && <Spinner />}在 Finder 中打开</button>}
    </div>
  </section>;
}
