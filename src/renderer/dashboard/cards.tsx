import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { dashboardSizes } from '../../contracts/dashboard';
import type { DashboardCard, DashboardCardType, DashboardSize } from '../../contracts/dashboard';
import type { DockerContainer } from '../../contracts/docker';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, displayTaskDate, taskDateLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { CheckButton, Skeleton, Spinner, useAction } from '../components/ui';
import { ProjectStats, ProjectStatus } from '../pages/projects';
import type { Navigate, ProjectTab } from '../app';

/** DASH-R2, R3: what the add dialog and the size menu need to know about each card type. */
export const cardKinds: Record<DashboardCardType, { label: string; icon: IconName; sizes: readonly DashboardSize[]; initial: DashboardSize; needsProject: boolean }> = {
  'today-tasks': { label: '今日待办', icon: 'listChecks', sizes: ['1x1', '2x1', '1x2', '2x2'], initial: '1x2', needsProject: false },
  project: { label: '项目', icon: 'folder', sizes: ['2x1', '1x2', '2x2'], initial: '1x2', needsProject: true },
  'project-services': { label: '项目服务', icon: 'server', sizes: dashboardSizes, initial: '1x1', needsProject: true },
  'project-env': { label: '项目 env', icon: 'key', sizes: dashboardSizes, initial: '1x1', needsProject: true },
  docker: { label: 'Docker', icon: 'box', sizes: dashboardSizes, initial: '1x2', needsProject: false },
};

/** `visible` is false while the card is scrolled out of view (DASH-R10). */
type CardProps<T extends DashboardCard = DashboardCard> = { card: T; navigate: Navigate; tools: ReactNode; visible: boolean };

export function CardContent({ card, ...rest }: CardProps) {
  return card.type === 'today-tasks' ? <TodayTasksCard card={card} {...rest} />
    : card.type === 'docker' ? <DockerCard card={card} {...rest} /> : <ProjectScopedCard card={card} {...rest} />;
}

/** The title opens the page the card summarizes; `tools` are the board's own size / move / remove controls. */
function Shell({ icon, title, onOpen, tools, locked, children }: { icon: IconName; title: ReactNode; onOpen?: () => void; tools: ReactNode; locked: boolean; children: ReactNode }) {
  return <>
    <header className="dash-card-head" draggable>
      <button type="button" className="dash-card-title" disabled={!onOpen} onClick={onOpen}><Icon name={icon} size={14} className="muted" /><span className="ellipsis">{title}</span>
        {locked && <Icon name="lock" size={12} className="muted" label="只读" />}</button>
      <span className="dash-card-tools">{tools}</span>
    </header>
    <div className="dash-card-body">{children}</div>
  </>;
}

type ProjectCardData = Extract<DashboardCard, { projectId: string }>;
const projectTab: Record<ProjectCardData['type'], ProjectTab> = { project: 'overview', 'project-services': 'services', 'project-env': 'env' };

function ProjectScopedCard({ card, navigate, tools, visible }: CardProps<ProjectCardData>) {
  const project = useLive(() => api.projects.get({ id: card.projectId }), [(l) => api.projects.subscribe(l)], [card.projectId]);
  const kind = cardKinds[card.type];
  const p = project.data;
  // DASH-R7: the card stays where the user put it and says why it is empty.
  if (!p || p.status !== 'active') return <Shell icon={kind.icon} title={p?.name ?? kind.label} tools={tools} locked={!card.interactive}>
    {p ? <p className="empty-inline">这个项目已归档</p>
      : project.error ? <p className="empty-inline">{project.error.code === 'PROJECT_NOT_FOUND' ? '这个项目已不存在' : errorText(project.error)}</p>
        : <Skeleton rows={2} />}
  </Shell>;
  const open = (tab: ProjectTab) => navigate({ page: 'projects', projectId: p.id, tab });
  return <Shell icon={kind.icon} title={card.type === 'project' ? p.name : <>{p.name}<span className="muted"> · {card.type === 'project-services' ? '服务' : 'env'}</span></>}
    onOpen={() => open(projectTab[card.type])} tools={tools} locked={!card.interactive}>
    {card.type === 'project' && <div className="dash-stats"><ProjectStats projectId={p.id} /></div>}
    <ProjectStatus projectId={p.id} onOpen={open} interactive={card.interactive} dense={card.size.endsWith('x1')} watch={visible}
      show={card.type === 'project-services' ? 'services' : card.type === 'project-env' ? 'env' : 'all'}
      empty={card.type === 'project' ? null : <p className="empty-inline">{card.type === 'project-services' ? '这个项目还没有服务' : '这个项目还没有接管 env 文件'}</p>} />
  </Shell>;
}

/** DASH-R5: today's tasks first, then overdue ones; events and milestones stay on the today page. */
function TodayTasksCard({ card, navigate, tools }: CardProps) {
  useClock();
  const zone = currentZone(), today = todayIn(zone);
  const snap = useLive(() => api.schedule.today({ date: today, timeZone: zone }), [(l) => api.schedule.subscribe(l)], [today, zone]);
  const { run, pending } = useAction();
  const entries = snap.data ? [...snap.data.todayTasks, ...snap.data.overdueTasks] : [];
  return <Shell icon="listChecks" title={<>今日待办{snap.data && <span className="muted num"> {entries.length}</span>}</>} onOpen={() => navigate({ page: 'today' })} tools={tools} locked={!card.interactive}>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.data && !snap.error && <Skeleton rows={3} />}
    {snap.data && !entries.length && <p className="empty-inline">今天没有要处理的任务</p>}
    <ul className="plain-list">
      {entries.map(({ task, project }) => {
        const date = task.due ?? task.planned;
        const overdue = !!date && displayTaskDate(date, zone).date < today;
        return <li key={task.id} className="dash-task">
          {card.interactive
            ? <CheckButton done={false} pending={pending[task.id]} label={`完成 ${task.title}`}
              onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }), { onFail: snap.reload })} />
            : <span className="dash-bullet" aria-hidden />}
          <span className="grow ellipsis" title={task.title}>{task.title}</span>
          {overdue ? <span className="caption num danger-text">{taskDateLabel(date, zone, today)}</span>
            : project && <span className="caption muted ellipsis dash-task-project">{project.name}</span>}
        </li>;
      })}
    </ul>
  </Shell>;
}

type DockerCardData = Extract<DashboardCard, { type: 'docker' }>;
const DOCKER_POLL_MS = 5000;
const dockerTone = (c: DockerContainer) => c.state !== 'running' ? (c.state === 'restarting' || c.state === 'paused' ? 'warn' : '')
  : c.health === 'unhealthy' ? 'bad' : c.health === 'starting' ? 'warn' : 'ok';

/** DASH-R8: local containers narrowed by the card's scope; polled only while the card is on screen. */
function DockerCard({ card, tools, visible }: CardProps<DockerCardData>) {
  const snap = useLive(() => api.docker.list(), [], []);
  const { run, pending } = useAction();
  useEffect(() => {
    if (!visible) return;
    snap.reload();
    const timer = setInterval(snap.reload, DOCKER_POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const { scope } = card;
  const all = snap.data?.state === 'ready' ? snap.data.containers : [];
  const shown = scope.kind === 'all' ? all : scope.kind === 'compose' ? all.filter((c) => c.composeProject === scope.project)
    : all.filter((c) => scope.names.includes(c.name));
  const missing = scope.kind === 'names' && snap.data?.state === 'ready' ? scope.names.filter((name) => !all.some((c) => c.name === name)) : [];
  const call = (action: 'start' | 'stop' | 'restart', c: DockerContainer) => void run(c.id, () => api.docker[action]({ containerId: c.id })).then(snap.reload);
  return <Shell icon="box" title={scope.kind === 'compose' ? <>{scope.project}<span className="muted"> · Docker</span></> : 'Docker'} tools={tools} locked={!card.interactive}>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.data && !snap.error && <Skeleton rows={2} />}
    {snap.data?.state === 'not_installed' && <p className="empty-inline">这台电脑上没有找到 docker 命令</p>}
    {snap.data?.state === 'unavailable' && <p className="empty-inline" title={snap.data.message}>Docker 没有在运行</p>}
    {snap.data?.state === 'ready' && !shown.length && !missing.length && <p className="empty-inline">{scope.kind === 'compose' ? '这个 compose 项目现在没有容器' : '没有容器'}</p>}
    {(shown.length > 0 || missing.length > 0) && <div className={`project-status${card.size.endsWith('x1') ? ' dense' : ''}`}>
      {shown.map((c) => {
        const up = c.state === 'running', busy = pending[c.id];
        return <div key={c.id} className="project-status-row">
          <span className="project-status-main static">
            <span className={`project-status-icon ${dockerTone(c)}`}><Icon name="box" size={14} /></span>
            <span className="project-status-text">
              <span className="ellipsis" title={`${c.name}（${c.image}）`}>{scope.kind === 'compose' ? c.composeService ?? c.name : c.name}</span>
              <span className="caption muted ellipsis" title={c.ports || undefined}>{c.status}</span>
            </span>
          </span>
          {card.interactive && up && <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`重启 ${c.name}`} title="重启" disabled={busy} onClick={() => call('restart', c)}><Icon name="rotate" size={14} /></button>}
          {card.interactive && <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`${up ? '停止' : '启动'} ${c.name}`} title={up ? '停止' : '启动'} disabled={busy}
            onClick={() => call(up ? 'stop' : 'start', c)}>{busy ? <Spinner /> : <Icon name={up ? 'square' : 'play'} size={14} />}</button>}
        </div>;
      })}
      {missing.map((name) => <div key={name} className="project-status-row">
        <span className="project-status-main static">
          <span className="project-status-icon"><Icon name="box" size={14} /></span>
          <span className="project-status-text"><span className="ellipsis muted">{name}</span><span className="caption muted">容器不存在</span></span>
        </span>
      </div>)}
    </div>}
  </Shell>;
}
