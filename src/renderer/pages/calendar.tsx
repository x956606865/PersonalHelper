import { useMemo, useState } from 'react';
import type { DragEvent } from 'react';
import type { HolidayDay } from '../../contracts/holidays';
import { Temporal } from '@js-temporal/polyfill';
import type { CalendarEntry, CalendarSnapshot, ScheduleKind } from '../../contracts/schedule';
import type { CalendarEventSummary } from '../../contracts/calendar-events';
import { prepareCalendarReschedule } from '../../contracts/calendar-rescheduling';
import type { CalendarRescheduleInput } from '../../contracts/calendar-rescheduling';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { addDays, displayTaskDate, eventRangeLabel, eventTimes, monthDay, relativeDay, todayIn, WEEKDAYS, weekday } from '../lib/time';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Skeleton, useAction, useToast } from '../components/ui';
import { EventDialog, useProjects } from '../components/forms';
import { holidayBadge } from './today';

type ProjectFilter = { kind: 'all' } | { kind: 'unassigned' } | { kind: 'project'; projectId: string };
const typeLabels: Record<ScheduleKind, string> = { event: '日程', task: '任务', milestone: '里程碑', holiday: '节假日', release: '作品发售' };
// Minimal release display added with Schedule 0.5.0; the designed treatment is left to the UI work.
const releaseTitle = (r: { title: string; volume: string | null }) => r.volume === null ? r.title : `${r.title} ${r.volume}`;
const releaseCaption = (r: { state: string; editionConfirmed: boolean }) =>
  ['作品发售', r.state === 'canceled' ? '已取消' : r.state === 'removed' ? '来源已移除' : null, r.editionConfirmed ? null : '版本未确认'].filter(Boolean).join(' · ');
const roleLabel = (roles: Array<'planned' | 'due'>) => roles.length === 2 ? '计划·截止' : roles[0] === 'planned' ? '计划' : '截止';

function monthRange(anchor: string) {
  const first = Temporal.PlainDate.from(anchor).with({ day: 1 });
  const start = first.subtract({ days: first.dayOfWeek - 1 });
  const last = first.add({ months: 1 }).subtract({ days: 1 });
  const end = last.add({ days: 7 - last.dayOfWeek });
  return { first, startDate: start.toString(), endDate: end.toString() };
}

export function CalendarPage({ zone, initialDate }: { zone: string; initialDate?: string }) {
  useClock(60_000);
  const today = todayIn(zone);
  const [mode, setMode] = useState<'month' | 'day'>('month');
  const [anchor, setAnchor] = useState(initialDate ?? today);
  const [selected, setSelected] = useState(initialDate ?? today);
  const [types, setTypes] = useState<ScheduleKind[]>(['event', 'task', 'milestone', 'holiday']);
  const [project, setProject] = useState<ProjectFilter>({ kind: 'all' });
  const [includeArchived, setIncludeArchived] = useState(false);
  const [dialog, setDialog] = useState<{ date: string; event?: CalendarEventSummary }>();
  const projects = useProjects(includeArchived ? 'all' : 'active');
  const range = mode === 'month' ? monthRange(anchor) : { first: Temporal.PlainDate.from(selected), startDate: selected, endDate: selected };
  const snap = useLive(() => api.schedule.calendar({ startDate: range.startDate, endDate: range.endDate, timeZone: zone,
    types, project, includeArchived }), [(l) => api.schedule.subscribe(l)],
  [range.startDate, range.endDate, zone, types.join(), JSON.stringify(project), includeArchived]);
  const [shown, setShown] = useState<CalendarSnapshot>();
  // Keep the previous month on screen while the next one loads, so the grid never flashes empty.
  if (snap.data && snap.data !== shown) setShown(snap.data);
  const s = snap.data ?? shown;
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>();
    for (const entry of s?.entries ?? []) map.set(entry.date, [...(map.get(entry.date) ?? []), entry]);
    for (const list of map.values()) list.sort((a, b) => entrySort(a, zone).localeCompare(entrySort(b, zone)));
    return map;
  }, [s, zone]);
  const holidayOf = (date: string) => s?.holidays?.days.find((d) => d.date === date);
  const reschedule = useReschedule(s, zone, snap.reload);

  const step = (dir: -1 | 1) => {
    if (mode === 'month') { const next = range.first.add({ months: dir }).toString(); setAnchor(next); }
    else { const next = addDays(selected, dir); setSelected(next); setAnchor(next); }
  };
  const goToday = () => { setAnchor(today); setSelected(today); };
  const toggleType = (t: ScheduleKind) => setTypes((list) => list.includes(t) ? list.filter((x) => x !== t) : [...list, t]);

  const weeks: string[][] = [];
  if (mode === 'month') {
    let d = range.startDate;
    while (d <= range.endDate) { const w: string[] = []; for (let i = 0; i < 7; i++) { w.push(d); d = addDays(d, 1); } weeks.push(w); }
  }
  const title = mode === 'month' ? `${range.first.year} 年 ${range.first.month} 月` : `${monthDay(selected)} ${weekday(selected)}`;

  return <div className="page">
    <div className="page-inner" style={{ maxWidth: 1240 }}>
      <header className="page-head">
        <div>
          <h1 className="page-title num">{title}</h1>
          <p className="page-desc">{mode === 'month' ? '拖动日程或任务到另一天，就能改日期' : relativeDay(selected, today)}</p>
        </div>
        <div className="head-actions">
          <div className="segmented" role="group" aria-label="视图">
            <button type="button" aria-pressed={mode === 'month'} onClick={() => { setMode('month'); setAnchor(selected); }}>月</button>
            <button type="button" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>日</button>
          </div>
          <span style={{ display: 'inline-flex', gap: 2 }}>
            <button type="button" className="btn btn-ghost btn-icon" aria-label={mode === 'month' ? '上个月' : '前一天'} onClick={() => step(-1)}><Icon name="chevronLeft" /></button>
            <button type="button" className="btn btn-secondary" onClick={goToday}>今天</button>
            <button type="button" className="btn btn-ghost btn-icon" aria-label={mode === 'month' ? '下个月' : '后一天'} onClick={() => step(1)}><Icon name="chevronRight" /></button>
          </span>
          <button type="button" className="btn btn-primary" onClick={() => setDialog({ date: selected })}><Icon name="plus" />新建日程</button>
        </div>
      </header>

      <div className="field-row">
        {(Object.keys(typeLabels) as ScheduleKind[]).map((t) => <button key={t} type="button" className="chip" aria-pressed={types.includes(t)} onClick={() => toggleType(t)}>{typeLabels[t]}</button>)}
        <span style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 4px' }} />
        <select className="select" style={{ height: 28, fontSize: 12 }} aria-label="按项目筛选"
          value={project.kind === 'project' ? project.projectId : project.kind}
          onChange={(e) => { const v = e.target.value; setProject(v === 'all' || v === 'unassigned' ? { kind: v } : { kind: 'project', projectId: v }); }}>
          <option value="all">全部项目</option>
          <option value="unassigned">不属于项目</option>
          {(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.status === 'archived' ? '（已归档）' : ''}</option>)}
        </select>
        <span className="grow" />
        <label className="checkbox-label caption muted"><input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />显示已归档项目</label>
      </div>

      {snap.error && <LoadError message={errorText(snap.error)} onRetry={snap.reload} />}
      {s?.recurrenceCoverage.missingYears.length ? <p className="caption muted">缺少 {s.recurrenceCoverage.missingYears.join('、')} 年的节假日数据，“仅工作日”重复日程在这些年份可能没显示。</p> : null}
      {!s && !snap.error && <Skeleton rows={5} />}

      {s && mode === 'month' && <div className="columns">
        <div className="cal-wrap">
          <div className="cal" role="grid" aria-label={title}>
            <div className="cal-head" role="row">{WEEKDAYS.map((w) => <div key={w} role="columnheader">{w}</div>)}</div>
            {weeks.map((week) => <div key={week[0]} className="cal-week" role="row">
              {week.map((date) => <DayCell key={date} date={date} today={today} zone={zone} inMonth={Temporal.PlainDate.from(date).month === range.first.month}
                selected={date === selected} entries={byDate.get(date) ?? []} holiday={types.includes('holiday') ? holidayOf(date) : undefined}
                onSelect={() => setSelected(date)} onDrop={reschedule.drop} />)}
            </div>)}
          </div>
        </div>
        <DayPanel date={selected} today={today} zone={zone} entries={byDate.get(selected) ?? []} holiday={holidayOf(selected)}
          onOpenEvent={(event) => setDialog({ date: selected, event })} onAdd={() => setDialog({ date: selected })} onReload={snap.reload} />
      </div>}
      {s && mode === 'day' && <DayPanel big date={selected} today={today} zone={zone} entries={byDate.get(selected) ?? []} holiday={holidayOf(selected)}
        onOpenEvent={(event) => setDialog({ date: selected, event })} onAdd={() => setDialog({ date: selected })} onReload={snap.reload} />}
    </div>
    {dialog && <EventDialog zone={zone} date={dialog.date} event={dialog.event} onClose={() => setDialog(undefined)} />}
    {reschedule.ui}
  </div>;
}

function entrySort(entry: CalendarEntry, zone: string): string {
  if (entry.kind === 'event') {
    const t = eventTimes(entry.event.time, zone);
    return t.allDay || t.startDate < entry.date ? '0' : `1${t.start}`;
  }
  return entry.kind === 'milestone' ? '2' : '3';
}

function DayCell({ date, today, zone, inMonth, selected, entries, holiday, onSelect, onDrop }: {
  date: string; today: string; zone: string; inMonth: boolean; selected: boolean; entries: CalendarEntry[];
  holiday: HolidayDay | undefined; onSelect: () => void; onDrop: (key: string, from: string, to: string) => void;
}) {
  const [over, setOver] = useState(false);
  const d = Temporal.PlainDate.from(date);
  const tag = holiday?.kind === 'holiday' ? '休' : holiday?.kind === 'makeup-workday' ? '班' : '';
  const visible = entries.slice(0, 3);
  return <div role="gridcell" tabIndex={0} aria-selected={selected} aria-label={`${monthDay(date)}${entries.length ? `，${entries.length} 项` : ''}${holiday?.name ? `，${holiday.name}` : ''}`}
    className={`cal-cell${inMonth ? '' : ' outside'}${selected ? ' selected' : ''}${over ? ' drop' : ''}`}
    onClick={onSelect} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
    onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-reipanel-entry')) { e.preventDefault(); setOver(true); } }}
    onDragLeave={() => setOver(false)}
    onDrop={(e) => { e.preventDefault(); setOver(false); const raw = e.dataTransfer.getData('application/x-reipanel-entry');
      if (raw) { const { key, from } = JSON.parse(raw) as { key: string; from: string }; onDrop(key, from, date); } }}>
    <span className="cal-daynum">
      <span className={`cal-num num${date === today ? ' today' : ''}`}>{d.day === 1 ? `${d.month} 月 1 日` : d.day}</span>
      {tag && <span className={`cal-tag${tag === '班' ? ' work' : ''}`} title={holiday?.name ?? undefined}>{tag}</span>}
    </span>
    {visible.map((entry) => <EntryChip key={entry.key} entry={entry} zone={zone} />)}
    {entries.length > 3 && <span className="cal-more">还有 {entries.length - 3} 项</span>}
  </div>;
}

function EntryChip({ entry, zone }: { entry: CalendarEntry; zone: string }) {
  const drag = (e: DragEvent) => {
    e.stopPropagation();
    e.dataTransfer.setData('application/x-reipanel-entry', JSON.stringify({ key: entry.key, from: entry.date }));
    e.dataTransfer.effectAllowed = 'move';
  };
  if (entry.kind === 'event') {
    const t = eventTimes(entry.event.time, zone);
    const spanning = t.allDay || t.startDate !== t.endDate;
    return <span className={`cal-chip${spanning ? ' allday' : ''}`} draggable onDragStart={drag} title={entry.event.title}>
      <span className="ellipsis num">{!t.allDay && t.startDate === entry.date ? `${t.start} ` : ''}{entry.event.title}</span>
    </span>;
  }
  if (entry.kind === 'task') {
    const done = entry.task.status === 'completed';
    return <span className={`cal-chip${done ? ' done' : ''}`} draggable={!done} onDragStart={drag} title={entry.task.title}>
      <span className={`ring${done ? ' done' : entry.roles.includes('due') ? ' due' : ''}`} />
      <span className="ellipsis">{roleLabel(entry.roles)} · {entry.task.title}</span>
    </span>;
  }
  if (entry.kind === 'release') {
    const done = entry.task?.status === 'completed';
    return <span className={`cal-chip${done || entry.release.state !== 'scheduled' ? ' done' : ''}`} title={releaseCaption(entry.release)}>
      <Icon name="book" size={12} /><span className="ellipsis">{releaseTitle(entry.release)}</span>
    </span>;
  }
  const done = entry.milestone.status === 'achieved';
  return <span className={`cal-chip milestone${done ? ' done' : ''}`} title={entry.milestone.title}>
    <Icon name="flag" size={12} /><span className="ellipsis">{entry.milestone.title}</span>
  </span>;
}

function DayPanel({ date, today, zone, entries, holiday, onOpenEvent, onAdd, onReload, big }: {
  date: string; today: string; zone: string; entries: CalendarEntry[]; holiday: HolidayDay | undefined;
  onOpenEvent: (event: CalendarEventSummary) => void; onAdd: () => void; onReload: () => void; big?: boolean;
}) {
  const { run, pending } = useAction();
  const badge = holiday && (holiday.kind === 'holiday' || holiday.kind === 'makeup-workday' || holiday.kind === 'unknown') ? holidayBadge(holiday) : null;
  return <aside className={`card${big ? '' : ' day-panel'}`} aria-label="当天安排" style={big ? undefined : { alignSelf: 'flex-start' }}>
    {!big && <div className="title-row">
      <h2 className="num" style={{ fontSize: 18, lineHeight: '28px', fontWeight: 600 }}>{monthDay(date)}{date === today ? ' · 今天' : ''}</h2>
      {badge && <span className={`badge${badge.tone}`}>{badge.text}</span>}
    </div>}
    {big && badge && <span className={`badge${badge.tone}`}>{badge.text}</span>}
    <p className="caption muted num" style={{ margin: '2px 0 12px' }}>{entries.length ? `共 ${entries.length} 项` : ''}</p>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {entries.map((entry) => {
        if (entry.kind === 'event') return <button key={entry.key} type="button" className="day-item" onClick={() => onOpenEvent(entry.event)}>
          <span className="day-time num">{eventTimes(entry.event.time, zone).allDay ? '全天' : eventTimes(entry.event.time, zone).startDate < date ? '接上' : eventTimes(entry.event.time, zone).start}</span>
          <span className="grow"><span className="row-title" style={{ display: 'block' }}>{entry.event.title}</span>
            <span className="caption muted num">日程 · {eventRangeLabel(entry.event.time, zone, date)}{entry.project ? ` · ${entry.project.name}` : ''}</span></span>
          {entry.event.recurrence && <Icon name="repeat" size={12} label="重复日程" />}
        </button>;
        if (entry.kind === 'task') {
          const done = entry.task.status === 'completed';
          const task = entry.task;
          return <div key={entry.key} className="day-item">
            <span className="day-time num">{(() => { const v = task[entry.roles[0]!]; return v?.kind === 'datetime' ? displayTaskDate(v, zone).time : null; })() ?? roleLabel(entry.roles)}</span>
            <span className="grow"><span className={`row-title${done ? ' done' : ''}`} style={{ display: 'block' }}>{task.title}</span>
              <span className="caption muted">{roleLabel(entry.roles)}任务{done ? ' · 已完成' : ''}{entry.project ? ` · ${entry.project.name}` : ''}</span></span>
            <button type="button" className="btn btn-xs btn-ghost" disabled={pending[task.id] || (done && task.recurrence !== null)}
              onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: !done }), { onFail: onReload })}>
              {done ? '撤销' : '完成'}</button>
          </div>;
        }
        if (entry.kind === 'release') {
          const task = entry.task, done = task?.status === 'completed';
          return <div key={entry.key} className="day-item">
            <span className="day-time"><Icon name="book" size={14} /></span>
            <span className="grow"><span className={`row-title${done ? ' done' : ''}`} style={{ display: 'block' }}>{releaseTitle(entry.release)}</span>
              <span className="caption muted">{releaseCaption(entry.release)}{done ? ' · 已完成' : ''}</span></span>
            {task && <button type="button" className="btn btn-xs btn-ghost" disabled={pending[task.id]}
              onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: !done }), { onFail: onReload })}>
              {done ? '撤销' : '完成'}</button>}
          </div>;
        }
        const m = entry.milestone;
        const done = m.status === 'achieved';
        return <div key={entry.key} className="day-item">
          <span className="day-time"><Icon name="flag" size={14} /></span>
          <span className="grow"><span className="row-title" style={{ display: 'block' }}>{m.title}</span>
            <span className={`caption ${done ? 'success-text' : 'muted'}`}>里程碑{done ? ' · 已达成' : ''} · {entry.project.name}</span></span>
          <button type="button" className="btn btn-xs btn-ghost" disabled={pending[m.id]}
            onClick={() => void run(m.id, () => api.milestones.setAchieved({ id: m.id, expectedRevision: m.revision, achieved: !done }), { onFail: onReload })}>
            {done ? '撤销' : '达成'}</button>
        </div>;
      })}
      {!entries.length && <p className="empty-inline" style={{ textAlign: 'center', padding: 24 }}>这天没有安排</p>}
    </div>
    <button type="button" className="btn btn-ghost subtle" style={{ width: '100%', justifyContent: 'flex-start', marginTop: 8, height: 36 }} onClick={onAdd}>
      <Icon name="plus" />在这天添加日程
    </button>
  </aside>;
}

const choiceLabels: Record<string, string> = { planned: '只改计划日期', due: '只改截止日期', both: '计划和截止一起移动',
  current: '仅这一期', series: '整个重复系列', this: '仅本次', future: '本次及以后', all: '全部', earlier: '较早的一次', later: '较晚的一次' };
const choiceTitles: Record<string, string> = { 'task-role': '要移动哪个日期？', 'task-scope': '这是重复任务，要改哪一期？',
  'event-scope': '这是重复日程，要改哪些？', time: '目标日期的这个时刻出现两次（夏令时），用哪一次？' };

/** Drag-to-reschedule: the core's pure preparation asks for any missing choice before a single source write. */
function useReschedule(snapshot: CalendarSnapshot | undefined, zone: string, reload: () => void) {
  const toast = useToast();
  const [ask, setAsk] = useState<{ title: string; options: string[]; pick: (v: string) => void }>();
  const attempt = async (input: CalendarRescheduleInput): Promise<void> => {
    const prepared = prepareCalendarReschedule(input);
    if (!prepared.ok) { toast('error', errorText(prepared.error)); return; }
    const p = prepared.value;
    if (p.kind === 'noop') return;
    if (p.kind === 'needs-choice') {
      const field = p.choice === 'task-role' ? 'taskRole' : p.choice === 'task-scope' ? 'taskScope' : 'eventScope';
      setAsk({ title: choiceTitles[p.choice]!, options: p.options, pick: (v) => { setAsk(undefined); void attempt({ ...input, [field]: v }); } });
      return;
    }
    if (p.kind === 'needs-root') {
      const root = await api.calendarEvents.get({ id: p.eventId });
      if (!root.ok) { toast('error', errorText(root.error)); reload(); return; }
      void attempt({ ...input, rootEvent: root.value, recurrenceRule: root.value.recurrence?.rule ?? null });
      return;
    }
    if (p.kind === 'needs-time') {
      const missing = p.fields.find((f) => f.resolution.kind === 'nonexistent');
      if (missing) { toast('error', '目标日期的这个时刻因夏令时调整不存在，请打开详情手动选择时间。'); return; }
      const field = p.fields.find((f) => f.resolution.kind === 'ambiguous');
      if (field) setAsk({ title: choiceTitles.time!, options: ['earlier', 'later'], pick: (v) => { setAsk(undefined);
        void attempt({ ...input, timeChoices: { ...input.timeChoices, [field.field]: v as 'earlier' | 'later' } }); } });
      return;
    }
    const result = p.source === 'task' ? await api.tasks.update(p.update) : await api.calendarEvents.update(p.update);
    if (!result.ok) { toast('error', errorText(result.error)); reload(); return; }
    toast('success', p.warnings.length ? `已改期。${p.warnings.join(' ')}` : '已改期');
  };
  return {
    drop: (key: string, from: string, to: string) => {
      if (!snapshot || from === to) return;
      void attempt({ snapshot, entryKey: key, grabbedDate: from, targetDate: to, timeZone: zone });
    },
    ui: ask && <Dialog title={ask.title} onClose={() => setAsk(undefined)} footer={<button type="button" className="btn btn-ghost" data-close onClick={() => setAsk(undefined)}>取消</button>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {ask.options.map((o) => <button key={o} type="button" className="btn btn-secondary" style={{ justifyContent: 'flex-start' }} onClick={() => ask.pick(o)}>{choiceLabels[o] ?? o}</button>)}
      </div>
    </Dialog>,
  };
}
