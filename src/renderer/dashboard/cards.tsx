import type { ReactNode } from 'react';
import { dashboardSizes } from '../../contracts/dashboard';
import type { DashboardCard, DashboardCardType, DashboardSize } from '../../contracts/dashboard';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, displayTaskDate, taskDateLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { CheckButton, Skeleton, useAction } from '../components/ui';
import { ProjectStats, ProjectStatus } from '../pages/projects';
import type { Navigate, ProjectTab } from '../app';

/** DASH-R2, R3: what the add dialog and the size menu need to know about each card type. */
export const cardKinds: Record<DashboardCardType, { label: string; icon: IconName; sizes: readonly DashboardSize[]; initial: DashboardSize; needsProject: boolean }> = {
  'today-tasks': { label: '今日待办', icon: 'listChecks', sizes: ['1x1', '2x1', '1x2', '2x2'], initial: '1x2', needsProject: false },
  project: { label: '项目', icon: 'folder', sizes: ['2x1', '1x2', '2x2'], initial: '1x2', needsProject: true },
  'project-services': { label: '项目服务', icon: 'server', sizes: dashboardSizes, initial: '1x1', needsProject: true },
  'project-env': { label: '项目 env', icon: 'key', sizes: dashboardSizes, initial: '1x1', needsProject: true },
};

/** `visible` is false while the card is scrolled out of view (DASH-R10). */
type CardProps<T extends DashboardCard = DashboardCard> = { card: T; navigate: Navigate; tools: ReactNode; visible: boolean };

export function CardContent({ card, ...rest }: CardProps) {
  return card.type === 'today-tasks' ? <TodayTasksCard card={card} {...rest} /> : <ProjectScopedCard card={card} {...rest} />;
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

const projectTab: Record<Exclude<DashboardCardType, 'today-tasks'>, ProjectTab> = { project: 'overview', 'project-services': 'services', 'project-env': 'env' };

function ProjectScopedCard({ card, navigate, tools, visible }: CardProps<Exclude<DashboardCard, { type: 'today-tasks' }>>) {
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
