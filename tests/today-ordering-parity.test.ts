import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { TaskCore } from '../src/main/task-core';
import { createTasksClient } from '../src/client/tasks-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { createScheduleClient } from '../src/client/schedule-client';
import { createTodayOrderingClient } from '../src/client/today-ordering-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { TasksClient } from '../src/contracts/tasks';
import type { ProjectsClient } from '../src/contracts/organization';
import type { ScheduleClient } from '../src/contracts/schedule';
import type { TodayOrderingClient } from '../src/contracts/today-ordering';
import type { Result } from '../src/contracts/result';

const now = '2026-10-19T12:00:00.000Z', context = { date: '2026-10-20', timeZone: 'UTC' };
const day = { kind: 'date' as const, date: context.date };
const id = (n: number) => `98400000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
type Clients = { tasks: Pick<TasksClient, 'create' | 'get' | 'update' | 'setCompleted' | 'setRecurrence' | 'undoRecurrenceCompletion'>;
  projects: Pick<ProjectsClient, 'create' | 'get' | 'setArchived'>;
  schedule: Pick<ScheduleClient, 'today' | 'calendar'>; todayOrdering: TodayOrderingClient; reopen(): Promise<void> };
async function make(t: TestContext, backend: 'Mock' | 'SQLite' | 'Worker'): Promise<Clients> {
  if (backend === 'Mock') {
    const client = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC',
      holidays: { loadYear: () => ({ ok: false, error: 'network' }) } });
    take(await client.holidays.refresh({ years: [2026] }));
    return { ...client, reopen: async () => {} };
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), 'reipanel-ordering-parity-')), databasePath = path.join(directory, 'data.sqlite');
  if (backend === 'SQLite') {
    const open = () => new TaskStore({ databasePath, now: () => now, timeZone: () => 'UTC' }); let store = open();
    take(store.holidays.recordFailure(2026, 'network', now));
    t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
    return {
      tasks: { create: async input => store.create(input), get: async input => store.get(input), update: async input => store.update(input),
        setCompleted: async input => store.setCompleted(input), setRecurrence: async input => store.setRecurrence(input),
        undoRecurrenceCompletion: async input => store.undoRecurrenceCompletion(input) },
      projects: { create: async input => store.createProject(input), get: async input => store.getProject(input),
        setArchived: async input => store.setProjectArchived(input) },
      schedule: { today: async input => store.schedule.today(input), calendar: async input => store.schedule.calendar(input) },
      todayOrdering: { reorder: async input => store.todayOrdering.reorder(input) },
      reopen: async () => { store.close(); store = open(); },
    };
  }
  const open = () => new TaskCore({ workerPath: path.join(__dirname, 'schedule-parity-worker.cjs'), databasePath, onChanged: () => {} });
  let core = open(); take(await core.info());
  take(await core.request('holidays.refresh', { years: [2026] }));
  t.after(async () => { await core.close(); await rm(directory, { recursive: true, force: true }); });
  const onChanged = () => () => {};
  return {
    tasks: createTasksClient({ onChanged, invoke: (operation, input) => core.request(operation, input) }),
    projects: createOrganizationClients({ onChanged, invoke: (operation, input) => core.request(operation, input) }).projects,
    schedule: createScheduleClient({ onChanged, invoke: (operation, input) => core.request(`schedule.${operation}`, input) }),
    todayOrdering: createTodayOrderingClient({ invoke: (operation, input) => core.request(operation, input) }),
    reopen: async () => { assert.equal(await core.close(), true); core = open(); take(await core.info()); },
  };
}
async function scenario(c: Clients) {
  let project = take(await c.projects.create({ id: id(1000), name: 'Ordering' }));
  for (let n = 1; n <= 250; n++) take(await c.tasks.create({ id: id(n), title: String(n), planned: day, projectId: project.id }));
  const read = async () => take(await c.schedule.today(context));
  const before = await read(), original = before.todayTasks.map(entry => entry.task.id), target = [...original].reverse();
  assert.equal(original.length, 250);
  const calendar = take(await c.schedule.calendar({ startDate: context.date, endDate: context.date, timeZone: context.timeZone }));
  take(await c.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds: target }));
  assert.deepEqual((await read()).todayTasks.map(entry => entry.task.id), target);
  assert.deepEqual(take(await c.schedule.calendar({ startDate: context.date, endDate: context.date, timeZone: context.timeZone })), calendar);
  assert.ok((await read()).todayTasks.every(entry => entry.task.revision === 1));
  const stale = await c.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds: target });
  assert.ok(!stale.ok && stale.error.code === 'TODAY_ORDERING_CONFLICT' && stale.error.reason === 'revision');
  const hiddenId = target[1]!;
  let hidden = take(await c.tasks.setCompleted({ id: hiddenId, expectedRevision: 1, completed: true }));
  const visible = (await read()).todayTasks.map(entry => entry.task.id);
  [visible[0], visible[1]] = [visible[1]!, visible[0]!];
  take(await c.todayOrdering.reorder({ ...context, expectedRevision: 1, taskIds: visible }));
  hidden = take(await c.tasks.setCompleted({ id: hidden.id, expectedRevision: hidden.revision, completed: false }));
  const restored = [visible[0]!, hiddenId, ...visible.slice(1)];
  assert.deepEqual((await read()).todayTasks.map(entry => entry.task.id), restored);
  take(await c.tasks.create({ id: id(251), title: 'New', due: day, projectId: project.id }));
  const memberConflict = await c.todayOrdering.reorder({ ...context, expectedRevision: 2, taskIds: restored });
  assert.ok(!memberConflict.ok && memberConflict.error.code === 'TODAY_ORDERING_CONFLICT' && memberConflict.error.reason === 'membership');
  assert.deepEqual((await read()).todayTasks.map(entry => entry.task.id), [...restored, id(251)]);
  project = take(await c.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
  const archivedConflict = await c.todayOrdering.reorder({ ...context, expectedRevision: 2, taskIds: [...restored, id(251)] });
  assert.ok(!archivedConflict.ok && archivedConflict.error.code === 'TODAY_ORDERING_CONFLICT');
  assert.deepEqual((await read()).todayTasks, []); assert.equal((await read()).taskOrder.revision, 2);
  project = take(await c.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: false }));
  let repeat = take(await c.tasks.setRecurrence({ id: id(1), expectedRevision: 1,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } } }));
  repeat = take(await c.tasks.setCompleted({ id: repeat.id, expectedRevision: repeat.revision, completed: true }));
  const withoutRepeat = (await read()).todayTasks.map(entry => entry.task.id).reverse();
  take(await c.todayOrdering.reorder({ ...context, expectedRevision: 2, taskIds: withoutRepeat }));
  assert.deepEqual(take(await c.tasks.get({ id: repeat.id })), repeat);
  take(await c.tasks.undoRecurrenceCompletion({ id: repeat.id, expectedRevision: repeat.revision }));
  const final = await read();
  assert.equal(final.todayTasks.length, 251); assert.equal(final.taskOrder.revision, 3);
  assert.equal(take(await c.schedule.today({ ...context, timeZone: 'Etc/UTC' })).taskOrder.revision, 0);
  assert.equal(take(await c.schedule.today({ ...context, date: '2026-10-21' })).taskOrder.revision, 0);
  await c.reopen(); assert.deepEqual(await read(), final);
  return { final, project, hidden, stale, memberConflict, repeat };
}
test('251 complete members, hidden slots, source preservation and conflicts agree across Mock, SQLite and Worker', async t => {
  const reference = await scenario(await make(t, 'Mock'));
  for (const backend of ['SQLite', 'Worker'] as const) assert.deepEqual(await scenario(await make(t, backend)), reference, backend);
});
