import { usePageEnabled } from '../lib/navigation';
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { newProjectId, projectCategories } from '../../contracts/organization';
import type { Project } from '../../contracts/organization';
import type { EnvTarget } from '../../contracts/env';
import { newMilestoneId } from '../../contracts/milestones';
import { newProjectDocumentId, type DocumentCategory } from '../../contracts/project-content';
import { DocumentTree, listDirectoryDocuments } from '../components/document-tree';
import { DocumentActions, DocumentCategoryOptions, DocumentSearch, useDocumentFilters } from '../components/project-knowledge-docs';
import { DocumentVersionHistory } from './document-version-history';
import { ProjectDocumentImport } from './project-document-import';
import { DocumentLinkedApis } from './project-knowledge-apis';
import type { ContentOwner, ProjectDocument, ProjectDocumentSummary } from '../../contracts/project-content';
import { newAttachmentId } from '../../contracts/task-notes';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { daysBetween, displayTaskDate, relativeDay, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { NotesEditor } from '../components/notes';
import { ProjectTableDialog } from './tables';
import { NameDialog, ProjectTasks } from './todo';
import { EnvPanel, TargetView, appliedState, targetStatus, useEnvApplied } from './env';
import { ServicesPanel, serviceRunning, serviceStatus, useRuntime, useStatusWatch } from './services';
import { GitPanel } from './git';
import { ProjectLinksSection } from './project-links';
import { DirectoryPicker, ProjectDirectoryBar, applyNewProjectDirectory, directoryName } from './project-directory';
import type { ChosenDirectory } from './project-directory';
import type { WorkspaceTab, WorkspaceTarget, ProjectGroup } from '../../contracts/project-groups';
import { ProjectGroupDialog } from '../workspace/project-group-dialog';
import type { Navigate, ProjectTab } from '../app';

type Category = Project['category'];
const categories = Object.entries(projectCategories) as Array<[Category, string]>;

const SIDEBAR_KEY = 'reipanel.projects.sidebar';
function readSidebar(): boolean {
  try { return localStorage.getItem(SIDEBAR_KEY) !== 'closed'; } catch { return true; }
}

export function ProjectsPage({
  zone,
  projectId,
  tab = 'overview',
  navigate,
  onEnterWorkspace,
}: {
  zone: string;
  projectId?: string;
  tab?: ProjectTab;
  navigate: Navigate;
  onEnterWorkspace?: (target: WorkspaceTarget, tab?: WorkspaceTab) => void;
}) {
  const [sidebar, setSidebar] = useState(readSidebar);
  const toggle = (open: boolean) => { setSidebar(open); try { localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed'); } catch { /* per-viewer convenience only */ } };
  if (!projectId) return <ProjectList navigate={navigate} onEnterWorkspace={onEnterWorkspace} />;
  return <>
    {sidebar && <ProjectSidebar current={projectId} tab={tab} navigate={navigate} onCollapse={() => toggle(false)} />}
    <ProjectDetail key={projectId} zone={zone} projectId={projectId} tab={tab} navigate={navigate} onEnterWorkspace={onEnterWorkspace} onExpand={sidebar ? undefined : () => toggle(true)} />
  </>;
}

/** PROJECT-R43: switches between active projects without leaving the current tab. */
function ProjectSidebar({ current, tab, navigate, onCollapse }: { current: string; tab: ProjectTab; navigate: Navigate; onCollapse: () => void }) {
  const page = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  return <aside className="project-side" aria-label="项目">
    <div className="project-side-head">
      <button type="button" className="project-side-item grow" onClick={() => navigate({ page: 'projects' })}><Icon name="logo" size={14} />全部项目</button>
      <button type="button" className="btn btn-sm btn-ghost subtle" aria-label="收起项目列表" title="收起项目列表" onClick={onCollapse}><Icon name="chevronLeft" /></button>
    </div>
    {page.error && <p className="caption muted" style={{ padding: '0 10px' }}>{errorText(page.error)}</p>}
    <nav className="project-side-list" aria-label="进行中的项目">
      {(page.data?.items ?? []).map((p) => <button key={p.id} type="button" className="project-side-item" title={p.name}
        aria-current={p.id === current ? 'page' : undefined} onClick={() => navigate({ page: 'projects', projectId: p.id, tab })}>
        <span className="grow ellipsis">{p.name}</span><ServiceDot projectId={p.id} />
      </button>)}
    </nav>
  </aside>;
}

/** Last known state only: the sidebar does not start port or status checks for every project. */
function ServiceDot({ projectId }: { projectId: string }) {
  const runtimes = [...useRuntime(projectId).map.values()];
  if (runtimes.some((rt) => rt.orphans.length > 0 || serviceStatus(rt).tone === 'bad')) return <span className="status-dot bad" role="img" aria-label="有服务异常" />;
  if (runtimes.some(serviceRunning)) return <span className="status-dot ok" role="img" aria-label="有服务在运行" />;
  return null;
}

function ProjectList({
  navigate,
  onEnterWorkspace,
}: {
  navigate: Navigate;
  onEnterWorkspace?: (target: WorkspaceTarget, tab?: WorkspaceTab) => void;
}) {
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [category, setCategory] = useState<Category | null>(null);
  const [creating, setCreating] = useState(false);
  const [groupDialog, setGroupDialog] = useState<'create' | ProjectGroup | null>(null);
  const toast = useToast();
  const page = useLive(() => api.projects.list({ status, category, limit: 200 }), [(l) => api.projects.subscribe(l)], [status, category]);
  const allActive = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  const groupsClient = api.projectGroups;
  const groupsState = useLive(
    () => (groupsClient ? groupsClient.list() : Promise.resolve({ ok: true as const, value: [] as ProjectGroup[] })),
    groupsClient ? [(l) => groupsClient.subscribe(() => l())] : [],
    [],
  );
  const groups = groupsState.data ?? [];
  const activeProjects = allActive.data?.items ?? [];
  const activeById = new Map(activeProjects.map((p) => [p.id, p]));

  return <div className="page">
    <div className="page-inner narrow">
      <header className="page-head">
        <div>
          <h1 className="page-title">项目</h1>
          <p className="page-desc">软件开发、学习、旅行……每件持续一段时间的事都可以是一个项目；多仓库前后端可编为项目组</p>
        </div>
        <div className="head-actions">
          <div className="segmented" role="group" aria-label="状态">
            <button type="button" aria-pressed={status === 'active'} onClick={() => setStatus('active')}>进行中</button>
            <button type="button" aria-pressed={status === 'archived'} onClick={() => setStatus('archived')}>已归档</button>
          </div>
          {groupsClient && status === 'active' && (
            <button type="button" className="btn btn-secondary" onClick={() => setGroupDialog('create')}>
              <Icon name="folderTree" />新建项目组
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />新建项目</button>
        </div>
      </header>
      <div className="field-row">
        <button type="button" className="chip" aria-pressed={category === null} onClick={() => setCategory(null)}>全部分类</button>
        {categories.map(([c, label]) => <button key={c} type="button" className="chip" aria-pressed={category === c} onClick={() => setCategory(c)}>{label}</button>)}
      </div>
      {groupsClient && status === 'active' && category === null && groups.length > 0 && (
        <section className="ws-groups-section" aria-label="项目组">
          <div className="ws-groups-head">
            <h2 className="ws-groups-title"><Icon name="folderTree" size={16} />项目组</h2>
            <span className="caption muted">进入项目视角后可在组内前后端仓库、服务、接口、数据库与终端间一键切换</span>
          </div>
          <div className="project-grid">
            {groups.map((group) => {
              const members = group.projectIds.flatMap((id) => {
                const p = activeById.get(id);
                return p ? [p] : [];
              });
              const primary = activeById.get(group.primaryProjectId) ?? members[0];
              return (
                <article key={group.id} className="ws-group-card">
                  <div className="ws-group-card-top">
                    <div className="ws-group-card-title">
                      <span className="ellipsis" title={group.name}>{group.name}</span>
                      <span className="badge">{members.length} 个项目</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost btn-icon subtle"
                      aria-label={`编辑项目组 ${group.name}`}
                      title="编辑项目组"
                      onClick={() => setGroupDialog(group)}
                    >
                      <Icon name="pencil" size={14} />
                    </button>
                  </div>
                  <div className="ws-group-card-members">
                    {members.length > 0 ? (
                      members.map((m) => (
                        <span key={m.id} className={`badge${primary?.id === m.id ? ' badge-accent' : ''}`}>
                          {primary?.id === m.id ? `主 · ${m.name}` : m.name}
                        </span>
                      ))
                    ) : (
                      <span className="caption muted">组内项目均已归档</span>
                    )}
                  </div>
                  <div className="ws-group-card-foot">
                    <span className="caption muted">默认归属：{primary?.name ?? '无可用主项目'}</span>
                    {onEnterWorkspace && members.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => onEnterWorkspace({ kind: 'group', groupId: group.id })}
                      >
                        <Icon name="folderTree" size={14} />进入项目视角
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      {page.error && <LoadError message={errorText(page.error)} onRetry={page.reload} />}
      {!page.data && !page.error && <Skeleton rows={3} />}
      {page.data && <div className="project-grid">
        {page.data.items.map((p) => <ProjectCard key={p.id} project={p}
          onOpen={(tab) => navigate({ page: 'projects', projectId: p.id, tab })}
          onEnterWorkspace={p.status === 'active' && onEnterWorkspace ? () => onEnterWorkspace({ kind: 'project', projectId: p.id }) : undefined} />)}
      </div>}
      {page.data && !page.data.items.length && <div className="empty"><Icon name="folder" size={40} />
        <p>{status === 'archived' ? '没有已归档的项目' : '还没有项目，新建一个开始吧'}</p></div>}
    </div>
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} onCreated={(id) => navigate({ page: 'projects', projectId: id })} />}
    {groupDialog && groupsClient && (
      <ProjectGroupDialog
        initial={groupDialog === 'create' ? undefined : groupDialog}
        projects={activeProjects}
        onClose={() => setGroupDialog(null)}
        onSave={async (payload) => {
          const r = groupDialog === 'create' ? await groupsClient.create(payload) : await groupsClient.update(payload);
          if (!r.ok) {
            toast('error', errorText(r.error));
            return false;
          }
          toast('success', groupDialog === 'create' ? '项目组已创建' : '项目组已保存');
          groupsState.reload();
          if (groupDialog === 'create' && onEnterWorkspace) {
            onEnterWorkspace({ kind: 'group', groupId: r.value.id });
          }
          return true;
        }}
        onDelete={
          groupDialog === 'create'
            ? undefined
            : async (id) => {
                const r = await groupsClient.delete({ id });
                if (!r.ok) {
                  toast('error', errorText(r.error));
                  return false;
                }
                toast('success', '已解散项目组，原项目数据均完整保留');
                groupsState.reload();
                return true;
              }
        }
      />
    )}
  </div>;
}

function ProjectCard({ project, onOpen, onEnterWorkspace }: { project: Project; onOpen: (tab?: ProjectTab) => void; onEnterWorkspace?: () => void }) {
  return <article className="project-card">
    <div className="project-card-top-bar">
      <button type="button" className="project-card-head grow" onClick={() => onOpen()}>
        <span className="title-row"><span className="card-title project-card-title grow ellipsis">{project.name}</span><span className="badge">{projectCategories[project.category]}</span></span>
        <ProjectStats projectId={project.id} />
      </button>
      {onEnterWorkspace && (
        <button type="button" className="btn btn-xs btn-secondary project-card-ws-btn" title="在项目视角打开全部模块" onClick={onEnterWorkspace}>
          <Icon name="folderTree" size={12} />项目视角
        </button>
      )}
    </div>
    {project.status === 'active' && <ProjectStatus projectId={project.id} onOpen={onOpen} />}
  </article>;
}

/** PROJECT-R30 counts as one line and a progress bar; also the top of the board's project card. */
export function ProjectStats({ projectId }: { projectId: string }) {
  const overview = useLive(() => api.projects.getOverview({ id: projectId }),
    [(l) => api.tasks.subscribe(l), (l) => api.milestones.subscribe(l)], [projectId]);
  const o = overview.data;
  return <>
    <span className="caption muted num">{o ? `${o.tasks.open} 项未完成 · ${o.milestones.achieved}/${o.milestones.total} 个里程碑达成` : '…'}</span>
    {o && o.tasks.total > 0 && <span className="progress"><span style={{ width: `${Math.round(o.tasks.completed / o.tasks.total * 100)}%` }} /></span>}
  </>;
}

/**
 * PROJECT-R44: services start and stop in place and open their tab; env files open a dialog with the full env controls.
 * Board cards (DASH-R5, R6) narrow it with `show`, and a read-only card passes `interactive={false}`: no buttons, env rows open the tab.
 */
export function ProjectStatus({ projectId, onOpen, show = 'all', interactive = true, empty = null, dense = false, watch = true, limit = Infinity }: { projectId: string; onOpen: (tab: ProjectTab) => void;
  show?: 'all' | 'services' | 'env'; interactive?: boolean; empty?: ReactNode;
  /** DASH-R9: one line per row, and at most `limit` rows with the rest counted on the last one. DASH-R10: an off-screen card stops asking for checks. */
  dense?: boolean; watch?: boolean; limit?: number }) {
  const projectsEnabled = usePageEnabled('projects');
  const defs = useLive(() => api.services.list({ projectId }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === projectId) l(); })], [projectId]);
  const targets = useLive(() => api.env.listTargets({ projectId }), [(l) => api.env.subscribe(l)], [projectId]);
  const runtime = useRuntime(projectId);
  const { run, pending } = useAction();
  useStatusWatch(projectId, watch && show !== 'env');
  const allServices = show === 'env' ? [] : defs.data ?? [], allFiles = show === 'services' ? [] : targets.data ?? [];
  // The "more" line takes a row of its own, so it replaces the last one that would have fit.
  const total = allServices.length + allFiles.length, room = total > limit ? limit - 1 : total;
  const services = allServices.slice(0, room), files = allFiles.slice(0, room - services.length);
  const error = (show !== 'env' && defs.error) || (show !== 'services' && targets.error) || undefined;
  if (!error && !services.length && !files.length) return (show === 'env' || defs.data) && (show === 'services' || targets.data) ? empty : null;
  return <div className={`project-status${dense ? ' dense' : ''}`}>
    {error && <span className="caption muted">{errorText(error)}</span>}
    {services.map((def) => {
      const rt = runtime.map.get(def.id);
      const st = rt ? serviceStatus(rt) : { tone: '', text: '…' };
      const up = !!rt && serviceRunning(rt);
      const busy = pending[def.id] || rt?.run.state === 'stopping' || (!!rt?.background && rt.background.phase !== 'idle');
      const call = (action: 'start' | 'stop' | 'restart') => void run(def.id, () => api.services[action]({ serviceId: def.id }), { onFail: runtime.reload });
      return <div key={def.id} className="project-status-row">
        <button type="button" className="project-status-main" disabled={!projectsEnabled} onClick={() => onOpen('services')}>
          <span className={`project-status-icon ${st.tone}`}><Icon name="server" size={14} /></span>
          <span className="project-status-text">
            <span className="ellipsis" title={def.name}>{def.name}</span>
            <span className="caption muted ellipsis">{st.text}{def.ports.length > 0 && <span className="mono"> · {def.ports.join(', ')}</span>}</span>
          </span>
        </button>
        {interactive && up && <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`重启 ${def.name}`} title="重启" disabled={busy} onClick={() => call('restart')}><Icon name="rotate" size={14} /></button>}
        {!interactive ? null : up
          ? <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`停止 ${def.name}`} title="停止" disabled={busy} onClick={() => call('stop')}>
            {busy ? <Spinner /> : <Icon name="square" size={14} />}</button>
          : <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label={`启动 ${def.name}`} title={rt?.orphans.length ? '先在服务页处理遗留进程' : '启动'}
            disabled={busy || !rt || rt.orphans.length > 0} onClick={() => call('start')}>{busy ? <Spinner /> : <Icon name="play" size={14} />}</button>}
      </div>;
    })}
    {files.map((target) => <EnvStatusRow key={target.id} target={target} onOpen={interactive ? undefined : () => onOpen('env')} />)}
    {total > room && <button type="button" className="more-line" disabled={!projectsEnabled} onClick={() => onOpen(services.length < allServices.length ? 'services' : 'env')}>还有 {total - room} 项</button>}
  </div>;
}

/** The row shows what the file holds; every env operation happens in the dialog, which is the env tab's own view of this file. With `onOpen` the row only navigates. */
function EnvStatusRow({ target, onOpen }: { target: EnvTarget; onOpen?: () => void }) {
  const projectsEnabled = usePageEnabled('projects');
  const configs = useLive(() => api.env.listConfigs({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const applied = useEnvApplied(target.id);
  const [open, setOpen] = useState(false);
  // File problems come first; otherwise say what the file holds.
  const problem = targetStatus(target);
  const now = applied.data !== undefined ? appliedState(target, applied.data, configs.data) : undefined;
  const st = problem.tone === 'ok' && now ? now : problem;
  const active = st === now ? now.active : [];
  // The last two path segments are enough to tell frontend/.env from backend/.env.
  const short = target.displayPath.split('/').slice(-2).join('/');
  return <div className="project-status-row">
    <button type="button" className="project-status-main" disabled={!!onOpen && !projectsEnabled} aria-haspopup={onOpen ? undefined : 'dialog'} onClick={onOpen ?? (() => setOpen(true))}>
      <span className={`project-status-icon ${st.tone}`}><Icon name="key" size={14} /></span>
      <span className="project-status-text">
        <span className="mono ellipsis" title={target.displayPath}>{short}</span>
        {active.length > 0
          ? <span className="project-status-chips" title={st.text}>{active.map((id) => <span key={id} className="badge badge-accent">{configs.data?.find((c) => c.id === id)?.name ?? '已删除的配置'}</span>)}</span>
          : <span className="caption muted ellipsis" title={st.text}>{st.text}</span>}
      </span>
    </button>
    {open && <Dialog wide title={short} description={target.displayPath} onClose={() => setOpen(false)}
      footer={<button type="button" className="btn btn-secondary" data-close onClick={() => setOpen(false)}>完成</button>}>
      <div className="stack-16"><TargetView target={target} /></div>
    </Dialog>}
  </div>;
}

export function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState<Category>('software');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [directory, setDirectory] = useState<ChosenDirectory>();
  const [id] = useState(newProjectId);
  const toast = useToast();
  const pick = (value?: ChosenDirectory) => {
    setDirectory(value);
    // The folder name is the usual project name; a typed name is kept.
    if (value && !name.trim()) setName(directoryName(value.displayPath));
  };
  const submit = async () => {
    if (!name.trim()) { setError('请输入项目名称。'); return; }
    setSaving(true);
    let r = await api.projects.create({ id, name: name.trim(), category });
    // A lost reply may still have created it; the id was generated once, so read it back instead of creating again.
    if (!r.ok && (r.error.code === 'OUTCOME_UNKNOWN' || r.error.code === 'PROJECT_ALREADY_EXISTS')) {
      const check = await api.projects.get({ id });
      if (check.ok) r = check;
    }
    if (!r.ok) { setSaving(false); setError(errorText(r.error)); return; }
    if (directory) await applyNewProjectDirectory(r.value.id, directory, toast);
    setSaving(false);
    onClose(); onCreated(r.value.id);
  };
  return <Dialog title="新建项目" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>{saving && <Spinner />}创建项目</button>
  </>}>
    <form className="field" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="field-label" htmlFor="project-name">名称</label>
      <input id="project-name" className="input full" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="比如：日语 N2 备考" />
    </form>
    <div className="field">
      <span className="field-label">分类</span>
      <div className="segmented" role="group" aria-label="分类">
        {categories.map(([c, label]) => <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}>{label}</button>)}
      </div>
    </div>
    <DirectoryPicker key={category === 'software' ? 'open' : 'optional'} value={directory} onChange={pick} optional={category !== 'software'} />
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

/** PROJECT-R35: pins the project to the screen-edge dock; the list lives in a local file, not the database. */
function DockPinButton({ projectId }: { projectId: string }) {
  const pins = useLive(() => api.dock.getPins(), [(l) => api.dock.subscribe(l)], []);
  const { run, pending } = useAction();
  if (!pins.data) return null;
  const pinned = pins.data.projectIds.includes(projectId);
  return <button type="button" className="btn btn-ghost subtle" aria-pressed={pinned} disabled={pending.pin}
    onClick={() => void run('pin', () => api.dock.setPinned({ projectId, pinned: !pinned }),
      { success: pinned ? '已从屏幕边缘取消固定' : '已固定到屏幕边缘', onFail: pins.reload })}>
    {pending.pin ? <Spinner /> : <Icon name="pin" />}{pinned ? '取消固定' : '固定到边缘'}</button>;
}

function ProjectDetail({
  zone,
  projectId,
  tab,
  navigate,
  onEnterWorkspace,
  onExpand,
}: {
  zone: string;
  projectId: string;
  tab: ProjectTab;
  navigate: Navigate;
  onEnterWorkspace?: (target: WorkspaceTarget, tab?: WorkspaceTab) => void;
  onExpand?: () => void;
}) {
  const httpEnabled=usePageEnabled('http');
  const project = useLive(() => api.projects.get({ id: projectId }), [(l) => api.projects.subscribe(l)], [projectId]);
  // The tab lives in the route so switching projects from the sidebar keeps it (PROJECT-R43).
  const setTab = (next: ProjectTab) => navigate({ page: 'projects', projectId, tab: next });
  const [dialog, setDialog] = useState<'rename' | 'archive'>();
  const { run, pending } = useAction();
  const p = project.data;
  // The sidebar carries “全部项目” while it is open.
  const back = onExpand && <div style={{ display: 'flex', gap: 4, marginLeft: -8 }}>
    <button type="button" className="btn btn-sm btn-ghost subtle" aria-label="展开项目列表" title="展开项目列表" onClick={onExpand}><Icon name="chevronRight" /></button>
    <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => navigate({ page: 'projects' })}><Icon name="arrowLeft" />全部项目</button>
  </div>;
  if (!p) return <div className="page"><div className="page-inner narrow">{back}
    {project.error ? <LoadError message={errorText(project.error)} onRetry={project.reload} /> : <Skeleton rows={4} />}</div></div>;
  const archived = p.status === 'archived';
  const tabs: Array<[ProjectTab, string, IconName]> = [['overview', '概览', 'logo'], ['tasks', '任务', 'listChecks'], ['docs', '文档', 'book'],
    ['env', 'env', 'key'], ['services', '服务', 'server'], ['git', 'Git', 'branch']];
  return <div className={tab==='docs'?'page doc-page':'page'}>
    <div className="page-inner narrow">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {back}
        <header className="page-head">
          <div>
            <div className="title-row">
              <h1 className="page-title" data-selectable>{p.name}</h1>
              <select className="select" aria-label="项目分类" style={{ height: 24, fontSize: 12, borderRadius: 'var(--radius-4xl)' }} value={p.category}
                disabled={pending.category} onChange={(e) => void run('category', () => api.projects.update({ id: p.id, expectedRevision: p.revision, changes: { category: e.target.value as Category } }), { onFail: project.reload })}>
                {categories.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
              </select>
              {archived && <span className="badge badge-outline">已归档</span>}
            </div>
            {archived && <p className="page-desc">已归档：任务、日程和里程碑不会出现在今日和日常列表里，资料仍可编辑。</p>}
            <ProjectDirectoryBar projectId={p.id} revision={p.revision} />
          </div>
          <div className="head-actions">
            {!archived && onEnterWorkspace && (
              <button type="button" className="btn btn-primary" onClick={() => onEnterWorkspace({ kind: 'project', projectId: p.id }, tab)}>
                <Icon name="folderTree" />项目视角
              </button>
            )}
            {httpEnabled && api.http && <button className="btn btn-secondary" onClick={() => navigate({page:'http',projectId:p.id})}><Icon name="link" />项目接口</button>}
            {!archived && <DockPinButton projectId={p.id} />}
            <button type="button" className="btn btn-ghost subtle" onClick={() => setDialog('rename')}><Icon name="pencil" />改名</button>
            <button type="button" className="btn btn-ghost subtle" onClick={() => setDialog('archive')}><Icon name="archive" />{archived ? '取消归档' : '归档项目'}</button>
          </div>
        </header>
      </div>
      <div className="page-tabs" role="tablist" aria-label="项目内容">
        {tabs.map(([id, label, icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id}
          onClick={() => setTab(id)}><Icon name={icon} size={14} />{label}</button>)}
      </div>
      <div key={tab} className="swap-in stack">
        {tab === 'overview' && <Overview project={p} zone={zone} onOpenDocs={() => setTab('docs')} navigate={navigate} />}
        {tab === 'tasks' && <ProjectTasks projectId={p.id} projectName={p.name} zone={zone} />}
        {tab === 'docs' && <Documents projectId={p.id} zone={zone} />}
        {tab === 'env' && <EnvPanel projectId={p.id} />}
        {tab === 'services' && <ServicesPanel projectId={p.id} archived={archived} />}
        {tab === 'git' && <GitPanel projectId={p.id} />}
      </div>
    </div>
    {dialog === 'rename' && <NameDialog title="项目改名" label="项目名称" confirm="保存" initial={p.name} onClose={() => setDialog(undefined)}
      onSubmit={(name) => api.projects.update({ id: p.id, expectedRevision: p.revision, changes: { name } })} />}
    {dialog === 'archive' && <Dialog title={archived ? '取消归档这个项目？' : '归档这个项目？'}
      description={archived ? '恢复后，项目里的任务会按原来的日期重新出现在今日和日历中。' : '归档后，这个项目的任务、日程和里程碑会从今日页和日常列表隐藏，日历默认也不显示；记录都会保留，随时可以恢复。'}
      onClose={() => setDialog(undefined)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setDialog(undefined)}>取消</button>
        <button type="button" className="btn btn-primary" disabled={pending.archive} onClick={() => void run('archive',
          () => api.projects.setArchived({ id: p.id, expectedRevision: p.revision, archived: !archived }), { onFail: project.reload, success: archived ? '项目已恢复' : '项目已归档' })
          .then(() => setDialog(undefined))}>{pending.archive && <Spinner />}{archived ? '取消归档' : '归档'}</button>
      </>} />}
  </div>;
}

function Overview({ project, zone, onOpenDocs, navigate }: { project: Project; zone: string; onOpenDocs: () => void; navigate: Navigate }) {
  const tablesEnabled = usePageEnabled('tables');
  const today = todayIn(zone);
  const overview = useLive(() => api.projects.getOverview({ id: project.id }),
    [(l) => api.tasks.subscribe(l), (l) => api.milestones.subscribe(l), (l) => api.projects.subscribe(l)], [project.id]);
  const milestones = useLive(() => api.milestones.list({ projectId: project.id, limit: 200 }), [(l) => api.milestones.subscribe(l)], [project.id]);
  const note = useLive(() => api.projectContent.getNote({ projectId: project.id }), [(l) => api.projects.subscribe(l)], [project.id]);
  const docs = useLive(() => api.projectContent.listDocuments({ projectId: project.id, limit: 5 }), [(l) => api.projectContent.subscribe(l)], [project.id]);
  const { run, pending } = useAction();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const o = overview.data;
  const ms = [...(milestones.data?.items ?? [])].sort((a, b) => (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999'));
  const owner: ContentOwner = { kind: 'project', id: project.id };
  const previewImage = useProjectImagePreview('project', project.id);
  return <>
    <div className="stat-grid">
      {([['未完成任务', o?.tasks.open], ['已完成任务', o?.tasks.completed], ['已达成里程碑', o ? `${o.milestones.achieved}` : undefined]] as const).map(([label, value], i) =>
        <div key={label} className="card"><div className="caption muted">{label}</div>
          <div className="stat-value num">{value ?? '–'}{i === 2 && o && <span className="muted" style={{ fontSize: 14, fontWeight: 400 }}> / {o.milestones.total}</span>}</div></div>)}
    </div>
    <div className="columns">
      <div className="col-main">
        <section className="card-soft" aria-labelledby="h-ms">
          <div className="card-head">
            <h2 id="h-ms" className="card-title">里程碑</h2>
            <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => setAdding(true)}><Icon name="plus" size={14} />添加里程碑</button>
          </div>
          {milestones.error && <LoadError message={errorText(milestones.error)} onRetry={milestones.reload} />}
          <ol className="plain-list">
            {ms.map((m) => {
              const done = m.status === 'achieved';
              const overdue = !done && m.targetDate !== null && m.targetDate < today;
              return <li key={m.id} className="row">
                <button type="button" className={`flag${done ? ' done' : ''}`} aria-pressed={done} aria-label={`${done ? '撤销达成' : '标为达成'} ${m.title}`} disabled={pending[m.id]}
                  onClick={() => void run(m.id, () => api.milestones.setAchieved({ id: m.id, expectedRevision: m.revision, achieved: !done }), { onFail: milestones.reload })}>
                  <Icon name="flag" size={14} /></button>
                <span className="row-main">
                  <span className={`row-title${done ? ' muted' : ''}`}>{m.title}</span>
                  <span className={`caption num ${overdue ? 'danger-text' : 'muted'}`}>
                    {m.targetDate ? `目标 ${relativeDay(m.targetDate, today)}` : '未设目标日期'}{done ? ' · 已达成' : overdue ? ` · 已过 ${daysBetween(m.targetDate!, today)} 天` : ''}
                    {m.taskIds.length ? ` · 关联 ${m.taskIds.length} 个任务` : ''}
                  </span>
                </span>
                <span className="row-actions"><button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`删除里程碑 ${m.title}`}
                  onClick={() => void run(m.id, () => api.milestones.delete({ id: m.id, expectedRevision: m.revision }), { onFail: milestones.reload, success: '里程碑已删除，关联的任务都还在' })}>
                  <Icon name="trash" size={12} /></button></span>
              </li>;
            })}
          </ol>
          {milestones.data && !ms.length && <p className="empty-inline">还没有里程碑。可以记一个阶段目标，比如“发布第一个版本”。</p>}
          {ms.length > 0 && <p className="caption muted" style={{ margin: '8px 8px 0' }}>关联任务全部做完也不会自动达成，点旗子手动标记。</p>}
        </section>
        <section className="card-soft" aria-labelledby="h-desc">
          <div className="card-head"><h2 id="h-desc" className="card-title">项目说明</h2></div>
          {note.data ? <NotesEditor label="项目备注" previewImage={previewImage} markdown={note.data.markdown} attachments={note.data.attachments} placeholder="写下这个项目的目标、范围和下一步"
            onOpenLink={(url) => void api.projectContent.openLink({ url })}
            onOpenAttachment={(attachmentId) => void api.projectContent.revealAttachment({ owner, attachmentId })}
            onSave={async (markdown, removeAttachmentIds) => {
              const r = await api.projectContent.saveNote({ projectId: project.id, expectedRevision: note.data!.revision, markdown, removeAttachmentIds });
              if (!r.ok) { toast('error', errorText(r.error)); note.reload(); return false; }
              return true;
            }}
            onAddFiles={() => importFiles(owner, note.data!.revision, toast, note.reload)} />
            : note.error ? <LoadError message={errorText(note.error)} onRetry={note.reload} /> : <Skeleton rows={2} />}
        </section>
      </div>
      <div className="col-side">
        <section className="card-soft" aria-labelledby="h-docs">
          <div className="card-head">
            <h2 id="h-docs" className="card-title">最近文档</h2>
            <button type="button" className="btn btn-sm btn-ghost subtle" onClick={onOpenDocs}>全部文档</button>
          </div>
          <ul className="plain-list">
            {(docs.data?.items ?? []).map((d) => <li key={d.id}><button type="button" className="row compact" style={{ width: '100%', border: 0, background: 'transparent' }} onClick={onOpenDocs}>
              <span className="muted" style={{ display: 'flex' }}><Icon name="file" /></span><span className="grow ellipsis" style={{ textAlign: 'left' }}>{d.title}</span>
              <span className="caption muted num">{updatedLabel(d, zone, today)}</span></button></li>)}
          </ul>
          {docs.data && !docs.data.items.length && <p className="empty-inline">还没有文档</p>}
        </section>
        {tablesEnabled && api.tables && (
          <ProjectTablesCard
            projectId={project.id}
            projectName={project.name}
            archived={project.status === 'archived'}
            navigate={navigate}
          />
        )}
      </div>
    </div>
    <ProjectLinksSection project={project} />
    {adding && <MilestoneDialog projectId={project.id} onClose={() => setAdding(false)} />}
  </>;
}

function ProjectTablesCard({
  projectId,
  projectName,
  archived,
  navigate,
}: {
  projectId: string;
  projectName: string;
  archived: boolean;
  navigate: Navigate;
}) {
  const tablesClient = api.tables!;
  const list = useLive(() => tablesClient.list(), [tablesClient.subscribe], []);
  const [creating, setCreating] = useState(false);
  const [openTableId, setOpenTableId] = useState<string | null>(null);
  const items = (list.data ?? []).filter((t) => t.projectId === projectId);

  return (
    <section className="card-soft" aria-labelledby="h-proj-tables">
      <div className="card-head">
        <h2 id="h-proj-tables" className="card-title">关联表格</h2>
        {!archived && (
          <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />新建表格
          </button>
        )}
      </div>
      {list.error && <LoadError message={errorText(list.error)} onRetry={list.reload} />}
      <ul className="plain-list">
        {items.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              className="row compact"
              style={{ width: '100%', border: 0, background: 'transparent' }}
              aria-haspopup="dialog"
              onClick={() => setOpenTableId(t.id)}
            >
              <span className="muted" style={{ display: 'flex' }}>
                <Icon name={t.icon} size={14} />
              </span>
              <span className="grow ellipsis" style={{ textAlign: 'left' }}>
                {t.name}
              </span>
              <span className="caption muted num">{t.rowCount} 行</span>
            </button>
          </li>
        ))}
      </ul>
      {list.data && items.length === 0 && <p className="empty-inline">还没有关联到该项目的表格</p>}
      {creating && (
        <NameDialog
          title="新建项目关联表格"
          label="表格名称"
          confirm="创建并打开"
          initial={`${projectName} 整理表`}
          onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            const r = await tablesClient.create({ name, projectId });
            if (r.ok) {
              setCreating(false);
              setOpenTableId(r.value.id);
            }
            return r;
          }}
        />
      )}
      {openTableId && (
        <ProjectTableDialog tableId={openTableId} onClose={() => setOpenTableId(null)}
          navigate={(route) => {
            setOpenTableId(null);
            if (route.page !== 'projects' || route.projectId !== projectId) navigate(route);
          }}
        />
      )}
    </section>
  );
}

export function MilestoneDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [id] = useState(newMilestoneId);
  const submit = async () => {
    if (!title.trim()) { setError('请输入里程碑名称。'); return; }
    setSaving(true);
    const r = await api.milestones.create({ id, projectId, title: title.trim(), targetDate: date || null });
    setSaving(false);
    if (!r.ok) { setError(errorText(r.error)); return; }
    onClose();
  };
  return <Dialog title="添加里程碑" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>{saving && <Spinner />}添加</button>
  </>}>
    <form className="field" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="field-label" htmlFor="ms-title">名称</label>
      <input id="ms-title" className="input full" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="比如：发布第一个版本" />
    </form>
    <div className="field">
      <label className="field-label" htmlFor="ms-date">目标日期（可以不填）</label>
      <input id="ms-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
    </div>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

export const updatedLabel = (d: ProjectDocumentSummary, zone: string, today: string) => {
  const shown = displayTaskDate({ kind: 'datetime', instant: d.updatedAt, timeZone: zone }, zone);
  return shown.date === today ? `今天 ${shown.time}` : relativeDay(shown.date, today);
};

export async function importFiles(owner: ContentOwner, startRevision: number, toast: ReturnType<typeof useToast>, reload: () => void) {
  const picked = await api.projectContent.chooseFiles();
  if (!picked.ok) { toast('error', errorText(picked.error)); return; }
  let revision = startRevision;
  for (const file of picked.value.files) {
    const r = await api.projectContent.importAttachment({ owner, expectedRevision: revision, attachmentId: newAttachmentId(), selectionId: file.selectionId });
    if (!r.ok) { toast('error', `${file.originalName}：${errorText(r.error)}`); reload(); return; }
    revision = r.value.content.revision;
  }
}

function Documents({ projectId, zone }: { projectId: string; zone: string }) {

  const [query, setQuery] = useState('');
  const filters = useDocumentFilters();
  const category = filters.category || undefined, module = filters.module.trim() || undefined;
  const [open, setOpen] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const docs = useLive(() => listDirectoryDocuments(projectId,query,category,module), [(l) => api.projectContent.subscribe(l)], [projectId, query, category, module]);
  const active=docs.data?.some(d=>d.id===open)?open:docs.data?.[0]?.id;
  return <div className="doc-split">
    <section className="doc-sidebar" aria-label="文档目录">
      <DocumentSearch query={query} setQuery={setQuery} filters={filters}/>
      {docs.error && <LoadError message={errorText(docs.error)} onRetry={docs.reload} />}
      <DocumentTree docs={docs.data??[]} selected={active} onSelect={setOpen} searching={Boolean(query || category || module)}/>
      {docs.data && !docs.data.length && <p className="empty-inline">{query || category || module ? '没有匹配的文档' : '还没有文档'}</p>}
      <DocumentActions onCreate={()=>setCreating(true)} onImport={api.projectAgent ? ()=>setImporting(true) : undefined}/>
    </section>
    <div className="doc-scroll" key={active}>
      {active ? <DocumentView key={active} id={active} onDeleted={() => setOpen(undefined)} zone={zone} />
        : <div className="empty"><Icon name="file" size={40} /><p>选一篇文档查看，或者新建一篇</p></div>}
    </div>
    {importing && api.projectAgent && <ProjectDocumentImport projectId={projectId} client={api.projectAgent} onImported={docs.reload} onClose={() => setImporting(false)} />}
    {creating && <NameDialog title="新建文档" label="文档标题" confirm="创建" onClose={() => setCreating(false)}
      onSubmit={async (title) => { const r = await api.projectContent.createDocument({ id: newProjectDocumentId(), projectId, title, category, module }); if (r.ok) setOpen(r.value.id); return r; }} />}
  </div>;
}

export function useProjectImagePreview(kind: ContentOwner['kind'], id: string) {
  return useCallback(async (attachmentId: string) => {
    const result = await api.projectContent.getPreview({ owner: { kind, id }, attachmentId });
    return result.ok ? result.value.url : undefined;
  }, [kind, id]);
}

function DocumentProperties({document,zone,onClose}:{document:ProjectDocument;zone:string;onClose:()=>void}) {
  const [category,setCategory]=useState<DocumentCategory>(document.category ?? 'general');
  const [module,setModule]=useState(document.module ?? '');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const changed=category !== (document.category ?? 'general') || module.trim() !== (document.module ?? '');
  const updated=Temporal.Instant.from(document.updatedAt).toZonedDateTimeISO(zone);
  async function save(){
    if(saving || !changed)return;
    setSaving(true);
    try {
      const result=await api.projectContent.updateDocument({id:document.id,expectedRevision:document.revision,
        changes:{category,module:module.trim()}});
      if(result.ok)onClose();
      else setError(errorText(result.error));
    }catch(reason){setError(String(reason));}
    finally{setSaving(false);}
  }
  return <Dialog title="文档属性" description={document.title} onClose={()=>{if(!saving)onClose();}} footer={<>
    <button type="button" className="btn btn-secondary" data-close disabled={saving} onClick={onClose}>取消</button>
    <button type="submit" form="document-properties-form" className="btn btn-primary" disabled={saving || !changed}>{saving && <Spinner/>}保存</button>
  </>}>
    <form id="document-properties-form" className="doc-properties-form" onSubmit={event=>{event.preventDefault();void save();}}>
      <label className="field"><span className="field-label">分类</span><select className="input full" aria-label="文档分类" value={category}
        disabled={saving} onChange={event=>setCategory(event.target.value as DocumentCategory)}><DocumentCategoryOptions/></select></label>
      <label className="field"><span className="field-label">模块</span><input className="input full" aria-label="所属模块" maxLength={120}
        value={module} disabled={saving} placeholder="未指定模块" onChange={event=>setModule(event.target.value)}/></label>
      <p className="caption muted num">更新于 {updated.toPlainDate().toString()} {updated.toPlainTime().toString({smallestUnit:'minute'})} · v{document.revision}</p>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  </Dialog>;
}

export function DocumentView({ id, onDeleted, zone }: { id: string; onDeleted: () => void; zone: string }) {
  const doc = useLive(() => api.projectContent.getDocument({ id }), [(l) => api.projectContent.subscribe(l)], [id]);
  const toast = useToast();
  const { run, pending } = useAction();
  const [title, setTitle] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [properties,setProperties]=useState<ProjectDocument>();
  const [history, setHistory] = useState<ProjectDocument>();
  const previewImage = useProjectImagePreview('document', id);
  const [editHost,setEditHost]=useState<HTMLSpanElement|null>(null);
  const d = doc.data;
  if (!d) return doc.error ? <LoadError message={errorText(doc.error)} onRetry={doc.reload} /> : <Skeleton rows={3} />;
  const owner: ContentOwner = { kind: 'document', id };
  const shownTitle = title ?? d.title;
  const repeatsTitle=/^#\s+(.+?)\s*$/u.exec(d.markdown.trimStart().split('\n',1)[0]??'')?.[1]===d.title;
  return <article className={'doc-sheet'+(repeatsTitle?' doc-repeats-title':'')}>
    <div className="doc-title-row">
      <input className="detail-title" aria-label="文档标题" value={shownTitle} maxLength={200} onChange={(e) => setTitle(e.target.value)}
        onBlur={() => { if (title !== undefined && title.trim() && title.trim() !== d.title) void run('title', () => api.projectContent.updateDocument({ id, expectedRevision: d.revision, changes: { title: title.trim() } }), { onFail: doc.reload }).then(() => setTitle(undefined)); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      <span ref={setEditHost} className="doc-edit-action"/>
      <button type="button" className="btn btn-sm btn-ghost" aria-label="文档属性" onClick={()=>setProperties(d)}><Icon name="settings" size={14}/>属性</button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setHistory(d)}>版本历史</button>
      <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除" title="删除文档" onClick={() => setConfirm(true)}><Icon name="trash" size={14} /></button>
    </div>
    <DocumentLinkedApis projectId={d.projectId} documentId={id} />
    <NotesEditor editHost={editHost} label="文档正文" previewImage={previewImage} markdown={d.markdown} attachments={d.attachments} placeholder="还没有内容，点右上角的笔开始写" startEditing={!d.markdown}
      onOpenLink={(url) => void api.projectContent.openLink({ url })}
      onOpenAttachment={(attachmentId) => void api.projectContent.revealAttachment({ owner, attachmentId })}
      onSave={async (markdown, removeAttachmentIds, originalMarkdown) => {
        const localChanged = markdown !== originalMarkdown;
        if (localChanged && d.markdown !== originalMarkdown && d.markdown !== markdown) {
          toast('error', '正文已在其他位置更新。草稿已保留，请复制草稿后取消编辑，再打开最新正文合并。');
          return false;
        }
        const r = await api.projectContent.updateDocument({ id, expectedRevision: d.revision,
          changes: { markdown: localChanged ? markdown : d.markdown, ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}) } });
        if (!r.ok) { toast('error', errorText(r.error)); doc.reload(); return false; }
        return true;
      }}
      onAddFiles={() => importFiles(owner, d.revision, toast, doc.reload)} />
    {properties && <DocumentProperties document={properties} zone={zone} onClose={()=>setProperties(undefined)}/>}
    {history && <DocumentVersionHistory key={history.revision} base={history} zone={zone} onRefresh={setHistory} onClose={() => setHistory(undefined)}
      onRestored={() => { setHistory(undefined); doc.reload(); toast('success', '已恢复为新版本'); }} />}
    {confirm && <Dialog title="确认要删除这篇文档吗？" description="删除后不能恢复，所有版本及附件也会一起清理。" onClose={() => setConfirm(false)} footer={<>
      <button type="button" className="btn btn-ghost" data-close onClick={() => setConfirm(false)}>先不删</button>
      <button type="button" className="btn btn-danger" disabled={pending.delete} onClick={() => void run('delete', () => api.projectContent.deleteDocument({ id, expectedRevision: d.revision }), { success: '文档已删除', onFail: doc.reload })
        .then((r) => { setConfirm(false); if (r) onDeleted(); })}>{pending.delete && <Spinner />}删除文档</button>
    </>} />}
  </article>;
}
