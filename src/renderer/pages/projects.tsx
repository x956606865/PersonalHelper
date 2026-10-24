import { useState } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { newProjectId, projectCategories } from '../../contracts/organization';
import type { Project } from '../../contracts/organization';
import { newMilestoneId } from '../../contracts/milestones';
import { newProjectDocumentId } from '../../contracts/project-content';
import type { ContentOwner, ProjectDocumentSummary } from '../../contracts/project-content';
import { newAttachmentId } from '../../contracts/task-notes';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { daysBetween, displayTaskDate, relativeDay, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { NotesEditor } from '../components/notes';
import { NameDialog, ProjectTasks } from './todo';
import { EnvPanel } from './env';
import { ServicesPanel } from './services';
import { GitPanel } from './git';
import { ProjectLinksSection } from './project-links';
import { DirectoryPicker, ProjectDirectoryBar, applyNewProjectDirectory, directoryName } from './project-directory';
import type { ChosenDirectory } from './project-directory';
import type { Navigate, ProjectTab } from '../app';

type Category = Project['category'];
const categories = Object.entries(projectCategories) as Array<[Category, string]>;

export function ProjectsPage({ zone, projectId, tab, navigate }: { zone: string; projectId?: string; tab?: ProjectTab; navigate: Navigate }) {
  return projectId ? <ProjectDetail zone={zone} projectId={projectId} initialTab={tab ?? 'overview'} navigate={navigate} />
    : <ProjectList navigate={navigate} />;
}

function ProjectList({ navigate }: { navigate: Navigate }) {
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [category, setCategory] = useState<Category | null>(null);
  const [creating, setCreating] = useState(false);
  const page = useLive(() => api.projects.list({ status, category, limit: 200 }), [(l) => api.projects.subscribe(l)], [status, category]);
  return <div className="page">
    <div className="page-inner narrow">
      <header className="page-head">
        <div>
          <h1 className="page-title">项目</h1>
          <p className="page-desc">软件开发、学习、旅行……每件持续一段时间的事都可以是一个项目</p>
        </div>
        <div className="head-actions">
          <div className="segmented" role="group" aria-label="状态">
            <button type="button" aria-pressed={status === 'active'} onClick={() => setStatus('active')}>进行中</button>
            <button type="button" aria-pressed={status === 'archived'} onClick={() => setStatus('archived')}>已归档</button>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />新建项目</button>
        </div>
      </header>
      <div className="field-row">
        <button type="button" className="chip" aria-pressed={category === null} onClick={() => setCategory(null)}>全部分类</button>
        {categories.map(([c, label]) => <button key={c} type="button" className="chip" aria-pressed={category === c} onClick={() => setCategory(c)}>{label}</button>)}
      </div>
      {page.error && <LoadError message={errorText(page.error)} onRetry={page.reload} />}
      {!page.data && !page.error && <Skeleton rows={3} />}
      {page.data && <div className="project-grid">
        {page.data.items.map((p) => <ProjectCard key={p.id} project={p} onOpen={() => navigate({ page: 'projects', projectId: p.id })} />)}
      </div>}
      {page.data && !page.data.items.length && <div className="empty"><Icon name="folder" size={40} />
        <p>{status === 'archived' ? '没有已归档的项目' : '还没有项目，新建一个开始吧'}</p></div>}
    </div>
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} onCreated={(id) => navigate({ page: 'projects', projectId: id })} />}
  </div>;
}

function ProjectCard({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const overview = useLive(() => api.projects.getOverview({ id: project.id }),
    [(l) => api.tasks.subscribe(l), (l) => api.milestones.subscribe(l)], [project.id]);
  const o = overview.data;
  return <button type="button" className="project-card" onClick={onOpen}>
    <span className="title-row"><span className="card-title grow ellipsis" style={{ fontSize: 16 }}>{project.name}</span><span className="badge">{projectCategories[project.category]}</span></span>
    <span className="caption muted num">{o ? `${o.tasks.open} 项未完成 · ${o.milestones.achieved}/${o.milestones.total} 个里程碑达成` : '…'}</span>
    {o && o.tasks.total > 0 && <span className="progress"><span style={{ width: `${Math.round(o.tasks.completed / o.tasks.total * 100)}%` }} /></span>}
  </button>;
}

function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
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

function ProjectDetail({ zone, projectId, initialTab, navigate }: { zone: string; projectId: string; initialTab: ProjectTab; navigate: Navigate }) {
  const project = useLive(() => api.projects.get({ id: projectId }), [(l) => api.projects.subscribe(l)], [projectId]);
  const [tab, setTab] = useState<ProjectTab>(initialTab);
  const [dialog, setDialog] = useState<'rename' | 'archive'>();
  const { run, pending } = useAction();
  const p = project.data;
  const back = <button type="button" className="btn btn-sm btn-ghost subtle" style={{ marginLeft: -8, alignSelf: 'flex-start' }} onClick={() => navigate({ page: 'projects' })}>
    <Icon name="arrowLeft" />全部项目</button>;
  if (!p) return <div className="page"><div className="page-inner narrow">{back}
    {project.error ? <LoadError message={errorText(project.error)} onRetry={project.reload} /> : <Skeleton rows={4} />}</div></div>;
  const archived = p.status === 'archived';
  const tabs: Array<[ProjectTab, string, IconName]> = [['overview', '概览', 'logo'], ['tasks', '任务', 'listChecks'], ['docs', '文档', 'book'],
    ['env', 'env', 'key'], ['services', '服务', 'server'], ['git', 'Git', 'branch']];
  return <div className="page">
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
        {tab === 'overview' && <Overview project={p} zone={zone} onOpenDocs={() => setTab('docs')} />}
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

function Overview({ project, zone, onOpenDocs }: { project: Project; zone: string; onOpenDocs: () => void }) {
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
          {note.data ? <NotesEditor markdown={note.data.markdown} attachments={note.data.attachments} placeholder="写下这个项目的目标、范围和下一步"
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
      </div>
    </div>
    <ProjectLinksSection project={project} />
    {adding && <MilestoneDialog projectId={project.id} onClose={() => setAdding(false)} />}
  </>;
}

function MilestoneDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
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

const updatedLabel = (d: ProjectDocumentSummary, zone: string, today: string) => {
  const shown = displayTaskDate({ kind: 'datetime', instant: d.updatedAt, timeZone: zone }, zone);
  return shown.date === today ? `今天 ${shown.time}` : relativeDay(shown.date, today);
};

async function importFiles(owner: ContentOwner, startRevision: number, toast: ReturnType<typeof useToast>, reload: () => void) {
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
  const today = todayIn(zone);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string>();
  const [creating, setCreating] = useState(false);
  const docs = useLive(() => api.projectContent.listDocuments({ projectId, query, limit: 200 }), [(l) => api.projectContent.subscribe(l)], [projectId, query]);
  return <div className="columns">
    <section className="card-soft" style={{ flex: '1 1 280px', maxWidth: 360, minWidth: 0 }} aria-labelledby="h-doclist">
      <div className="card-head">
        <h2 id="h-doclist" className="card-title">文档<span className="count num">{docs.data?.items.length ?? ''}</span></h2>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="新建文档" onClick={() => setCreating(true)}><Icon name="plus" /></button>
      </div>
      <label className="search full" style={{ marginBottom: 8 }}><Icon name="search" /><input className="input" aria-label="按标题搜索文档" placeholder="按标题搜索" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      {docs.error && <LoadError message={errorText(docs.error)} onRetry={docs.reload} />}
      <ul className="plain-list">
        {(docs.data?.items ?? []).map((d) => <li key={d.id}><button type="button" className={`row compact${open === d.id ? ' selected' : ''}`} style={{ width: '100%', border: 0, background: open === d.id ? undefined : 'transparent' }} onClick={() => setOpen(d.id)}>
          <span className="muted" style={{ display: 'flex' }}><Icon name="file" /></span><span className="grow ellipsis" style={{ textAlign: 'left' }}>{d.title}</span>
          <span className="caption muted num">{updatedLabel(d, zone, today)}</span></button></li>)}
      </ul>
      {docs.data && !docs.data.items.length && <p className="empty-inline">{query ? '没有标题匹配的文档' : '还没有文档，点右上角新建'}</p>}
    </section>
    <div style={{ flex: '999 1 420px', minWidth: 0 }}>
      {open ? <DocumentView key={open} id={open} onDeleted={() => setOpen(undefined)} zone={zone} />
        : <div className="empty card"><Icon name="file" size={40} /><p>选一篇文档查看，或者新建一篇</p></div>}
    </div>
    {creating && <NameDialog title="新建文档" label="文档标题" confirm="创建" onClose={() => setCreating(false)}
      onSubmit={async (title) => { const r = await api.projectContent.createDocument({ id: newProjectDocumentId(), projectId, title }); if (r.ok) setOpen(r.value.id); return r; }} />}
  </div>;
}

function DocumentView({ id, onDeleted, zone }: { id: string; onDeleted: () => void; zone: string }) {
  const doc = useLive(() => api.projectContent.getDocument({ id }), [(l) => api.projectContent.subscribe(l)], [id]);
  const toast = useToast();
  const { run, pending } = useAction();
  const [title, setTitle] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const d = doc.data;
  if (!d) return doc.error ? <LoadError message={errorText(doc.error)} onRetry={doc.reload} /> : <Skeleton rows={3} />;
  const owner: ContentOwner = { kind: 'document', id };
  const shownTitle = title ?? d.title;
  const updated = Temporal.Instant.from(d.updatedAt).toZonedDateTimeISO(zone);
  return <article className="card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <input className="detail-title" aria-label="文档标题" value={shownTitle} maxLength={200} onChange={(e) => setTitle(e.target.value)}
        onBlur={() => { if (title !== undefined && title.trim() && title.trim() !== d.title) void run('title', () => api.projectContent.updateDocument({ id, expectedRevision: d.revision, changes: { title: title.trim() } }), { onFail: doc.reload }).then(() => setTitle(undefined)); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      <button type="button" className="btn btn-sm btn-danger" onClick={() => setConfirm(true)}><Icon name="trash" size={14} />删除</button>
    </div>
    <p className="caption muted num">更新于 {updated.month} 月 {updated.day} 日 {updated.toPlainTime().toString({ smallestUnit: 'minute' })} · 不保留历史版本</p>
    <NotesEditor markdown={d.markdown} attachments={d.attachments} placeholder="还没有内容，点右上角的笔开始写" startEditing={!d.markdown}
      onOpenLink={(url) => void api.projectContent.openLink({ url })}
      onOpenAttachment={(attachmentId) => void api.projectContent.revealAttachment({ owner, attachmentId })}
      onSave={async (markdown, removeAttachmentIds) => {
        const r = await api.projectContent.updateDocument({ id, expectedRevision: d.revision, changes: { markdown, ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}) } });
        if (!r.ok) { toast('error', errorText(r.error)); doc.reload(); return false; }
        return true;
      }}
      onAddFiles={() => importFiles(owner, d.revision, toast, doc.reload)} />
    {confirm && <Dialog title="确认要删除这篇文档吗？" description="删除后不能恢复，文档里的附件也会一起清理。" onClose={() => setConfirm(false)} footer={<>
      <button type="button" className="btn btn-ghost" data-close onClick={() => setConfirm(false)}>先不删</button>
      <button type="button" className="btn btn-danger" disabled={pending.delete} onClick={() => void run('delete', () => api.projectContent.deleteDocument({ id, expectedRevision: d.revision }), { success: '文档已删除', onFail: doc.reload })
        .then((r) => { setConfirm(false); if (r) onDeleted(); })}>{pending.delete && <Spinner />}删除文档</button>
    </>} />}
  </article>;
}
