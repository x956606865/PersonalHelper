import { useEffect, useState } from 'react';
import { newTaskId } from '../../contracts/result';
import { projectCategories } from '../../contracts/organization';
import type { Project } from '../../contracts/organization';
import type { CalendarEventSummary, CalendarEventTime } from '../../contracts/calendar-events';
import type { CalendarRecurrenceTarget } from '../../contracts/calendar-event-recurrence';
import type { TaskDate } from '../../contracts/task-dates';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { buildTaskDate, eventRecurrenceLabel, eventTimes, localInstant } from '../lib/time';
import { Dialog, Notice, Spinner, useToast } from './ui';

export function useProjects(status: 'active' | 'all' = 'active') {
  return useLive(() => api.projects.list({ status, limit: 200 }), [(l) => api.projects.subscribe(l)], [status]);
}

export function ProjectSelect({ value, onChange, projects, id, noneLabel = '不关联项目' }: {
  value: string | null; onChange: (id: string | null) => void; projects: Project[]; id?: string; noneLabel?: string;
}) {
  return <select id={id} className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
    <option value="">{noneLabel}</option>
    {projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {projectCategories[p.category]}</option>)}
  </select>;
}

function DateTimeField({ label, date, time, onDate, onTime, id }: { label: string; date: string; time: string; id: string;
  onDate: (v: string) => void; onTime: (v: string) => void }) {
  return <div className="field">
    <label className="field-label" htmlFor={id}>{label}</label>
    <div className="field-row">
      <input id={id} type="date" className="input" value={date} onChange={(e) => onDate(e.target.value)} />
      <input type="time" aria-label={`${label}时刻（可选）`} className="input" value={time} disabled={!date} onChange={(e) => onTime(e.target.value)} />
      {date && <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => { onDate(''); onTime(''); }}>清除</button>}
    </div>
  </div>;
}

/** Shared by Today, Todo and Project pages. Dates are optional; the caller can preset context. */
export function TaskCreateDialog({ onClose, zone, defaults }: { onClose: () => void; zone: string;
  defaults?: { plannedDate?: string; projectId?: string | null; listIds?: string[] } }) {
  const projects = useProjects();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [plannedDate, setPlannedDate] = useState(defaults?.plannedDate ?? '');
  const [plannedTime, setPlannedTime] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [projectId, setProjectId] = useState<string | null>(defaults?.projectId ?? null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [id] = useState(newTaskId);
  const submit = async () => {
    if (!title.trim()) { setError('请输入任务标题。'); return; }
    const dates: { planned?: TaskDate | null; due?: TaskDate | null } = {};
    const notes: string[] = [];
    for (const [field, d, t] of [['planned', plannedDate, plannedTime], ['due', dueDate, dueTime]] as const) {
      if (!d) continue;
      const built = buildTaskDate(d, t, zone);
      if (!built.ok) { setError(errorText(built.error)); return; }
      dates[field] = built.value.value;
      if (built.value.note) notes.push(built.value.note);
    }
    setSaving(true);
    // The same id is reused on retry, so a resend never creates a duplicate.
    const result = await api.tasks.create({ id, title: title.trim(), projectId, listIds: defaults?.listIds ?? [], ...dates });
    setSaving(false);
    if (!result.ok) { setError(errorText(result.error)); return; }
    toast('success', notes.length ? `已添加。${notes.join('')}` : '任务已添加');
    onClose();
  };
  return <Dialog title="新建任务" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>{saving && <Spinner />}添加任务</button>
  </>}>
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} style={{ display: 'contents' }}>
      <div className="field">
        <label className="field-label" htmlFor="task-title">标题</label>
        <input id="task-title" className="input full" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} placeholder="要做什么？" />
      </div>
      <DateTimeField id="task-planned" label="计划" date={plannedDate} time={plannedTime} onDate={setPlannedDate} onTime={setPlannedTime} />
      <DateTimeField id="task-due" label="截止" date={dueDate} time={dueTime} onDate={setDueDate} onTime={setDueTime} />
      <div className="field">
        <label className="field-label" htmlFor="task-project">项目</label>
        <ProjectSelect id="task-project" value={projectId} onChange={setProjectId} projects={projects.data?.items ?? []} />
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <button type="submit" hidden />
    </form>
  </Dialog>;
}

type Scope = CalendarRecurrenceTarget['scope'];
const scopeNames: Record<Scope, string> = { this: '仅本次', future: '本次及以后', all: '全部' };

/** Create (no `event`) or edit one manual event. Recurring events ask which occurrences the change covers. */
export function EventDialog({ onClose, zone, date, event }: { onClose: () => void; zone: string; date: string; event?: CalendarEventSummary }) {
  const projects = useProjects();
  const toast = useToast();
  const initial = event ? eventTimes(event.time, zone) : undefined;
  const [title, setTitle] = useState(event?.title ?? '');
  const [allDay, setAllDay] = useState(initial?.allDay ?? false);
  const [startDate, setStartDate] = useState(initial?.startDate ?? date);
  const [endDate, setEndDate] = useState(initial?.endDate ?? date);
  const [startTime, setStartTime] = useState(initial?.start ?? '09:00');
  const [endTime, setEndTime] = useState(initial?.end ?? '10:00');
  const [projectId, setProjectId] = useState<string | null>(event?.projectId ?? null);
  const [markdown, setMarkdown] = useState('');
  const recurring = !!event?.recurrence?.occurrence;
  const [scope, setScope] = useState<Scope>('this');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [id] = useState(newTaskId);

  // Markdown lives only on the full record; load it once for editing.
  useEffect(() => {
    if (!event) return;
    let active = true;
    void api.calendarEvents.get({ id: event.id, ...(event.recurrence?.occurrence ? { occurrence: event.recurrence.occurrence } : {}) })
      .then((r) => { if (active && r.ok) setMarkdown(r.value.markdown); });
    return () => { active = false; };
  }, [event]);

  const buildTime = (): CalendarEventTime | string => {
    if (allDay) return endDate < startDate ? '结束日期不能早于开始日期。' : { kind: 'all-day', startDate, endDate };
    const startInstant = localInstant(startDate, startTime, zone);
    const endInstant = localInstant(endDate, endTime, zone);
    return endInstant <= startInstant ? '结束时间要晚于开始时间。' : { kind: 'timed', startInstant, endInstant, timeZone: zone };
  };
  const target = (): CalendarRecurrenceTarget | undefined =>
    !recurring ? undefined : scope === 'all' ? { scope: 'all' } : { scope, occurrence: event!.recurrence!.occurrence! };
  const freshRevision = async (): Promise<number | string> => {
    const fresh = await api.calendarEvents.get({ id: event!.id, ...(recurring && scope !== 'all' ? { occurrence: event!.recurrence!.occurrence! } : {}) });
    return fresh.ok ? fresh.value.revision : errorText(fresh.error);
  };

  const submit = async () => {
    if (!title.trim()) { setError('请输入日程标题。'); return; }
    const time = buildTime();
    if (typeof time === 'string') { setError(time); return; }
    setSaving(true);
    let result;
    if (!event) result = await api.calendarEvents.create({ id, title: title.trim(), time, projectId, markdown });
    else {
      const revision = await freshRevision();
      if (typeof revision === 'string') { setSaving(false); setError(revision); return; }
      result = await api.calendarEvents.update({ id: event.id, expectedRevision: revision, ...(target() ? { target: target()! } : {}),
        changes: { title: title.trim(), time, projectId, markdown } });
    }
    setSaving(false);
    if (!result.ok) { setError(errorText(result.error)); return; }
    toast('success', event ? '日程已保存' : '日程已添加');
    onClose();
  };
  const remove = async () => {
    setSaving(true);
    const revision = await freshRevision();
    if (typeof revision === 'string') { setSaving(false); setError(revision); return; }
    const result = await api.calendarEvents.delete({ id: event!.id, expectedRevision: revision, ...(target() ? { target: target()! } : {}) });
    setSaving(false);
    if (!result.ok) { setError(errorText(result.error)); return; }
    toast('success', '日程已删除');
    onClose();
  };

  if (confirmDelete) return <Dialog title="确认要删除这个日程吗？" description={recurring ? `将删除：${scopeNames[scope]}。删除后不能恢复。` : '删除后不能恢复，图片也会一并清理。'}
    onClose={() => setConfirmDelete(false)} footer={<>
      <button type="button" className="btn btn-ghost" data-close onClick={() => setConfirmDelete(false)}>先不删</button>
      <button type="button" className="btn btn-danger" disabled={saving} onClick={() => void remove()}>{saving && <Spinner />}删除日程</button>
    </>}>{error && <Notice tone="error">{error}</Notice>}</Dialog>;

  return <Dialog title={event ? '编辑日程' : '新建日程'} wide
    description={event?.recurrence?.rule ? `重复日程 · ${eventRecurrenceLabel(event.recurrence.rule)}` : undefined}
    onClose={onClose} footer={<>
      {event && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={() => setConfirmDelete(true)}>删除</button>}
      <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
      <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>{saving && <Spinner />}{event ? '保存' : '添加日程'}</button>
    </>}>
    <div className="field">
      <label className="field-label" htmlFor="event-title">标题</label>
      <input id="event-title" className="input full" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="比如：牙科复诊" />
    </div>
    <label className="checkbox-label"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />全天</label>
    <div className="field-row">
      <div className="field">
        <label className="field-label" htmlFor="event-start">开始</label>
        <div className="field-row">
          <input id="event-start" type="date" className="input" value={startDate} onChange={(e) => { setStartDate(e.target.value); if (e.target.value > endDate) setEndDate(e.target.value); }} />
          {!allDay && <input type="time" aria-label="开始时刻" className="input" value={startTime} onChange={(e) => setStartTime(e.target.value)} />}
        </div>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="event-end">结束</label>
        <div className="field-row">
          <input id="event-end" type="date" className="input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          {!allDay && <input type="time" aria-label="结束时刻" className="input" value={endTime} onChange={(e) => setEndTime(e.target.value)} />}
        </div>
      </div>
    </div>
    <div className="field">
      <label className="field-label" htmlFor="event-project">项目</label>
      <ProjectSelect id="event-project" value={projectId} onChange={setProjectId} projects={projects.data?.items ?? []} />
    </div>
    <div className="field">
      <label className="field-label" htmlFor="event-notes">备注</label>
      <textarea id="event-notes" className="textarea" style={{ minHeight: 88 }} value={markdown} onChange={(e) => setMarkdown(e.target.value)} placeholder="支持 Markdown 和链接" />
    </div>
    {recurring && <div className="field">
      <span className="field-label">修改范围</span>
      <div className="segmented" role="group" aria-label="修改范围">
        {(['this', 'future', 'all'] as const).map((s) => <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)}>{scopeNames[s]}</button>)}
      </div>
    </div>}
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
