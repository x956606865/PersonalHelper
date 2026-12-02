import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Task, TaskView } from '../../contracts/tasks';
import { newSubtaskId } from '../../contracts/tasks';
import type { RecurrenceRule } from '../../contracts/task-recurrence';
import { newTaskId } from '../../contracts/result';
import { newTaskListId } from '../../contracts/organization';
import type { Project, TaskList } from '../../contracts/organization';
import { newAttachmentId } from '../../contracts/task-notes';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { buildTaskDate, displayTaskDate, taskDateLabel, taskRecurrenceLabel, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { CheckButton, Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { releaseTaskFlags } from './releases';
import { ProjectSelect, useProjects } from '../components/forms';
import { NotesEditor } from '../components/notes';

type Status = 'open' | 'completed';
type Selection = { id: string; view: TaskView; status: Status; name: string; desc: string; icon?: IconName };
const sameView = (a: TaskView, b: TaskView) => JSON.stringify(a) === JSON.stringify(b);

export function TodoPage({ zone, initialView, initialTaskId }: { zone: string; initialView?: TaskView; initialTaskId?: string }) {
  const projects = useProjects();
  const lists = useLive(() => api.taskLists.list({ projectId: null, limit: 200 }), [(l) => api.taskLists.subscribe(l)], []);
  const fixed: Selection[] = [
    { id: 'inbox', view: { kind: 'inbox', projectId: null }, status: 'open', name: 'Inbox', desc: '先收进来，之后再整理到清单或项目', icon: 'inbox' },
    { id: 'all', view: { kind: 'all' }, status: 'open', name: '全部未完成', desc: '未归档项目里的所有未完成任务', icon: 'listChecks' },
    { id: 'done', view: { kind: 'all' }, status: 'completed', name: '已完成', desc: '可以查看，也可以撤销完成', icon: 'circleCheck' },
  ];
  const listSel = (l: TaskList): Selection => ({ id: l.id, view: { kind: 'list', listId: l.id }, status: 'open', name: l.name, desc: '全局清单 · 一个任务可以同时放进多个清单' });
  const projectSel = (p: Project): Selection => ({ id: p.id, view: { kind: 'project', projectId: p.id }, status: 'open', name: p.name, desc: '项目里的未完成任务' });
  const all = [...fixed, ...(lists.data?.items ?? []).map(listSel), ...(projects.data?.items ?? []).map(projectSel)];
  const [currentId, setCurrentId] = useState(() => {
    if (!initialView) return 'inbox';
    if (initialView.kind === 'list') return initialView.listId;
    if (initialView.kind === 'project') return initialView.projectId;
    return initialView.kind === 'inbox' ? 'inbox' : 'all';
  });
  const current = all.find((s) => s.id === currentId) ?? fixed.find((s) => sameView(s.view, initialView ?? fixed[0]!.view)) ?? fixed[0]!;
  const [selectedTask, setSelectedTask] = useState<string | undefined>(initialTaskId);
  const [newList, setNewList] = useState(false);

  return <div className="page flush">
    <aside className="lists-col" aria-label="清单">
      <div className="lists-group">
        {fixed.map((s) => <button key={s.id} type="button" className="list-item" aria-current={current.id === s.id} onClick={() => setCurrentId(s.id)}>
          {s.icon && <Icon name={s.icon} />}<span className="grow ellipsis">{s.name}</span></button>)}
      </div>
      <div className="lists-group">
        <div className="lists-title">清单<button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label="新建清单" onClick={() => setNewList(true)}><Icon name="plus" size={14} /></button></div>
        {(lists.data?.items ?? []).map((l) => <button key={l.id} type="button" className="list-item" aria-current={current.id === l.id} onClick={() => setCurrentId(l.id)}>
          <span className="grow ellipsis">{l.name}</span></button>)}
        {lists.data && !lists.data.items.length && <p className="empty-inline">还没有清单</p>}
      </div>
      <div className="lists-group">
        <div className="lists-title">项目</div>
        {(projects.data?.items ?? []).map((p) => <button key={p.id} type="button" className="list-item" aria-current={current.id === p.id} onClick={() => setCurrentId(p.id)}>
          <span className="grow ellipsis">{p.name}</span></button>)}
        {projects.data && !projects.data.items.length && <p className="empty-inline">在「项目」页新建项目</p>}
      </div>
    </aside>
    <TaskColumn key={current.id} selection={current} zone={zone} selectedTask={selectedTask} onSelect={setSelectedTask} />
    {selectedTask
      ? <TaskDetail key={selectedTask} taskId={selectedTask} zone={zone} projects={projects.data?.items ?? []} lists={lists.data?.items ?? []} onGone={() => setSelectedTask(undefined)} />
      : <aside className="detail-col" aria-label="任务详情"><div className="empty" style={{ marginTop: 80 }}><Icon name="listChecks" size={40} /><p>选一个任务查看和编辑详情</p></div></aside>}
    {newList && <NameDialog title="新建清单" label="清单名称" confirm="创建清单" onClose={() => setNewList(false)}
      onSubmit={async (name) => { const r = await api.taskLists.create({ id: newTaskListId(), name, projectId: null }); if (r.ok) setCurrentId(r.value.id); return r; }} />}
  </div>;
}

/**
 * The project page's "任务" tab: the same task column and detail as the 待办 page, scoped to one project,
 * so reading or editing tasks never leaves the project.
 */
export function ProjectTasks({ projectId, projectName, zone }: { projectId: string; projectName: string; zone: string }) {
  const projects = useProjects();
  const lists = useLive(() => api.taskLists.list({ projectId: null, limit: 200 }), [(l) => api.taskLists.subscribe(l)], []);
  const [status, setStatus] = useState<Status>('open');
  const [selectedTask, setSelectedTask] = useState<string>();
  const selection: Selection = { id: `${projectId}:${status}`, view: { kind: 'project', projectId }, status, name: projectName,
    desc: status === 'open' ? '项目里的未完成任务' : '项目里已完成的任务' };
  return <div className="project-tasks">
    <TaskColumn key={selection.id} selection={selection} zone={zone} selectedTask={selectedTask} onSelect={setSelectedTask}
      embedded={<div className="segmented" role="group" aria-label="任务状态">
        <button type="button" aria-pressed={status === 'open'} onClick={() => setStatus('open')}>未完成</button>
        <button type="button" aria-pressed={status === 'completed'} onClick={() => setStatus('completed')}>已完成</button>
      </div>} />
    {selectedTask
      ? <TaskDetail key={selectedTask} taskId={selectedTask} zone={zone} projects={projects.data?.items ?? []} lists={lists.data?.items ?? []} onGone={() => setSelectedTask(undefined)} />
      : <aside className="detail-col" aria-label="任务详情"><div className="empty" style={{ marginTop: 60 }}><Icon name="listChecks" size={40} /><p>选一个任务查看和编辑详情</p></div></aside>}
  </div>;
}

export function NameDialog({ title, label, confirm, initial = '', onClose, onSubmit }: { title: string; label: string; confirm: string; initial?: string;
  onClose: () => void; onSubmit: (name: string) => Promise<{ ok: boolean; error?: Parameters<typeof errorText>[0] }> }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!name.trim()) { setError(`请输入${label}。`); return; }
    setSaving(true);
    const r = await onSubmit(name.trim());
    setSaving(false);
    if (!r.ok) { setError(r.error ? errorText(r.error) : '没有保存成功。'); return; }
    onClose();
  };
  return <Dialog title={title} onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>{saving && <Spinner />}{confirm}</button>
  </>}>
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="field">
      <label className="field-label" htmlFor="name-input">{label}</label>
      <input id="name-input" className="input full" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
    </form>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

/** `embedded` replaces the page title with the given controls, for use inside another page. */
function TaskColumn({ selection, zone, selectedTask, onSelect, embedded }: { selection: Selection; zone: string; selectedTask?: string; onSelect: (id: string) => void; embedded?: ReactNode }) {
  const today = todayIn(zone);
  // Inside a project its tasks show even when the project is archived.
  const page = useLive(() => api.tasks.list({ status: selection.status, view: selection.view, limit: 200, includeArchived: !!embedded }),
    [(l) => api.tasks.subscribe(l), (l) => api.projects.subscribe(l), (l) => api.taskLists.subscribe(l)], [JSON.stringify(selection.view), selection.status]);
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const { run, pending } = useAction();
  const toast = useToast();
  const items = (page.data?.items ?? []).filter((t) => !query || t.title.toLowerCase().includes(query.toLowerCase()));
  const add = async () => {
    const text = title.trim();
    if (!text) return;
    const v = selection.view;
    const created = await run('create', () => api.tasks.create({ id: newTaskId(), title: text,
      projectId: v.kind === 'project' ? v.projectId : null, listIds: v.kind === 'list' ? [v.listId] : [] }));
    if (created) { setTitle(''); onSelect(created.id); }
  };
  const toggle = (t: Task) => void run(t.id, () => api.tasks.setCompleted({ id: t.id, expectedRevision: t.revision, completed: t.status === 'open' }),
    { onFail: page.reload });
  return <main className={`tasks-col${embedded ? ' embedded' : ''}`}>
    <header className="page-head">
      {embedded ?? <div>
        <h1 className="page-title">{selection.name}</h1>
        <p className="page-desc">{selection.desc}</p>
      </div>}
      <label className="search"><Icon name="search" /><input className="input" aria-label="搜索任务" placeholder="搜索任务" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
    </header>
    {selection.status === 'open' && <form className="quick-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      {pending.create ? <Spinner /> : <Icon name="plus" />}
      <input aria-label="添加任务" placeholder="添加任务，回车保存" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
    </form>}
    {page.error && <LoadError message={errorText(page.error)} onRetry={page.reload} />}
    {page.loading && !page.data && <Skeleton rows={5} />}
    <ul className="plain-list" style={{ gap: 2 }}>
      {items.map((t) => {
        const subDone = t.subtasks.filter((s) => s.status === 'completed').length;
        return <li key={t.id} className={`row${selectedTask === t.id ? ' selected' : ''}`}>
          <CheckButton done={t.status === 'completed'} pending={pending[t.id]} label={`${t.status === 'completed' ? '撤销完成' : '完成'} ${t.title}`} onClick={() => toggle(t)} />
          <button type="button" className="row-button" onClick={() => {
            onSelect(t.id);
            if (t.status === 'completed' && t.recurrence) toast('info', '重复任务只保留当前一期。');
          }}>
            <span className="row-main">
              <span className={`row-title${t.status === 'completed' ? ' done' : ''}`}>{t.title}</span>
              <span className="row-meta num">
                {releaseTaskFlags(t.source).map((f) => <span key={f} className={f === '已取消' ? 'danger-text' : 'em'}>{f}</span>)}
                {t.planned && <span>计划 {taskDateLabel(t.planned, zone, today)}</span>}
                {t.due && <span className={displayTaskDate(t.due, zone).date < today && t.status === 'open' ? 'danger-text' : 'em'}>截止 {taskDateLabel(t.due, zone, today)}</span>}
                {t.subtasks.length > 0 && <span>子任务 {subDone}/{t.subtasks.length}</span>}
                {t.recurrence && <span>重复 · {taskRecurrenceLabel(t.recurrence)}</span>}
                {t.listIds.length > 0 && <span>{t.listIds.length} 个清单</span>}
              </span>
            </span>
          </button>
        </li>;
      })}
    </ul>
    {page.data && !items.length && <div className="empty"><Icon name="inbox" size={40} /><p>{query ? '没有找到匹配的任务' : selection.status === 'open' ? '这里没有未完成的任务' : '还没有完成过任务'}</p></div>}
    {page.data?.nextCursor && <p className="caption muted">只显示前 200 条，可以用搜索缩小范围。</p>}
  </main>;
}

type Preset = 'none' | 'day' | 'week' | 'month' | 'year' | 'after-day' | 'after-week';
const presets: Array<[Preset, string]> = [['none', '不重复'], ['day', '每天'], ['week', '每周'], ['month', '每月'], ['year', '每年'],
  ['after-day', '完成后隔 1 天'], ['after-week', '完成后隔 1 周']];
function presetOf(task: Task): Preset | 'custom' {
  const r = task.recurrence?.rule;
  if (!r) return 'none';
  if (r.end.kind !== 'never' || r.schedule.interval !== 1) return 'custom';
  if (r.mode === 'after_completion') return r.schedule.unit === 'day' ? 'after-day' : r.schedule.unit === 'week' ? 'after-week' : 'custom';
  return r.schedule.unit === 'week' && r.schedule.weekdays ? 'custom' : r.schedule.unit;
}

export function TaskDetail({ taskId, zone, projects, lists, onGone }: { taskId: string; zone: string; projects: Project[]; lists: TaskList[]; onGone: () => void }) {
  const task = useLive(() => api.tasks.get({ id: taskId }), [(l) => api.tasks.subscribe(l)], [taskId]);
  const previewImage = useCallback(async (attachmentId: string) => {
    const result = await api.taskNotes.getPreview({ taskId, attachmentId });
    return result.ok ? result.value.url : undefined;
  }, [taskId]);
  const note = useLive(() => api.taskNotes.get({ taskId }), [(l) => api.tasks.subscribe(l)], [taskId]);
  const { run, pending } = useAction();
  const toast = useToast();
  const t = task.data;
  const [title, setTitle] = useState('');
  const [newSub, setNewSub] = useState('');
  useEffect(() => { if (t) setTitle(t.title); }, [t?.title]);
  useEffect(() => { if (task.error?.code === 'NOT_FOUND') onGone(); }, [task.error, onGone]);
  const scope = t?.recurrence ? { recurrenceScope: 'current' as const } : {};
  const projectLists = useLive(() => t?.projectId ? api.taskLists.list({ projectId: t.projectId, limit: 200 }) : Promise.resolve({ ok: true as const, value: { items: [], nextCursor: null } }),
    [(l) => api.taskLists.subscribe(l)], [t?.projectId]);
  const allLists = useMemo(() => [...lists, ...(projectLists.data?.items ?? [])], [lists, projectLists.data]);

  if (task.error && !t) return <aside className="detail-col"><LoadError message={errorText(task.error)} onRetry={task.reload} /></aside>;
  if (!t) return <aside className="detail-col"><Skeleton rows={4} /></aside>;

  const saveTitle = () => { if (title.trim() && title.trim() !== t.title) void run('title', () => api.tasks.update({ id: t.id, expectedRevision: t.revision, changes: { title: title.trim() }, ...scope }), { onFail: task.reload }); };
  const setDate = (field: 'planned' | 'due', date: string, time: string) => {
    if (!date) { void run(field, () => api.tasks.update({ id: t.id, expectedRevision: t.revision, changes: { [field]: null }, ...scope }), { onFail: task.reload }); return; }
    const built = buildTaskDate(date, time, zone);
    if (!built.ok) { toast('error', errorText(built.error)); return; }
    if (built.value.note) toast('info', built.value.note);
    void run(field, () => api.tasks.update({ id: t.id, expectedRevision: t.revision, changes: { [field]: built.value.value }, ...scope }), { onFail: task.reload });
  };
  const setRepeat = (p: Preset) => {
    const anchor = t.planned ? 'planned' : 'due';
    const unit = p === 'after-day' ? 'day' : p === 'after-week' ? 'week' : p;
    const rule: RecurrenceRule | null = p === 'none' ? null : { mode: p.startsWith('after') ? 'after_completion' : 'fixed', anchor,
      schedule: { unit: unit as 'day', interval: 1 }, end: { kind: 'never' } };
    void run('repeat', () => api.tasks.setRecurrence({ id: t.id, expectedRevision: t.revision, rule }), { onFail: task.reload });
  };
  const addSub = () => {
    const text = newSub.trim();
    if (!text) return;
    void run('sub', () => api.tasks.createSubtask({ id: t.id, expectedRevision: t.revision, subtaskId: newSubtaskId(), title: text }), { onFail: task.reload })
      .then((r) => { if (r) setNewSub(''); });
  };
  const subDone = t.subtasks.filter((s) => s.status === 'completed').length;
  const preset = presetOf(t);

  return <aside className="detail-col" aria-label="任务详情">
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
      <span style={{ marginTop: 5 }}><CheckButton done={t.status === 'completed'} pending={pending.done} label={t.status === 'completed' ? '撤销完成' : '完成这个任务'}
        onClick={() => void run('done', () => api.tasks.setCompleted({ id: t.id, expectedRevision: t.revision, completed: t.status === 'open' }), { onFail: task.reload })} /></span>
      <input className="detail-title" aria-label="任务标题" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)}
        onBlur={saveTitle} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </div>
    {t.source?.kind === 'release' && <Notice tone={t.source.canceled ? 'warning' : 'info'}>
      {t.source.canceled ? '这一卷的发售已经取消。待办保留着，需要时可以自己完成或留着。' : '这条待办由作品发售在发售当天自动生成。'}</Notice>}
    {t.canUndoRecurrence && <Notice tone="info" actions={<button type="button" className="btn btn-sm btn-ghost" disabled={pending.undo}
      onClick={() => void run('undo', () => api.tasks.undoRecurrenceCompletion({ id: t.id, expectedRevision: t.revision }), { onFail: task.reload, success: '已撤销上一期的完成' })}>撤销</button>}>
      刚完成了上一期，现在显示的是下一期。</Notice>}

    <dl className="props num">
      {(['planned', 'due'] as const).map((field) => {
        const shown = t[field] ? displayTaskDate(t[field]!, zone) : null;
        return <div key={field} style={{ display: 'contents' }}>
          <dt>{field === 'planned' ? '计划' : '截止'}</dt>
          <dd>
            <input type="date" className="input" style={{ height: 28, fontSize: 13 }} aria-label={field === 'planned' ? '计划日期' : '截止日期'}
              value={shown?.date ?? ''} disabled={pending[field]} onChange={(e) => setDate(field, e.target.value, shown?.time ?? '')} />
            {shown && <input type="time" className="input" style={{ height: 28, fontSize: 13, width: 104 }} aria-label={field === 'planned' ? '计划时刻' : '截止时刻'}
              value={shown.time ?? ''} disabled={pending[field]} onChange={(e) => setDate(field, shown.date, e.target.value)} />}
          </dd>
        </div>;
      })}
      <dt>重复</dt>
      <dd>
        <select className="select" style={{ height: 28, fontSize: 13 }} aria-label="重复" value={preset} disabled={pending.repeat || (!t.planned && !t.due && preset === 'none')}
          onChange={(e) => setRepeat(e.target.value as Preset)}>
          {preset === 'custom' && t.recurrence && <option value="custom">{taskRecurrenceLabel(t.recurrence)}</option>}
          {presets.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        {!t.planned && !t.due && preset === 'none' && <span className="caption muted">先设置日期</span>}
      </dd>
      <dt>项目</dt>
      <dd><ProjectSelect value={t.projectId} projects={projects}
        onChange={(projectId) => void run('project', () => api.tasks.setProject({ id: t.id, expectedRevision: t.revision, projectId }), { onFail: task.reload })} /></dd>
      <dt>清单</dt>
      <dd>
        {allLists.map((l) => {
          const member = t.listIds.includes(l.id);
          return <button key={l.id} type="button" className="chip" aria-pressed={member} disabled={pending[`list:${l.id}`]}
            onClick={() => void run(`list:${l.id}`, () => api.tasks.setListMembership({ id: t.id, expectedRevision: t.revision, listId: l.id, member: !member }), { onFail: task.reload })}>
            {l.name}</button>;
        })}
        {!allLists.length && <span className="caption muted">还没有清单</span>}
      </dd>
    </dl>

    <section aria-labelledby="h-sub">
      <h3 id="h-sub" className="card-title num" style={{ marginBottom: 6 }}>子任务 <span className="muted" style={{ fontWeight: 400 }}>{subDone}/{t.subtasks.length}</span></h3>
      {t.subtasks.length > 0 && <div className="progress" style={{ marginBottom: 8 }}><span style={{ width: `${Math.round(subDone / t.subtasks.length * 100)}%` }} /></div>}
      <ul className="plain-list">
        {t.subtasks.map((s) => <li key={s.id} className="row compact" style={{ minHeight: 36 }}>
          <CheckButton done={s.status === 'completed'} pending={pending[s.id]} label={`${s.status === 'completed' ? '撤销完成' : '完成'} ${s.title}`}
            onClick={() => void run(s.id, () => api.tasks.setSubtaskCompleted({ id: t.id, expectedRevision: t.revision, subtaskId: s.id, completed: s.status === 'open' }), { onFail: task.reload })} />
          <span className={`row-title grow${s.status === 'completed' ? ' done' : ''}`}>{s.title}</span>
          <span className="row-actions"><button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`删除子任务 ${s.title}`}
            onClick={() => void run(s.id, () => api.tasks.deleteSubtask({ id: t.id, expectedRevision: t.revision, subtaskId: s.id }), { onFail: task.reload })}><Icon name="x" size={12} /></button></span>
        </li>)}
      </ul>
      <form className="quick-add" style={{ height: 36, marginTop: 4 }} onSubmit={(e) => { e.preventDefault(); addSub(); }}>
        <Icon name="plus" size={14} />
        <input aria-label="添加子任务" placeholder="添加子任务" value={newSub} maxLength={500} onChange={(e) => setNewSub(e.target.value)} style={{ height: 34 }} />
      </form>
      {!t.subtasks.length && <p className="caption muted" style={{ marginTop: 6 }}>子任务全部做完后，这个任务会自动完成。</p>}
    </section>

    <section aria-labelledby="h-note" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h3 id="h-note" className="card-title">备注</h3>
      {note.data ? <NotesEditor label="任务备注" previewImage={previewImage} markdown={note.data.markdown} attachments={note.data.attachments} placeholder="写点备注，支持 Markdown、链接和附件"
        onOpenLink={(url) => void api.taskNotes.openLink({ url })}
        onOpenAttachment={(attachmentId) => void api.taskNotes.revealAttachment({ taskId, attachmentId }).then((r) => { if (!r.ok) toast('error', errorText(r.error)); })}
        onSave={async (markdown, removeAttachmentIds) => {
          const r = await api.taskNotes.save({ taskId, expectedRevision: note.data!.revision, markdown, removeAttachmentIds });
          if (!r.ok) { toast('error', errorText(r.error)); note.reload(); return false; }
          return true;
        }}
        onAddFiles={async () => {
          const picked = await api.taskNotes.chooseFiles();
          if (!picked.ok) { toast('error', errorText(picked.error)); return; }
          let revision = note.data!.revision;
          for (const file of picked.value.files) {
            const r = await api.taskNotes.importAttachment({ taskId, expectedRevision: revision, attachmentId: newAttachmentId(), selectionId: file.selectionId });
            if (!r.ok) { toast('error', `${file.originalName}：${errorText(r.error)}`); note.reload(); return; }
            revision = r.value.note.revision;
          }
        }} /> : note.error ? <LoadError message={errorText(note.error)} onRetry={note.reload} /> : <Skeleton rows={1} />}
    </section>
  </aside>;
}
