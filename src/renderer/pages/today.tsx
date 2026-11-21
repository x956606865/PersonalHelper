import { usePageEnabled } from '../lib/navigation';
import { useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { TodaySnapshot, TodayTaskEntry } from '../../contracts/schedule';
import type { CalendarEventSummary } from '../../contracts/calendar-events';
import type { HolidayDay } from '../../contracts/holidays';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { buildTaskDate, daysBetween, displayTaskDate, eventRangeLabel, eventTimes, monthDay, nowTimeIn, relativeDay,
  taskDateLabel, taskRecurrenceLabel, todayIn, weekday } from '../lib/time';
import { Icon } from '../components/icon';
import { CheckButton, LoadError, Skeleton, useAction, useToast } from '../components/ui';
import { EventDialog, TaskCreateDialog } from '../components/forms';
import type { Navigate } from '../app';
import { TodayReleases } from './releases';

export function holidayBadge(day: HolidayDay | undefined): { text: string; tone: '' | ' badge-accent' | ' badge-warning' } | null {
  if (!day) return null;
  switch (day.kind) {
    case 'holiday': return { text: `${day.name ?? '假日'} · 休`, tone: ' badge-accent' };
    case 'makeup-workday': return { text: `${day.name ?? ''}调休补班`, tone: ' badge-warning' };
    case 'weekday': return { text: '工作日', tone: '' };
    case 'weekend': return { text: '周末', tone: '' };
    default: return { text: '节假日数据缺失', tone: ' badge-warning' };
  }
}

export function TodayPage({ zone, navigate }: { zone: string; navigate: Navigate }) {
  useClock();
  const today = todayIn(zone);
  const now = nowTimeIn(zone);
  const snap = useLive(() => api.schedule.today({ date: today, timeZone: zone }), [(l) => api.schedule.subscribe(l)], [today, zone]);
  const [dialog, setDialog] = useState<{ kind: 'task' } | { kind: 'event'; event?: CalendarEventSummary }>();
  const s = snap.data;
  const holiday = holidayBadge(s?.holidays.days[0]);
  return <div className="page">
    <div className="page-inner">
      <header className="page-head">
        <div>
          <div className="title-row">
            <h1 className="page-title num">{monthDay(today)} {weekday(today)}</h1>
            {holiday && <span className={`badge${holiday.tone}`}>{holiday.text}</span>}
          </div>
          <p className="page-desc num">{s ? summary(s) : '正在读取今天的安排…'}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setDialog({ kind: 'event' })}><Icon name="calendarPlus" />新建日程</button>
          <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'task' })}><Icon name="plus" />新建任务</button>
        </div>
      </header>
      {snap.error && <LoadError message={errorText(snap.error)} onRetry={snap.reload} />}
      {!s && !snap.error && <Skeleton rows={4} />}
      {s && <div className="columns">
        <div className="col-main">
          <TodayTasks snapshot={s} zone={zone} today={today} onReload={snap.reload} onAdd={() => setDialog({ kind: 'task' })} navigate={navigate} />
          <OverdueTasks entries={s.overdueTasks} zone={zone} today={today} onReload={snap.reload} />
        </div>
        <div className="col-side">
          <TodayEvents snapshot={s} zone={zone} today={today} now={now} onOpen={(event) => setDialog({ kind: 'event', event })} />
          <TodayMilestones snapshot={s} today={today} onReload={snap.reload} navigate={navigate} />
          <TodayReleases entries={s.releases} onReload={snap.reload} />
        </div>
      </div>}
    </div>
    {dialog?.kind === 'task' && <TaskCreateDialog zone={zone} defaults={{ plannedDate: today }} onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'event' && <EventDialog zone={zone} date={today} event={dialog.event} onClose={() => setDialog(undefined)} />}
  </div>;
}

function summary(s: TodaySnapshot): string {
  const parts = [`${s.events.length} 项日程`, `${s.todayTasks.length} 项待办`];
  if (s.overdueTasks.length) parts.push(`${s.overdueTasks.length} 项旧任务没做完`);
  if (s.milestones.length) parts.push(`${s.milestones.length} 个里程碑`);
  return parts.join(' · ');
}

function TaskMeta({ entry, zone, today }: { entry: TodayTaskEntry; zone: string; today: string }) {
  const { task } = entry;
  return <span className="row-meta num">
    {task.planned && <span>计划 {taskDateLabel(task.planned, zone, today)}</span>}
    {task.due && <span className="em">截止 {taskDateLabel(task.due, zone, today)}</span>}
    {task.recurrence && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="repeat" size={12} />{taskRecurrenceLabel(task.recurrence)}</span>}
  </span>;
}

function TodayTasks({ snapshot, zone, today, onReload, onAdd, navigate }: { snapshot: TodaySnapshot; zone: string; today: string;
  onReload: () => void; onAdd: () => void; navigate: Navigate }) {
  const todoEnabled = usePageEnabled('todo');
  const { run, pending } = useAction();
  const toast = useToast();
  const serverIds = useMemo(() => snapshot.todayTasks.map((e) => e.task.id), [snapshot]);
  const [order, setOrder] = useState(serverIds);
  const [dragId, setDragId] = useState<string>();
  const [overId, setOverId] = useState<string | null>();
  useEffect(() => setOrder(serverIds), [serverIds]);
  const byId = new Map(snapshot.todayTasks.map((e) => [e.task.id, e]));
  const entries = order.map((id) => byId.get(id)).filter((e): e is TodayTaskEntry => !!e);

  // Ordering never changes dates; it submits the full permutation against the captured revision.
  const commit = async (ids: string[]) => {
    if (ids.join() === serverIds.join()) return;
    setOrder(ids);
    const result = await api.todayOrdering.reorder({ date: snapshot.date, timeZone: snapshot.timeZone,
      expectedRevision: snapshot.taskOrder.revision, taskIds: ids });
    if (!result.ok) { toast('error', errorText(result.error)); setOrder(serverIds); onReload(); }
  };
  const move = (id: string, beforeId: string | null) => {
    const rest = order.filter((x) => x !== id);
    const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
    rest.splice(at < 0 ? rest.length : at, 0, id);
    void commit(rest);
  };
  const onGripKey = (event: ReactKeyboardEvent, id: string) => {
    const i = order.indexOf(id);
    if (event.key === 'ArrowUp' && i > 0) { event.preventDefault(); move(id, order[i - 1]!); }
    if (event.key === 'ArrowDown' && i < order.length - 1) { event.preventDefault(); move(id, order[i + 2] ?? null); }
  };
  const complete = (entry: TodayTaskEntry) => void run(entry.task.id, () => api.tasks.setCompleted({ id: entry.task.id,
    expectedRevision: entry.task.revision, completed: true }), { onFail: onReload,
    success: entry.task.recurrence ? '本期已完成，下一期已排好' : undefined });
  const reopen = (entry: TodayTaskEntry) => void run(entry.task.id, () => api.tasks.setCompleted({ id: entry.task.id,
    expectedRevision: entry.task.revision, completed: false }), { onFail: onReload });

  return <section className="card list-card" aria-labelledby="h-todo">
    <div className="card-head">
      <h2 id="h-todo" className="card-title">今日待办<span className="count num">{entries.length}</span></h2>
      {entries.length > 1 && <span className="caption muted">拖动调整顺序，不会改动日期</span>}
    </div>
    <ul className="plain-list" onDragOver={(e) => { if (dragId) { e.preventDefault(); } }}
      onDrop={(e) => { e.preventDefault(); if (dragId) move(dragId, overId ?? null); setDragId(undefined); setOverId(undefined); }}>
      {entries.map((entry) => {
        const { task, project } = entry;
        return <li key={task.id} className={`row${dragId === task.id ? ' dragging' : ''}${overId === task.id && dragId !== task.id ? ' drop-before' : ''}`}
          draggable onDragStart={(e) => { setDragId(task.id); e.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={() => { setDragId(undefined); setOverId(undefined); }}
          onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverId(task.id); } }}>
          <span className="grip" tabIndex={0} role="button" aria-label={`调整「${task.title}」的位置，用上下方向键移动`} onKeyDown={(e) => onGripKey(e, task.id)}><Icon name="grip" size={14} /></span>
          <CheckButton done={false} pending={pending[task.id]} label={`完成 ${task.title}`} onClick={() => complete(entry)} />
          <button type="button" className="row-button" disabled={!todoEnabled} onClick={() => navigate({ page: 'todo', taskId: task.id, view: { kind: 'all' } })}>
            <span className="row-main"><span className="row-title" data-selectable>{task.title}</span><TaskMeta entry={entry} zone={zone} today={today} /></span>
          </button>
          {project && <span className="badge">{project.name}</span>}
        </li>;
      })}
    </ul>
    {!entries.length && <p className="empty-inline">今天没有待办，可以歇一歇，或者先加一件。</p>}
    <button type="button" className="btn btn-ghost subtle" style={{ width: '100%', justifyContent: 'flex-start', height: 36, marginTop: 4 }} onClick={onAdd}>
      <Icon name="plus" />添加今天的任务
    </button>
    {snapshot.completedTasks.length > 0 && <div style={{ marginTop: 8, padding: '12px 8px 0', borderTop: '1px solid var(--border)' }}>
      <h3 className="caption muted" style={{ fontWeight: 500, marginBottom: 4 }}>今日已完成 · <span className="num">{snapshot.completedTasks.length}</span></h3>
      <ul className="plain-list">
        {snapshot.completedTasks.map((entry) => <li key={entry.task.id} className="row compact" style={{ paddingLeft: 22 }}>
          <CheckButton done pending={pending[entry.task.id]} label={`撤销完成 ${entry.task.title}`} onClick={() => reopen(entry)} />
          <span className="row-title done grow" data-selectable>{entry.task.title}</span>
          {entry.task.completedAt && <span className="caption muted num">{displayTaskDate({ kind: 'datetime', instant: entry.task.completedAt, timeZone: zone }, zone).time}</span>}
        </li>)}
      </ul>
    </div>}
  </section>;
}

function OverdueTasks({ entries, zone, today, onReload }: { entries: TodayTaskEntry[]; zone: string; today: string; onReload: () => void }) {
  const { run, pending } = useAction();
  if (!entries.length) return null;
  const moveToToday = (entry: TodayTaskEntry) => {
    const { task } = entry;
    // Move only the field that is actually overdue; the other date keeps its meaning.
    const field = task.planned && displayTaskDate(task.planned, zone).date < today ? 'planned' : 'due';
    const value = task[field]!;
    const built = buildTaskDate(today, displayTaskDate(value, zone).time ?? '', zone);
    void run(task.id, async () => built.ok ? api.tasks.update({ id: task.id, expectedRevision: task.revision,
      changes: { [field]: built.value.value }, ...(task.recurrence ? { recurrenceScope: 'current' as const } : {}) }) : built,
    { onFail: onReload, success: field === 'planned' ? '计划已改到今天' : '截止已改到今天' });
  };
  const complete = (entry: TodayTaskEntry) => void run(entry.task.id, () => api.tasks.setCompleted({ id: entry.task.id,
    expectedRevision: entry.task.revision, completed: true }), { onFail: onReload });
  return <section className="card list-card" aria-labelledby="h-old">
    <div className="card-head">
      <h2 id="h-old" className="card-title">未完成旧任务<span className="count num">{entries.length}</span></h2>
      <span className="caption muted">保留原日期，可以直接改到今天</span>
    </div>
    <ul className="plain-list">
      {entries.map((entry) => {
        const { task } = entry;
        const dueDate = task.due ? displayTaskDate(task.due, zone).date : null;
        const late = dueDate && dueDate < today ? daysBetween(dueDate, today) : 0;
        return <li key={task.id} className="row" style={{ paddingLeft: 22 }}>
          <CheckButton done={false} pending={pending[task.id]} label={`完成 ${task.title}`} onClick={() => complete(entry)} />
          <span className="row-main">
            <span className="row-title" data-selectable>{task.title}</span>
            <span className="row-meta num">
              {task.planned && <span>计划 {taskDateLabel(task.planned, zone, today)}</span>}
              {task.due && <span className={late ? 'danger-text' : 'em'}>截止 {taskDateLabel(task.due, zone, today)}{late ? ` · 已过 ${late} 天` : ''}</span>}
            </span>
          </span>
          {entry.project && <span className="badge">{entry.project.name}</span>}
          <button type="button" className="btn btn-sm btn-ghost" disabled={pending[task.id]} onClick={() => moveToToday(entry)}>改到今天</button>
        </li>;
      })}
    </ul>
  </section>;
}

function TodayEvents({ snapshot, zone, today, now, onOpen }: { snapshot: TodaySnapshot; zone: string; today: string; now: string;
  onOpen: (event: CalendarEventSummary) => void }) {
  const items = snapshot.events.map((entry) => ({ entry, t: eventTimes(entry.event.time, zone) }));
  const allDay = items.filter((i) => i.t.allDay || (i.t.startDate < today && i.t.endDate > today));
  const timed = items.filter((i) => !allDay.includes(i)).sort((a, b) => sortKey(a.t, today).localeCompare(sortKey(b.t, today)));
  const nowIndex = timed.findIndex((i) => sortKey(i.t, today) > now);
  const nowLine = <li key="now" className="tl-now" aria-label={`现在 ${now}`}><span className="tl-time num">{now}</span><span className="dot" /><span className="line" /></li>;
  return <section className="card" aria-labelledby="h-sched">
    <h2 id="h-sched" className="card-title" style={{ marginBottom: 12 }}>今日日程</h2>
    {allDay.map(({ entry }) => <button key={entry.key} type="button" className="allday" onClick={() => onOpen(entry.event)}>
      <span className="caption muted">全天</span><span className="grow ellipsis">{entry.event.title}</span>
      {entry.event.recurrence && <Icon name="repeat" size={12} label="重复日程" />}
      <span className="caption muted num">{eventRangeLabel(entry.event.time, zone, today).replace('全天 · ', '').replace('全天', '')}</span>
    </button>)}
    <ol className="timeline">
      {timed.flatMap(({ entry, t }, index) => {
        const past = t.endDate === today && (t.end ?? '') <= now;
        const row = <li key={entry.key} className={`tl-item${past ? ' past' : ''}`}>
          <span className="tl-time num">{t.startDate < today ? '00:00' : t.start}</span>
          <button type="button" className="event-button tl-body" onClick={() => onOpen(entry.event)}>
            <span className="row-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{entry.event.title}
              {entry.event.recurrence && <Icon name="repeat" size={12} label="重复日程" className="muted" />}</span>
            <span className="caption muted num" style={{ display: 'block' }}>{eventRangeLabel(entry.event.time, zone, today)}{entry.project ? ` · ${entry.project.name}` : ''}{past ? ' · 已结束' : ''}</span>
          </button>
        </li>;
        return index === nowIndex ? [nowLine, row] : [row];
      })}
      {timed.length > 0 && nowIndex === -1 && nowLine}
    </ol>
    {!items.length && <p className="empty-inline">今天没有日程。</p>}
  </section>;
}
const sortKey = (t: ReturnType<typeof eventTimes>, today: string) => t.startDate < today ? '00:00' : t.start ?? '00:00';

function TodayMilestones({ snapshot, today, onReload, navigate }: { snapshot: TodaySnapshot; today: string; onReload: () => void; navigate: Navigate }) {
  const projectsEnabled = usePageEnabled('projects');
  const { run, pending } = useAction();
  if (!snapshot.milestones.length) return null;
  return <section className="card" aria-labelledby="h-ms">
    <h2 id="h-ms" className="card-title" style={{ marginBottom: 8 }}>里程碑</h2>
    {snapshot.milestones.map(({ milestone: m, project }) => {
      const reached = m.status === 'achieved';
      const overdue = !reached && m.targetDate !== null && m.targetDate < today;
      return <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0' }}>
        <span style={{ display: 'flex', color: reached ? 'var(--success)' : 'var(--muted-foreground)' }}><Icon name="flag" /></span>
        <button type="button" className="row-button" disabled={!projectsEnabled} onClick={() => navigate({ page: 'projects', projectId: project.id })}>
          <span className="row-main">
            <span className="row-title">{m.title}</span>
            <span className={`caption num ${reached ? 'success-text' : overdue ? 'danger-text' : 'muted'}`}>
              {reached ? '已达成' : m.targetDate ? `目标 ${relativeDay(m.targetDate, today)}${overdue ? ` · 已过 ${daysBetween(m.targetDate, today)} 天` : ''}` : ''} · {project.name}
            </span>
          </span>
        </button>
        <button type="button" className="btn btn-sm btn-secondary" disabled={pending[m.id]}
          onClick={() => void run(m.id, () => api.milestones.setAchieved({ id: m.id, expectedRevision: m.revision, achieved: !reached }), { onFail: onReload })}>
          {reached ? '撤销' : '标为达成'}
        </button>
      </div>;
    })}
  </section>;
}
