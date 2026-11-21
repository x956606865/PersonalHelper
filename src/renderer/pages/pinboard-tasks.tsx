import { usePageEnabled } from '../lib/navigation';
import { useRef, useState, type ReactNode, type CSSProperties } from 'react';
import type { TaskTypography, WallTaskRow, WallTaskRef } from '../../contracts/pinboard';
import type { TodayTaskEntry } from '../../contracts/schedule';
import { newTaskId, type Result } from '../../contracts/result';
import { api, errorText } from '../lib/bridge';
import { useClock, useLive } from '../lib/live';
import { currentZone, todayIn, taskDateLabel } from '../lib/time';
import { Icon } from '../components/icon';
import { CheckButton, Skeleton, useAction } from '../components/ui';
import { Shell } from '../dashboard/cards';
import type { Navigate } from '../app';
import { noteFontFamily } from './pinboard-fonts';
import { WallPopover } from './pinboard-menu';
import { useWallLinks } from './pinboard-links';

type DisplayRow = WallTaskRow & { task: TodayTaskEntry['task']; done: boolean; detail?: string; late?: boolean };

async function readRows(panelId: number, today: string, zone: string): Promise<Result<DisplayRow[]>> {
  const snapshot = await api.schedule.today({ date: today, timeZone: zone });
  if (!snapshot.ok) return snapshot;
  const { todayTasks, overdueTasks, completedTasks } = snapshot.value;
  const open = [...todayTasks, ...overdueTasks];
  // The recurrence engine advances the same task ID to its next occurrence.
  const known = await api.pinboard.rememberTasks(panelId, open.map(({ task }) => ({
    taskId: task.id, occurrence: task.recurrence?.completedCount ?? -1, scheduledDate: task.recurrence?.scheduledDate ?? '',
    completedOccurrence: false, title: task.title,
  })));
  const byId = new Map([...open, ...completedTasks].map(entry => [entry.task.id, entry.task]));
  const missing = new Set(known.map(row => row.taskId).filter(id => !byId.has(id)));
  for (const result of await Promise.all(Array.from(missing, id => api.tasks.get({ id })))) {
    if (result.ok) byId.set(result.value.id, result.value);
    else if (result.error.code !== 'NOT_FOUND') return result;
  }
  const visible = new Map(open.map(entry => [entry.task.id, entry]));
  const overdue = new Set(overdueTasks.map(entry => entry.task.id));
  const rows: DisplayRow[] = [];
  const completed: WallTaskRef[] = [];
  for (const row of known) {
    const task = byId.get(row.taskId);
    if (!task) continue;
    const repeating = row.occurrence !== -1;
    const occurrence = task.recurrence?.completedCount ?? -1;
    const sameOccurrence = occurrence === row.occurrence && (task.recurrence?.scheduledDate ?? '') === row.scheduledDate;
    const done = repeating ? !sameOccurrence && (row.completedOccurrence || occurrence > row.occurrence)
      : !task.recurrence && task.status === 'completed';
    if (!done && (!visible.has(task.id) || !sameOccurrence)) continue;
    if (repeating && done && !row.completedOccurrence) completed.push({
      taskId: row.taskId, occurrence: row.occurrence, scheduledDate: row.scheduledDate, title: row.title, completedOccurrence: true,
    });
    const late = !done && overdue.has(task.id);
    const date = task.due ?? task.planned;
    rows.push({ ...row, task, done, title: done && repeating ? row.title : task.title, late,
      detail: late && date ? taskDateLabel(date, zone, today) : visible.get(task.id)?.project?.name });
  }
  if (completed.length) await api.pinboard.rememberTasks(panelId, completed);
  return { ok: true, value: rows };
}

function partStyle(part: TaskTypography[keyof TaskTypography]): CSSProperties | undefined {
  if (!part) return;
  return { fontFamily: part.family && noteFontFamily(part.family), fontSize: part.size, lineHeight: part.size && 1.4 };
}

export function WallTodayTasks({ panelId, typography = {}, tools, navigate }: { panelId: number; typography?: TaskTypography; tools: ReactNode; navigate: Navigate }) {
  const todayEnabled = usePageEnabled('today');
  useClock();
  const zone = currentZone(), today = todayIn(zone);
  const { start, clearRows, rowsVersion } = useWallLinks();
  const snap = useLive(() => readRows(panelId, today, zone), [listener => api.schedule.subscribe(listener)], [panelId, today, zone, rowsVersion]);
  const { run, pending } = useAction();
  const [title, setTitle] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  async function add() {
    if (!title.trim()) return;
    const task = await run('create', () => api.tasks.create({ id: newTaskId(), title: title.trim(),
      planned: { kind: 'date', date: todayIn(currentZone()) } }), { onFail: snap.reload });
    if (task) {
      setTitle('');
      input.current?.blur();
    }
  }
  return <Shell icon="listChecks" title={<><span style={partStyle(typography.title)}>今日待办</span> <span className="muted num" style={partStyle(typography.count)}>{snap.data?.filter(row => !row.done).length}</span></>}
    onOpen={todayEnabled ? () => navigate({ page: 'today' }) : undefined} tools={tools} locked={false}>
    <form className="quick-add wall-task-add" style={{ minHeight: typography.input?.size && Math.ceil(typography.input.size * 1.4) + 6 }} onSubmit={event => { event.preventDefault(); void add(); }}>
      <input ref={input} style={{ ...partStyle(typography.input), height: typography.input?.size && '100%' }} aria-label="新增今日待办" placeholder="添加待办，回车保存" value={title} maxLength={500} readOnly={pending.create}
        onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} />
      <button type="submit" className="btn btn-xs btn-icon btn-ghost" aria-label="添加待办" disabled={!title.trim() || pending.create}
        onMouseDown={event => event.preventDefault()}><Icon name="plus" size={14} /></button>
    </form>
    {snap.error && <p className="empty-inline">{errorText(snap.error)}</p>}
    {!snap.error && !snap.data && <Skeleton rows={1} />}
    <ul className="plain-list wall-task-list">{snap.data?.map(row => <li key={row.id} data-row-id={row.id} data-done={row.done || undefined} className="dash-task wall-task-row"
      onContextMenu={event => {
        if (!row.done) return;
        event.preventDefault(); event.stopPropagation(); setMenu({ id: row.id, x: event.clientX, y: event.clientY });
      }}>
      <CheckButton done={row.done} pending={pending[row.taskId] || (row.done && row.occurrence !== -1)}
        label={row.done ? (row.occurrence === -1 ? '取消完成 ' : '本期已完成 ') + row.title : '完成 ' + row.title}
        onClick={() => void run(row.taskId, () => api.tasks.setCompleted({ id: row.taskId, expectedRevision: row.task.revision, completed: !row.done }), { onFail: snap.reload })} />
      <span className="grow ellipsis wall-task-title" style={partStyle(typography.task)} title={row.title}>{row.title}</span>
      {row.detail && <span style={partStyle(typography.detail)} className={'caption ellipsis ' + (row.late ? 'danger-text' : 'muted')}>{row.detail}</span>}
      <button type="button" className="wall-port" data-port={row.id} title="拖动连接到便利贴" aria-label={'从' + row.title + '拉出连线'}
        onPointerDown={event => start(event, row.id, panelId)} />
    </li>)}</ul>
    {menu && <WallPopover {...menu} label="已完成待办" close={() => setMenu(null)}>
      <button type="button" role="menuitem" onClick={() => { void clearRows(panelId, [menu.id]); setMenu(null); }}>从面板移除</button>
    </WallPopover>}
  </Shell>;
}
