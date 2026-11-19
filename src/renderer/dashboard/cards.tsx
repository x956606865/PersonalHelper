import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { DashboardCard, DashboardCardType, DashboardSize } from '../../contracts/dashboard';
import { newTaskId } from '../../contracts/result';
import type { DockerContainer } from '../../contracts/docker';
import type { GitRepository } from '../../contracts/git';
import type { BrewService, CommandRun, PortUsage } from '../../contracts/local-tools';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, displayTaskDate, taskDateLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { CheckButton, Dialog, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { ProjectStats, ProjectStatus } from '../pages/projects';
import { serviceRunning, serviceStatus, useRuntime, useStatusWatch } from '../pages/services';
import type { Navigate, ProjectTab } from '../app';

/** DASH-R2: what the add dialog needs to know about each card type. Every type has a layout for each of the three sizes. */
export const cardKinds: Record<DashboardCardType, { label: string; icon: IconName; initial: DashboardSize; needsProject: boolean }> = {
  'today-tasks': { label: '今日待办', icon: 'listChecks', initial: 'l', needsProject: false },
  project: { label: '项目', icon: 'folder', initial: 'l', needsProject: true },
  'project-services': { label: '项目服务', icon: 'server', initial: 'm', needsProject: true },
  'project-env': { label: '项目 env', icon: 'key', initial: 'm', needsProject: true },
  docker: { label: 'Docker', icon: 'box', initial: 'm', needsProject: false },
  'project-git': { label: '项目 Git', icon: 'branch', initial: 'm', needsProject: true },
  ports: { label: '端口占用', icon: 'link', initial: 'm', needsProject: false },
  brew: { label: 'Homebrew 服务', icon: 'server', initial: 'm', needsProject: false },
  command: { label: '自定义命令', icon: 'wrench', initial: 'm', needsProject: false },
};

/** `visible` is false while the card is scrolled out of view (DASH-R10). */
type CardProps<T extends DashboardCard = DashboardCard> = { card: T; navigate: Navigate; tools: ReactNode; visible: boolean };

export function CardContent({ card, layout = 'board', ...rest }: CardProps & { layout?: 'board' | 'wall' }) {
  return card.type === 'today-tasks' ? <TodayTasksCard card={card} {...rest} onWall={layout === 'wall'} />
    : card.type === 'docker' ? <DockerCard card={card} {...rest} />
      : card.type === 'ports' ? <PortsCard card={card} {...rest} />
        : card.type === 'brew' ? <BrewCard card={card} {...rest} />
          : card.type === 'command' ? <CommandCard card={card} {...rest} /> : <ProjectScopedCard card={card} {...rest} />;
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

/**
 * DASH-R9: a card never scrolls. Each size holds a known number of rows; when there are more, the last
 * row gives way to a count of what is left out.
 */
function fit<T>(items: readonly T[], rows: number): { shown: readonly T[]; more: number } {
  return items.length > rows ? { shown: items.slice(0, rows - 1), more: items.length - rows + 1 } : { shown: items, more: 0 };
}
function More({ count, onOpen }: { count: number; onOpen?: () => void }) {
  return count > 0 ? <button type="button" className="more-line" disabled={!onOpen} onClick={onOpen}>还有 {count} 项</button> : null;
}

/** The small size of most cards: one number to glance at, what it counts, and at most one thing that needs attention. */
function Figure({ value, label, note, tone = '' }: { value: ReactNode; label: string; note?: ReactNode; tone?: string }) {
  return <div className="dash-figure">
    <span className="dash-figure-value num">{value}</span>
    <span className="dash-figure-label"><span className={`status-dot ${tone}`} />{label}</span>
    {note && <span className="caption danger-text ellipsis">{note}</span>}
  </div>;
}

function useServiceCounts(projectId: string, watch: boolean) {
  const defs = useLive(() => api.services.list({ projectId }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === projectId) l(); })], [projectId]);
  const runtime = useRuntime(projectId);
  useStatusWatch(projectId, watch);
  const runtimes = (defs.data ?? []).flatMap((def) => runtime.map.get(def.id) ?? []);
  return { total: defs.data?.length, running: runtimes.filter(serviceRunning).length,
    failing: runtimes.filter((rt) => rt.orphans.length > 0 || serviceStatus(rt).tone === 'bad').length };
}
const servicesTone = (c: { running: number; failing: number }) => c.failing ? 'bad' : c.running ? 'ok' : '';

type ProjectCardData = Extract<DashboardCard, { projectId: string }>;
const projectTab: Record<ProjectCardData['type'], ProjectTab> = { project: 'overview', 'project-services': 'services', 'project-env': 'env', 'project-git': 'git' };
const projectSuffix: Record<ProjectCardData['type'], string> = { project: '', 'project-services': '服务', 'project-env': 'env', 'project-git': 'Git' };
/** Rows that fit under the header: one-line rows in the medium card, two-line rows in the large one. */
const STATUS_ROWS = { m: 4, l: 6 } as const;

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
  const { size } = card;
  const status = (show: 'all' | 'services' | 'env', limit: number, dense: boolean, empty: ReactNode = null) =>
    <ProjectStatus projectId={p.id} onOpen={open} interactive={card.interactive} watch={visible} show={show} limit={limit} dense={dense} empty={empty} />;
  return <Shell icon={kind.icon} title={card.type === 'project' ? p.name : <>{p.name}<span className="muted"> · {projectSuffix[card.type]}</span></>}
    onOpen={() => open(projectTab[card.type])} tools={tools} locked={!card.interactive}>
    {card.type === 'project' && (size === 's' ? <ProjectSmall projectId={p.id} services={status('services', 3, true)} />
      : <><div className="dash-stats"><ProjectStats projectId={p.id} /></div>{status('all', size === 'm' ? 3 : 5, size === 'm')}</>)}
    {card.type === 'project-services' && (size === 's' ? <ServicesFigure projectId={p.id} watch={visible} />
      : status('services', STATUS_ROWS[size], size === 'm', <p className="empty-inline">这个项目还没有服务</p>))}
    {/* A small env card still names the configs: two full rows fit, and that is the whole point of the card. */}
    {card.type === 'project-git' && <GitRows projectId={p.id} size={size} interactive={card.interactive} onOpen={() => open('git')} />}
    {card.type === 'project-env' && status('env', size === 's' ? 2 : STATUS_ROWS[size], size === 'm', <p className="empty-inline">这个项目还没有接管 env 文件</p>)}
  </Shell>;
}

function ServicesFigure({ projectId, watch }: { projectId: string; watch: boolean }) {
  const counts = useServiceCounts(projectId, watch);
  if (counts.total === undefined) return <Skeleton rows={1} />;
  if (!counts.total) return <p className="empty-inline">这个项目还没有服务</p>;
  return <Figure value={<>{counts.running}<span className="dash-figure-of">/{counts.total}</span></>} label="个服务在运行" tone={servicesTone(counts)}
    note={counts.failing > 0 && `${counts.failing} 个异常`} />;
}

/** The small project card is about its services: three one-line rows with their buttons, under the open-task count. */
function ProjectSmall({ projectId, services }: { projectId: string; services: ReactNode }) {
  const overview = useLive(() => api.projects.getOverview({ id: projectId }), [(l) => api.tasks.subscribe(l), (l) => api.milestones.subscribe(l)], [projectId]);
  const defs = useLive(() => api.services.list({ projectId }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === projectId) l(); })], [projectId]);
  if (!overview.data || !defs.data) return <Skeleton rows={1} />;
  // A project without services falls back to the one thing left to say about it.
  if (!defs.data.length) return <Figure value={overview.data.tasks.open} label="项未完成" />;
  return <>
    <div className="dash-stats"><span className="caption muted num">{overview.data.tasks.open} 项未完成</span></div>
    {services}
  </>;
}

/** DASH-R5: today's tasks first, then overdue ones; events and milestones stay on the today page. */
function TodayTasksCard({ card, navigate, tools, onWall }: CardProps & { onWall: boolean }) {
  useClock();
  const zone = currentZone(), today = todayIn(zone);
  const snap = useLive(() => api.schedule.today({ date: today, timeZone: zone }), [(l) => api.schedule.subscribe(l)], [today, zone]);
  const { run, pending } = useAction();
  const open = () => navigate({ page: 'today' });
  const entries = snap.data ? [...snap.data.todayTasks, ...snap.data.overdueTasks] : [];
  const overdue = snap.data?.overdueTasks.length ?? 0;
  const { shown, more } = onWall ? { shown: entries, more: 0 } : fit(entries, card.size === 'm' ? 4 : 10);
  const [title, setTitle] = useState('');
  async function addTask() {
    const text = title.trim();
    if (!text) return;
    const created = await run('create', () => api.tasks.create({ id: newTaskId(), title: text,
      planned: { kind: 'date', date: todayIn(currentZone()) } }), { onFail: snap.reload });
    if (created) setTitle('');
  }
  return <Shell icon="listChecks" title={<>今日待办{snap.data && card.size !== 's' && <span className="muted num"> {entries.length}</span>}</>} onOpen={open} tools={tools} locked={!card.interactive}>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.data && !snap.error && <Skeleton rows={card.size === 'l' ? 3 : 1} />}
    {snap.data && card.size === 's' && <Figure value={entries.length} label="项待处理" note={overdue > 0 && `${overdue} 项已过期`} />}
    {onWall && card.interactive && <form className="quick-add wall-task-add" onSubmit={event => {
      event.preventDefault();
      void addTask();
    }}>
      <input aria-label="新增今日待办" placeholder="添加待办，回车保存" value={title} maxLength={500} readOnly={pending.create}
        onChange={event => setTitle(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} />
      <button type="submit" className="btn btn-xs btn-icon btn-ghost" aria-label="添加待办" title="添加待办" disabled={!title.trim() || pending.create}
        onMouseDown={event => event.preventDefault()}><Icon name="plus" size={14} /></button>
    </form>}
    {!onWall && snap.data && card.size !== 's' && !entries.length && <p className="empty-inline">今天没有要处理的任务</p>}
    {card.size !== 's' && <ul className="plain-list">
      {shown.map(({ task, project }) => {
        const date = task.due ?? task.planned;
        const late = !!date && displayTaskDate(date, zone).date < today;
        return <li key={task.id} className="dash-task">
          {card.interactive
            ? <CheckButton done={false} pending={pending[task.id]} label={`完成 ${task.title}`}
              onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }), { onFail: snap.reload })} />
            : <span className="dash-bullet" aria-hidden />}
          <span className="grow ellipsis" title={task.title}>{task.title}</span>
          {late ? <span className="caption num danger-text">{taskDateLabel(date, zone, today)}</span>
            : project && <span className="caption muted ellipsis dash-task-project">{project.name}</span>}
        </li>;
      })}
    </ul>}
    {card.size !== 's' && <More count={more} onOpen={open} />}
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
  const { scope, size } = card;
  const all = snap.data?.state === 'ready' ? snap.data.containers : [];
  const mine = scope.kind === 'all' ? all : scope.kind === 'compose' ? all.filter((c) => c.composeProject === scope.project)
    : all.filter((c) => scope.names.includes(c.name));
  const missing = scope.kind === 'names' && snap.data?.state === 'ready' ? scope.names.filter((name) => !all.some((c) => c.name === name)) : [];
  // Running containers first, so what is cut off at the bottom is what matters least.
  const rows = [...[...mine].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running')), ...missing];
  const { shown, more } = fit(rows, size === 'l' ? STATUS_ROWS.l : STATUS_ROWS.m);
  const running = mine.filter((c) => c.state === 'running'), unhealthy = running.filter((c) => c.health === 'unhealthy').length;
  const call = (action: 'start' | 'stop' | 'restart', c: DockerContainer) => void run(c.id, () => api.docker[action]({ containerId: c.id })).then(snap.reload);
  return <Shell icon="box" title={scope.kind === 'compose' ? <>{scope.project}<span className="muted"> · Docker</span></> : 'Docker'} tools={tools} locked={!card.interactive}>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.data && !snap.error && <Skeleton rows={1} />}
    {snap.data?.state === 'not_installed' && <p className="empty-inline">这台电脑上没有找到 docker 命令</p>}
    {snap.data?.state === 'unavailable' && <p className="empty-inline" title={snap.data.message}>Docker 没有在运行</p>}
    {snap.data?.state === 'ready' && !rows.length && <p className="empty-inline">{scope.kind === 'compose' ? '这个 compose 项目现在没有容器' : '没有容器'}</p>}
    {rows.length > 0 && size === 's' && <Figure value={<>{running.length}<span className="dash-figure-of">/{rows.length}</span></>} label="个容器在运行"
      tone={unhealthy ? 'bad' : running.length ? 'ok' : ''} note={unhealthy > 0 && `${unhealthy} 个不健康`} />}
    {rows.length > 0 && size !== 's' && <div className={`project-status${size === 'm' ? ' dense' : ''}`}>
      {shown.map((c) => typeof c === 'string'
        ? <div key={c} className="project-status-row">
          <span className="project-status-main static">
            <span className="project-status-icon"><Icon name="box" size={14} /></span>
            <span className="project-status-text"><span className="ellipsis muted">{c}</span><span className="caption muted">容器不存在</span></span>
          </span>
        </div>
        : <div key={c.id} className="project-status-row">
          <span className="project-status-main static">
            <span className={`project-status-icon ${dockerTone(c)}`}><Icon name="box" size={14} /></span>
            <span className="project-status-text">
              <span className="ellipsis" title={`${c.name}（${c.image}）`}>{scope.kind === 'compose' ? c.composeService ?? c.name : c.name}</span>
              <span className="caption muted ellipsis" title={c.ports || undefined}>{c.status}</span>
            </span>
          </span>
          {card.interactive && c.state === 'running' && <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`重启 ${c.name}`} title="重启" disabled={pending[c.id]} onClick={() => call('restart', c)}><Icon name="rotate" size={14} /></button>}
          {card.interactive && <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`${c.state === 'running' ? '停止' : '启动'} ${c.name}`} title={c.state === 'running' ? '停止' : '启动'} disabled={pending[c.id]}
            onClick={() => call(c.state === 'running' ? 'stop' : 'start', c)}>{pending[c.id] ? <Spinner /> : <Icon name={c.state === 'running' ? 'square' : 'play'} size={14} />}</button>}
        </div>)}
      <More count={more} />
    </div>}
  </Shell>;
}

/** Shared by the cards that poll a local tool: refresh now and every `ms` while the card is on screen. */
function usePolling(reload: () => void, visible: boolean, ms: number) {
  useEffect(() => {
    if (!visible || !ms) return;
    reload();
    const timer = setInterval(reload, ms);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, ms]);
}

/** One row of the status-list look the service, env and Docker rows share. */
function StatusRow({ icon, tone, name, detail, mono, children }: { icon: IconName; tone: string; name: ReactNode; detail: ReactNode; mono?: boolean; children?: ReactNode }) {
  return <div className="project-status-row">
    <span className="project-status-main static">
      <span className={`project-status-icon ${tone}`}><Icon name={icon} size={14} /></span>
      <span className="project-status-text"><span className={`ellipsis${mono ? ' mono' : ''}`}>{name}</span><span className="caption muted ellipsis">{detail}</span></span>
    </span>
    {children}
  </div>;
}
const RowButton = ({ icon, label, busy, onClick }: { icon: IconName; label: string; busy?: boolean; onClick: () => void }) =>
  <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={label} title={label} disabled={busy} onClick={onClick}>{busy ? <Spinner /> : <Icon name={icon} size={14} />}</button>;

/** DASH-R14: each registered repository's branch and how far it is from its upstream; fetch, pull and push in place. */
function GitRows({ projectId, size, interactive, onOpen }: { projectId: string; size: DashboardSize; interactive: boolean; onOpen: () => void }) {
  const repos = useLive(() => api.git.list({ projectId }), [(l) => api.git.subscribe(l)], [projectId]);
  if (repos.error) return <p className="empty-inline">{errorText(repos.error)}</p>;
  if (!repos.data) return <Skeleton rows={1} />;
  if (!repos.data.length) return <p className="empty-inline">这个项目还没有登记 Git 仓库</p>;
  const { shown, more } = fit(repos.data, size === 's' ? 2 : STATUS_ROWS[size]);
  return <div className={`project-status${size === 'm' ? ' dense' : ''}`}>
    {shown.map((repo) => <GitRow key={repo.id} repo={repo} interactive={interactive} compact={size === 's'} onOpen={onOpen} />)}
    <More count={more} onOpen={onOpen} />
  </div>;
}

function GitRow({ repo, interactive, compact, onOpen }: { repo: GitRepository; interactive: boolean; compact: boolean; onOpen: () => void }) {
  const status = useLive(() => api.git.status({ repositoryId: repo.id }), [(l) => api.git.subscribe(l)], [repo.id]);
  const { run, pending } = useAction();
  const toast = useToast();
  const s = status.data;
  // Anything git wants decided (a pull strategy, a conflict, a rejection) is handled on the Git tab, not on a card.
  const act = (key: 'fetch' | 'pull' | 'push', done: string) => void run(key, () => api.git[key]({ repositoryId: repo.id })).then((result) => {
    if (!result) return;
    status.reload();
    if (result.kind === 'done') toast('success', done); else { toast('info', '这一步需要在 Git 页处理。'); onOpen(); }
  });
  const ready = s?.state === 'ready' ? s : undefined;
  const tone = !s ? '' : !ready ? 'bad' : ready.conflicted.length || ready.inProgress !== 'none' ? 'bad' : ready.dirty ? 'warn' : 'ok';
  const detail = !s ? '…' : !ready ? '仓库不可用' : [ready.branch ?? '游离 HEAD', ready.ahead ? `↑${ready.ahead}` : '', ready.behind ? `↓${ready.behind}` : '',
    ready.conflicted.length ? '有冲突' : ready.inProgress !== 'none' ? `${ready.inProgress} 进行中` : ready.dirty ? '有改动' : ''].filter(Boolean).join(' · ');
  const busy = pending.fetch || pending.pull || pending.push;
  return <StatusRow icon="branch" tone={tone} name={repo.name} detail={detail}>
    {interactive && ready && <>
      {!compact && <RowButton icon="refresh" label={`fetch ${repo.name}`} busy={busy} onClick={() => act('fetch', '已 fetch')} />}
      <RowButton icon="download" label={`pull ${repo.name}`} busy={busy} onClick={() => act('pull', '已 pull')} />
      <RowButton icon="upload" label={`push ${repo.name}`} busy={busy} onClick={() => act('push', '已推送')} />
    </>}
  </StatusRow>;
}

/** DASH-R11: who holds each watched port; ending the process asks first, because it cannot be undone. */
function PortsCard({ card, tools, visible }: CardProps<Extract<DashboardCard, { type: 'ports' }>>) {
  const usage = useLive(() => api.localTools.listPorts({ ports: card.ports }), [], [card.ports.join(',')]);
  const { run, pending } = useAction();
  const [ending, setEnding] = useState<{ port: number; listener: PortUsage['listeners'][number] }>();
  usePolling(usage.reload, visible, 5000);
  const rows = usage.data ?? [];
  const busy = rows.filter((row) => row.listeners.length > 0).length;
  const { shown, more } = fit(rows, card.size === 'l' ? STATUS_ROWS.l : STATUS_ROWS.m);
  return <Shell icon="link" title="端口" tools={tools} locked={!card.interactive}>
    {usage.error && <p className="empty-inline">{errorText(usage.error)}</p>}
    {!usage.data && !usage.error && <Skeleton rows={1} />}
    {usage.data && card.size === 's' && <Figure value={<>{busy}<span className="dash-figure-of">/{rows.length}</span></>} label="个端口在监听" tone={busy ? 'ok' : ''} />}
    {usage.data && card.size !== 's' && <div className={`project-status${card.size === 'm' ? ' dense' : ''}`}>
      {shown.map(({ port, listeners }) => {
        const first = listeners[0];
        return <StatusRow key={port} icon="link" tone={first ? 'ok' : ''} mono name={port}
          detail={first ? `${first.command}（PID ${first.pid}）${listeners.length > 1 ? ` 等 ${listeners.length} 个进程` : ''}` : '空闲'}>
          {card.interactive && first && <RowButton icon="x" label={`结束占用 ${port} 的进程`} busy={pending[port]} onClick={() => setEnding({ port, listener: first })} />}
        </StatusRow>;
      })}
      <More count={more} />
    </div>}
    {ending && <Dialog title={`结束占用 ${ending.port} 端口的进程？`}
      description={`${ending.listener.command}（PID ${ending.listener.pid}）会收到结束信号。进程里没保存的内容会丢失，这一步不能撤销。`}
      onClose={() => setEnding(undefined)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setEnding(undefined)}>取消</button>
        <button type="button" className="btn btn-danger" onClick={() => { const target = ending; setEnding(undefined);
          void run(String(target.port), () => api.localTools.endPortProcess({ port: target.port, pid: target.listener.pid }), { success: '已发送结束信号' }).then(usage.reload); }}>结束进程</button>
      </>} />}
  </Shell>;
}

const brewStatus: Record<string, { tone: string; text: string }> = {
  started: { tone: 'ok', text: '运行中' }, scheduled: { tone: 'warn', text: '已计划' }, error: { tone: 'bad', text: '出错' },
  stopped: { tone: '', text: '已停止' }, none: { tone: '', text: '未运行' },
};
const brewLook = (service: BrewService) => brewStatus[service.status] ?? { tone: '', text: service.status };

/** DASH-R12: Homebrew services, running ones first; an empty `names` lists them all. */
function BrewCard({ card, tools, visible }: CardProps<Extract<DashboardCard, { type: 'brew' }>>) {
  const snap = useLive(() => api.localTools.listBrewServices(), [], []);
  const { run, pending } = useAction();
  usePolling(snap.reload, visible, 10_000);
  const all = snap.data?.state === 'ready' ? snap.data.services : [];
  const mine = (card.names.length ? all.filter((service) => card.names.includes(service.name)) : all)
    .slice().sort((a, b) => Number(b.status === 'started') - Number(a.status === 'started'));
  const running = mine.filter((service) => service.status === 'started').length, broken = mine.filter((service) => service.status === 'error').length;
  const { shown, more } = fit(mine, card.size === 'l' ? STATUS_ROWS.l : STATUS_ROWS.m);
  const call = (service: BrewService, action: 'start' | 'stop' | 'restart') => void run(service.name, () => api.localTools.brewAction({ name: service.name, action })).then(snap.reload);
  return <Shell icon="server" title="Homebrew" tools={tools} locked={!card.interactive}>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.data && !snap.error && <Skeleton rows={1} />}
    {snap.data?.state === 'not_installed' && <p className="empty-inline">这台电脑上没有找到 brew 命令</p>}
    {snap.data?.state === 'unavailable' && <p className="empty-inline" title={snap.data.message}>读不到 Homebrew 服务</p>}
    {snap.data?.state === 'ready' && !mine.length && <p className="empty-inline">没有 Homebrew 服务</p>}
    {mine.length > 0 && card.size === 's' && <Figure value={<>{running}<span className="dash-figure-of">/{mine.length}</span></>} label="个服务在运行"
      tone={broken ? 'bad' : running ? 'ok' : ''} note={broken > 0 && `${broken} 个出错`} />}
    {mine.length > 0 && card.size !== 's' && <div className={`project-status${card.size === 'm' ? ' dense' : ''}`}>
      {shown.map((service) => {
        const up = service.status === 'started';
        return <StatusRow key={service.name} icon="server" tone={brewLook(service).tone} name={service.name} detail={brewLook(service).text}>
          {card.interactive && up && <RowButton icon="rotate" label={`重启 ${service.name}`} busy={pending[service.name]} onClick={() => call(service, 'restart')} />}
          {card.interactive && <RowButton icon={up ? 'square' : 'play'} label={`${up ? '停止' : '启动'} ${service.name}`} busy={pending[service.name]} onClick={() => call(service, up ? 'stop' : 'start')} />}
        </StatusRow>;
      })}
      <More count={more} />
    </div>}
  </Shell>;
}

const COMMAND_LINES = { s: 5, m: 5, l: 17 } as const;

/** DASH-R13: the tail of a command's output. It runs when the card first shows, on its interval, and when asked. */
function CommandCard({ card, tools, visible }: CardProps<Extract<DashboardCard, { type: 'command' }>>) {
  const [result, setResult] = useState<CommandRun>();
  const [failure, setFailure] = useState<string>();
  const [running, setRunning] = useState(false);
  const runNow = () => {
    setRunning(true);
    void api.localTools.runCommand({ command: card.command, projectId: card.projectId }).then((r) => {
      setRunning(false);
      if (r.ok) { setResult(r.value); setFailure(undefined); } else setFailure(errorText(r.error));
    });
  };
  // A changed command or directory is a different question; show its answer, not the old one.
  useEffect(() => { setResult(undefined); setFailure(undefined); if (visible) runNow(); }, [card.command, card.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!visible) return;
    if (!result && !failure && !running) runNow();
    if (!card.intervalSeconds) return;
    const timer = setInterval(runNow, card.intervalSeconds * 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, card.intervalSeconds, card.command, card.projectId]);
  const lines = (result?.output ?? '').replace(/\n$/, '').split('\n');
  const tail = lines.slice(-COMMAND_LINES[card.size]).join('\n');
  const bad = !!result && (result.timedOut || result.exitCode !== 0);
  return <Shell icon="wrench" title={card.title} tools={tools} locked={!card.interactive}>
    <pre className="dash-output" data-selectable title={card.command}>{failure ?? (result ? tail || '（没有输出）' : '正在执行…')}</pre>
    <div className="dash-output-foot">
      <span className={`caption ${bad || failure ? 'danger-text' : 'muted'} num ellipsis`}>{failure ? '没有执行' : !result ? '' : result.timedOut ? '超过 10 秒，已中止' : `退出码 ${result.exitCode ?? '未知'} · ${new Date(result.ranAt).toLocaleTimeString('zh-CN', { hour12: false })}`}</span>
      <RowButton icon="refresh" label="重新执行" busy={running} onClick={runNow} />
    </div>
  </Shell>;
}
