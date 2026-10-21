import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { ScheduleStore } from '../src/core/schedule-store';
import { HolidayStore } from '../src/core/holiday-store';
import { holidayYearsForRange } from '../src/core/holiday-projection';
import type { ResourcePorts } from '../src/core/project-resource-ports';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';
import type { TaskDate } from '../src/contracts/task-dates';
import { calendarQuerySchema, calendarSnapshotSchema, todayQuerySchema, todaySnapshotSchema } from '../src/contracts/schedule';
import { projectCalendar, projectToday, toScheduleTask, toScheduleMilestone } from '../src/core/schedule-projection';

const id = (n: number) => `94000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', now = `${date}T09:00:00.000Z`, timeZone = 'Asia/Shanghai';
const day = (value: string): TaskDate => ({ kind: 'date', date: value });
const timed = (instant: string): TaskDate => ({ kind: 'datetime', instant, timeZone: 'UTC' });
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };
const calendarQuery = { startDate: date, endDate: date, timeZone };
const todayQuery = { date, timeZone };
function setup(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'reipanel-schedule-store-'));
  const filename = path.join(directory, 'tasks.sqlite');
  const events: CoreChangeEvent[] = []; let timestamp = now;
  const store = new TaskStore({ databasePath: filename, now: () => timestamp, timeZone: () => 'UTC',
    onChanged: (event) => events.push(event), onOrganizationChanged: (event) => events.push(event),
    onResourceChanged: (event) => events.push(event) });
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  take(store.createProject({ id: id(1), name: '项目' }));
  return { store, events, filename, clock: (value: string) => { timestamp = value; } };
}

test('persisted sources satisfy AE1–AE6 through source edits, completion, achievement and archive transitions', (t) => {
  const { store, clock } = setup(t);
  const create = (n: number, planned: TaskDate | null, due: TaskDate | null) =>
    take(store.create({ id: id(n), projectId: id(1), title: `任务 ${n}`, planned, due }));
  let merged = create(10, timed('2026-10-19T01:00:00.000Z'), day(date));
  create(11, day('2026-10-18'), day(date)); create(12, null, day('2026-10-17'));
  let undated = create(13, null, null);
  take(store.calendarEvents.create({ id: id(20), projectId: id(1), title: '跨午夜',
    time: { kind: 'timed', startInstant: '2026-10-19T15:00:00.000Z', endInstant: '2026-10-19T16:00:00.000Z', timeZone } }));
  take(store.calendarEvents.create({ id: id(21), projectId: id(1), title: '全天',
    time: { kind: 'all-day', startDate: date, endDate: '2026-10-20' } }));
  clock('2026-10-18T09:00:00.000Z');
  let milestone = take(store.milestones.create({ id: id(30), projectId: id(1), title: '提前达成', targetDate: date }));
  take(store.milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: true }));
  milestone = take(store.milestones.create({ id: id(31), projectId: id(1), title: '旧目标', targetDate: '2026-10-18' }));
  clock(now); take(store.milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: true }));
  undated = take(store.setCompleted({ id: undated.id, expectedRevision: undated.revision, completed: true }));
  let snapshot = take(store.schedule.calendar({ ...calendarQuery, endDate: '2026-10-20' }));
  assert.equal(calendarSnapshotSchema.safeParse(snapshot).success, true);
  assert.deepEqual(snapshot.entries.filter((entry) => entry.kind === 'task' && entry.task.id === merged.id)
    .map((entry) => entry.kind === 'task' && [entry.roles, entry.task.planned, entry.task.due]),
  [[['planned', 'due'], merged.planned, merged.due]]);
  assert.deepEqual(snapshot.entries.filter((entry) => entry.kind === 'event').map((entry) => [entry.event.id, entry.date]),
    [[id(21), date], [id(20), date], [id(21), '2026-10-20']]);
  let today = take(store.schedule.today(todayQuery));
  assert.equal(todaySnapshotSchema.safeParse(today).success, true);
  assert.deepEqual(today.todayTasks.map((entry) => entry.task.id), [id(10), id(11)]);
  assert.deepEqual(today.overdueTasks.map((entry) => entry.task.id), [id(12)]);
  assert.deepEqual(today.completedTasks.map((entry) => entry.task.id), [id(13)]);
  assert.deepEqual(today.milestones.map((entry) => entry.milestone.id), [id(31), id(30)]);
  assert.deepEqual(take(store.schedule.today({ ...todayQuery, date: '2026-10-20' })).completedTasks, []);
  assert.deepEqual(take(store.schedule.today({ ...todayQuery, date: '2026-10-20' })).milestones, []);
  take(store.setCompleted({ id: undated.id, expectedRevision: undated.revision, completed: false }));
  merged = take(store.update({ id: merged.id, expectedRevision: merged.revision, changes: { planned: null, due: day('2026-10-21') } }));
  assert.deepEqual(take(store.schedule.today(todayQuery)).todayTasks.map((entry) => entry.task.id), [id(11)]);
  take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  today = take(store.schedule.today(todayQuery));
  assert.deepEqual([today.events, today.todayTasks, today.overdueTasks, today.completedTasks, today.milestones], [[], [], [], [], []]);
  assert.deepEqual(take(store.schedule.calendar(calendarQuery)).entries, []);
  snapshot = take(store.schedule.calendar({ ...calendarQuery, includeArchived: true }));
  assert.equal(snapshot.entries.length, 4);
  take(store.setProjectArchived({ id: id(1), expectedRevision: 2, archived: false }));
  assert.equal(take(store.schedule.today(todayQuery)).todayTasks.length, 1);
});

test('calendar checks requested project existence before type filtering and distinguishes archived and unassigned sources', (t) => {
  const { store } = setup(t);
  take(store.create({ id: id(10), title: '无项目', due: day(date) }));
  take(store.milestones.create({ id: id(30), projectId: id(1), title: '目标', targetDate: date }));
  assert.equal(error(store.schedule.calendar({ ...calendarQuery, types: [], project: { kind: 'project', projectId: id(99) } })).code,
    'PROJECT_NOT_FOUND');
  const unassigned = take(store.schedule.calendar({ ...calendarQuery, project: { kind: 'unassigned' } }));
  assert.deepEqual(unassigned.entries.map((entry) => entry.kind), ['task']);
  assert.deepEqual(take(store.schedule.calendar({ ...calendarQuery, types: ['event'] })).entries, []);
  take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  const input = { ...calendarQuery, project: { kind: 'project', projectId: id(1) } };
  assert.deepEqual(take(store.schedule.calendar(input)).entries, []);
  assert.equal(take(store.schedule.calendar({ ...input, includeArchived: true })).entries.length, 1);
});

test('more than 200 matching sources are complete, summaries exclude details, reads preserve revisions/events and survive restart', (t) => {
  const { store, events, filename } = setup(t);
  const db = new Database(filename); t.after(() => db.close());
  db.pragma('foreign_keys = ON');
  db.transaction(() => {
    const task = db.prepare(`INSERT INTO tasks(id,title,project_id,due_kind,due_date,created_at,updated_at)
      VALUES(?,'任务',?,'date',?,?,?)`);
    const event = db.prepare(`INSERT INTO calendar_events(id,title,markdown,time_kind,start_date,end_date,created_at,updated_at)
      VALUES(?,'日程',?,'all-day',?,?,?,?)`);
    const milestone = db.prepare(`INSERT INTO milestones(id,project_id,title,target_date,created_at,updated_at)
      VALUES(?,?,'目标',?,?,?)`);
    for (let n = 0; n < 205; n++) {
      task.run(id(1000 + n), id(1), date, now, now); event.run(id(2000 + n), n === 0 ? '长'.repeat(900000) : '', date, date, now, now);
      milestone.run(id(3000 + n), id(1), date, now, now);
      db.prepare('INSERT INTO milestone_tasks(milestone_id,task_id) VALUES(?,?)').run(id(3000), id(1000 + n));
    }
    const child = db.prepare('INSERT INTO subtasks(id,task_id,title,position,created_at,updated_at) VALUES(?,?,?, ?,?,?)');
    for (let n = 0; n < 100; n++) child.run(id(4000 + n), id(1000), `子任务 ${n}`, n, now, now);
    db.prepare('INSERT INTO task_notes(task_id,markdown) VALUES(?,?)').run(id(1000), '备注'.repeat(400000));
  })();
  events.length = 0;
  const before = db.pragma('data_version', { simple: true });
  const calendar = take(store.schedule.calendar(calendarQuery)), today = take(store.schedule.today(todayQuery));
  assert.equal(calendar.entries.length, 615);
  assert.deepEqual([today.events.length, today.todayTasks.length, today.milestones.length], [205, 205, 205]);
  assert.equal(JSON.stringify(calendar).includes('长'), false);
  for (const entry of calendar.entries) {
    const source = entry.kind === 'event' ? entry.event : entry.kind === 'task' ? entry.task : entry.kind === 'release' ? entry.release : entry.milestone;
    for (const field of ['subtasks', 'listIds', 'taskIds', 'markdown', 'images']) assert.equal(field in source, false);
    assert.equal(source.revision, 1);
  }
  assert.deepEqual(events, []); assert.equal(db.pragma('data_version', { simple: true }), before);
  store.close();
  const reopened = new TaskStore({ databasePath: filename }); t.after(() => reopened.close());
  assert.deepEqual(take(reopened.schedule.calendar(calendarQuery)), calendar);
  assert.deepEqual(take(reopened.schedule.today(todayQuery)), today);
  assert.deepEqual(error(store.schedule.today(todayQuery)), { code: 'STORAGE_UNAVAILABLE', writeOutcome: 'not_committed',
    message: '任务存储暂不可用，原数据已保留。' });
});

test('all source and project reads retain one SQLite snapshot while another connection commits changes', (t) => {
  const { store, filename } = setup(t);
  take(store.create({ id: id(10), projectId: id(1), title: '旧任务', due: day(date) }));
  take(store.calendarEvents.create({ id: id(20), projectId: id(1), title: '旧日程',
    time: { kind: 'all-day', startDate: date, endDate: date } }));
  take(store.milestones.create({ id: id(30), projectId: id(1), title: '旧目标', targetDate: date }));
  let changed = false; const reads: string[] = [];
  const db = new Database(filename, { verbose(sql) {
    if (typeof sql !== 'string' || !sql.startsWith('SELECT')) return;
    assert.equal(db.inTransaction, true); reads.push(sql);
    if (!changed && sql.includes('FROM calendar_events s')) {
      changed = true;
      take(store.update({ id: id(10), expectedRevision: 1, changes: { title: '新任务', due: day('2026-10-20') } }));
      take(store.calendarEvents.update({ id: id(20), expectedRevision: 1,
        changes: { title: '新日程', time: { kind: 'all-day', startDate: '2026-10-20', endDate: '2026-10-20' } } }));
      take(store.milestones.update({ id: id(30), expectedRevision: 1, changes: { title: '新目标', targetDate: '2026-10-20' } }));
      take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
    }
  } });
  t.after(() => db.close());
  const ports: ResourcePorts = { db, now: () => now,
    findProject: () => { throw new Error('No explicit project'); }, findTask: () => { throw new Error('No detail loading'); },
    read: (work) => db.transaction(work)(), transaction: () => { throw new Error('No writes'); } };
  const schedule = new ScheduleStore(ports, new HolidayStore(ports));
  const calendar = take(schedule.calendar(calendarQuery));
  // Tasks, events, milestones, release volumes and holidays, all in one snapshot.
  assert.equal(changed, true); assert.equal(reads.length, 5);
  assert.deepEqual(calendar.entries.map((entry) => entry.kind === 'task' ? entry.task.title
    : entry.kind === 'event' ? entry.event.title : entry.kind === 'release' ? entry.release.title : entry.milestone.title), ['旧日程', '旧任务', '旧目标']);
  assert.ok(calendar.entries.every((entry) => entry.project?.status === 'active' && entry.project.revision === 1));
  assert.equal(reads.some((sql) => /\b(markdown|subtasks|task_list_items|milestone_tasks|calendar_event_images)\b/.test(sql)), false);
  assert.deepEqual(take(schedule.calendar(calendarQuery)).entries, []);
});

test('current recurrence metadata and undo capability remain visible without adding future occurrences or completed copies', (t) => {
  const { store } = setup(t);
  let task = take(store.create({ id: id(10), title: '重复', planned: day(date) }));
  task = take(store.setRecurrence({ id: task.id, expectedRevision: task.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 1 } } }));
  task = take(store.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  const entries = take(store.schedule.calendar({ ...calendarQuery, endDate: '2026-10-25' })).entries;
  assert.equal(entries.length, 1); assert.equal(entries[0]!.kind, 'task');
  if (entries[0]!.kind === 'task') assert.deepEqual(entries[0]!.task, toScheduleTask(task));
  assert.equal(task.canUndoRecurrence, true); assert.equal(task.recurrence?.ended, true);
  assert.deepEqual(take(store.schedule.today(todayQuery)).completedTasks, []);
});

for (const [startDate, endDate, zone, instants] of [
  ['2026-03-08', '2026-03-09', 'America/New_York', ['2026-03-08T04:59:59.999Z', '2026-03-08T05:00:00.000Z', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00.000Z']],
  ['2026-11-01', '2026-11-01', 'America/New_York', ['2026-11-01T04:00:00.000Z', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z']],
  ['2011-12-30', '2011-12-30', 'Pacific/Apia', ['2011-12-30T09:00:00.000Z', '2011-12-30T10:00:00.000Z']],
  ['0001-01-01', '0001-01-01', 'Asia/Tokyo', ['0001-01-01T00:00:00.000Z', '0001-01-01T20:00:00.000Z']],
  ['0001-01-01', '0001-01-01', 'America/New_York', ['0001-01-01T00:00:00.000Z', '0001-01-01T20:00:00.000Z']],
  ['9999-12-31', '9999-12-31', 'America/Los_Angeles', ['9999-12-31T00:00:00.000Z', '9999-12-31T23:59:59.999Z']],
  ['9999-12-31', '9999-12-31', 'Asia/Tokyo', ['9999-12-31T00:00:00.000Z', '9999-12-31T23:59:59.999Z']],
] as const) test(`SQL candidates match full projection at ${startDate} in ${zone}`, (t) => {
  const { store, clock } = setup(t);
  const tasks = instants.flatMap((instant, n) => {
    const input = { title: '边界', due: timed(instant) };
    const open = take(store.create({ ...input, id: id(100 + n) }));
    let completed = take(store.create({ id: id(200 + n), title: '完成边界' })); clock(instant);
    completed = take(store.setCompleted({ id: completed.id, expectedRevision: completed.revision, completed: true }));
    return [open, completed].map(toScheduleTask);
  });
  tasks.push(toScheduleTask(take(store.create({ id: id(300), title: '仅日期', planned: day(startDate) }))));
  const event = take(store.calendarEvents.create({ id: id(400), title: '横跨边界',
    time: { kind: 'timed', startInstant: instants[0], endInstant: instants.at(-1)!, timeZone: 'UTC' } }));
  const { markdown: _markdown, images: _images, ...summary } = event;
  const milestones = [toScheduleMilestone(take(store.milestones.create({ id: id(500), projectId: id(1), title: '目标', targetDate: startDate })))];
  const sources = { tasks, events: [summary], milestones, holidays: take(store.holidays.readYears(holidayYearsForRange({ startDate, endDate }))), projects: [take(store.getProject({ id: id(1) }))] };
  const calendar = calendarQuerySchema.parse({ startDate, endDate, timeZone: zone });
  const today = todayQuerySchema.parse({ date: startDate, timeZone: zone });
  assert.deepEqual(take(store.schedule.calendar(calendar)), projectCalendar(sources, calendar));
  assert.deepEqual(take(store.schedule.today(today)), projectToday(sources, today));
});

test('schedule validates strict inputs before opening a read transaction', (t) => {
  const { store } = setup(t); store.close();
  assert.equal(error(store.schedule.calendar({ ...calendarQuery, endDate: '2027-01-01' })).code, 'VALIDATION_ERROR');
  assert.equal(error(store.schedule.today({ ...todayQuery, extra: true })).code, 'VALIDATION_ERROR');
});

test('SQLite and Mock retain rollback tasks, completions and achievements only on their actual local date', async (t) => {
  const { store, clock } = setup(t);
  const timeZone = 'America/Goose_Bay', date = '1987-10-24', next = '1987-10-25';
  const instant = '1987-10-25T03:30:00.000Z'; clock(instant);
  const open = take(store.create({ id: id(10), title: '回拨后的截止', due: timed(instant) }));
  let completed = take(store.create({ id: id(11), title: '回拨后的完成' }));
  completed = take(store.setCompleted({ id: completed.id, expectedRevision: completed.revision, completed: true }));
  let goal = take(store.milestones.create({ id: id(30), title: '旧目标', projectId: id(1), targetDate: '1987-10-23' }));
  goal = take(store.milestones.setAchieved({ id: goal.id, expectedRevision: goal.revision, achieved: true }));
  const rollback = take(store.calendarEvents.create({ id: id(20), title: '回拨后', time: { kind: 'timed',
    startInstant: instant, endInstant: '1987-10-25T03:40:00.000Z', timeZone: 'UTC' } }));
  const firstMidnight = take(store.calendarEvents.create({ id: id(21), title: '第一次午夜', time: { kind: 'timed',
    startInstant: '1987-10-25T03:00:00.000Z', endInstant: '1987-10-25T03:01:00.000Z', timeZone: 'UTC' } }));
  const mock = createMockWorkspaceClient({ initialTasks: [open, completed], initialMilestones: [goal],
    initialProjects: [take(store.getProject({ id: id(1) }))], initialCalendarEvents: [rollback, firstMidnight] });
  for (const [queryDate, expectedEvents, expectedTasks, expectedCompleted, expectedGoals] of [
    [date, [id(20)], [id(10)], [id(11)], [id(30)]], [next, [id(21)], [], [], []],
  ] as const) {
    const query = { date: queryDate, timeZone };
    const today = take(store.schedule.today(query));
    assert.deepEqual(today.events.map((entry) => entry.event.id), expectedEvents);
    assert.deepEqual(today.todayTasks.map((entry) => entry.task.id), expectedTasks);
    assert.deepEqual(today.completedTasks.map((entry) => entry.task.id), expectedCompleted);
    assert.deepEqual(today.milestones.map((entry) => entry.milestone.id), expectedGoals);
    assert.deepEqual(await mock.schedule.today(query), { ok: true, value: today });
    const calendarQuery = { startDate: queryDate, endDate: queryDate, timeZone };
    const entries = take(store.schedule.calendar(calendarQuery));
    assert.deepEqual(entries.entries.filter((entry) => entry.kind === 'task').map((entry) => entry.task.id), expectedTasks);
    assert.deepEqual(await mock.schedule.calendar(calendarQuery), { ok: true, value: entries });
  }
});
