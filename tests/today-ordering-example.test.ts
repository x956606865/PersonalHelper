import assert from 'node:assert/strict';
import test from 'node:test';
import { createTodayOrderingExample, runTodayOrderingExample } from '../src/examples/today-ordering-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { Result } from '../src/contracts/result';
import type { TodayOrderingResult, ReorderTodayTasksInput } from '../src/contracts/today-ordering';
import type { ScheduleChangedEvent, TodaySnapshot, ScheduleClient } from '../src/contracts/schedule';

const context = { date: '2026-10-20', timeZone: 'UTC' };
const id = (n: number) => `98200000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const ids = (snapshot: TodaySnapshot) => snapshot.todayTasks.map(entry => entry.task.id);
const unavailable = { ok: false as const, error: { code: 'CORE_UNAVAILABLE' as const, writeOutcome: 'not_committed' as const, message: 'offline' } };
const unknown = { ok: false as const, error: { code: 'OUTCOME_UNKNOWN' as const, writeOutcome: 'unknown' as const, message: 'lost' } };
async function setup() {
  const workspace = createMockWorkspaceClient({ now: () => '2026-10-20T00:00:00.000Z' });
  for (let n = 1; n <= 3; n++) take(await workspace.tasks.create({ id: id(n), title: String(n), planned: { kind: 'date', date: context.date } }));
  const calls: ReorderTodayTasksInput[] = [];
  const todayOrdering = { reorder: (input: ReorderTodayTasksInput) => {
    calls.push(structuredClone(input)); return workspace.todayOrdering.reorder(input);
  } };
  return { workspace, calls, todayOrdering };
}

test('example previews locally, cancels or skips unchanged arrays, and coalesces repeated submit', async () => {
  const { workspace, calls, todayOrdering } = await setup();
  const view = createTodayOrderingExample({ ...workspace, todayOrdering }, context); await view.ready;
  try {
    const before = take(await workspace.schedule.today(context)), target = ids(before).reverse();
    assert.equal(view.begin(), true);
    assert.equal(view.preview(target.slice(1)), false);
    assert.equal(view.preview(target), true);
    assert.deepEqual(take(await workspace.schedule.today(context)), before);
    assert.equal(view.cancel(), true); assert.equal(calls.length, 0);
    view.begin(); await view.submit(); assert.equal(calls.length, 0);
    view.begin(); view.preview(target);
    await Promise.all([view.submit(), view.submit()]);
    assert.equal(calls.length, 1); assert.equal(calls[0]!.expectedRevision, 0);
    assert.equal(view.getState().phase, 'saved');
    assert.deepEqual(ids(take(view.getState().snapshot!)), target);
    await view.submit(); assert.equal(calls.length, 1);
  } finally { view.dispose(); }
});

for (const committed of [false, true]) for (const readFails of [false, true])
  test(`unknown save committed=${committed} readFails=${readFails} never replays or claims success`, async () => {
    const { workspace } = await setup(); let calls = 0, failRead = false;
    const view = createTodayOrderingExample({ ...workspace,
      schedule: { ...workspace.schedule, today: input => failRead ? Promise.resolve(unavailable) : workspace.schedule.today(input) },
      todayOrdering: { reorder: async input => {
        calls++; if (committed) take(await workspace.todayOrdering.reorder(input));
        failRead = readFails; return unknown;
      } },
    }, context); await view.ready;
    try {
      view.begin(); const target = ids(take(view.getState().snapshot!)).reverse(); view.preview(target);
      await view.submit(); await view.submit(); await view.refresh();
      assert.equal(calls, 1); assert.equal(view.getState().phase, 'unknown');
      assert.deepEqual(view.getState().write, unknown);
      assert.equal(view.getState().readback?.ok, !readFails);
      assert.equal(take(await workspace.schedule.today(context)).taskOrder.revision, committed ? 1 : 0);
      failRead = false; await view.refresh();
      assert.equal(view.getState().phase, 'unknown');
    } finally { view.dispose(); }
  });

test('saved fact survives failed readback and refresh', async () => {
  const { workspace } = await setup(); let fail = false;
  const view = createTodayOrderingExample({ ...workspace,
    schedule: { ...workspace.schedule, today: input => fail ? Promise.resolve(unavailable) : workspace.schedule.today(input) },
    todayOrdering: { reorder: async input => { const result = await workspace.todayOrdering.reorder(input); fail = true; return result; } },
  }, context); await view.ready;
  try {
    view.begin(); view.preview(ids(take(view.getState().snapshot!)).reverse()); await view.submit();
    assert.equal(view.getState().phase, 'saved'); assert.equal(view.getState().write?.ok, true);
    assert.equal(view.getState().readback?.ok, false); assert.equal(view.getState().snapshot?.ok, false);
  } finally { view.dispose(); }
});

test('a missed ordering event yields a conflict and query-only recovery; read failure never revalidates a draft', async () => {
  const { workspace, calls, todayOrdering } = await setup(); let fail = false;
  const view = createTodayOrderingExample({ ...workspace, todayOrdering, schedule: { ...workspace.schedule,
    subscribe: () => () => {}, today: input => fail ? Promise.resolve(unavailable) : workspace.schedule.today(input),
  } }, context); await view.ready;
  try {
    view.begin(); const captured = view.getState().captured!;
    view.preview(ids(captured).reverse());
    take(await workspace.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds: [id(2), id(1), id(3)] }));
    await view.submit(); await view.submit();
    assert.equal(calls.length, 1); assert.equal(view.getState().phase, 'conflict');
    assert.equal(take(view.getState().readback!).taskOrder.revision, 1);
    view.begin(); await view.setContext({ ...context, date: '2026-10-21' });
    fail = true; await view.refresh();
    assert.equal(view.getState().phase, 'invalidated'); assert.equal(view.begin(), false);
    assert.equal(await view.submit(), undefined);
  } finally { view.dispose(); }
});

test('disposing during a submitted write suppresses rendering without claiming the write was cancelled', async () => {
  const { workspace } = await setup();
  let finish!: () => void; const delayed = new Promise<void>(resolve => { finish = resolve; });
  let writes = 0, renders = 0;
  const view = createTodayOrderingExample({ ...workspace, todayOrdering: { reorder: async input => {
    writes++; await delayed; return workspace.todayOrdering.reorder(input);
  } } }, context, () => { renders++; });
  await view.ready; view.begin(); view.preview(ids(take(view.getState().snapshot!)).reverse());
  const pending = view.submit(); await Promise.resolve(); view.dispose();
  const count = renders; finish(); const result = await pending;
  assert.ok(result?.ok); assert.equal(writes, 1); assert.equal(renders, count);
  assert.equal(take(await workspace.schedule.today(context)).taskOrder.revision, 1);
});

test('only task/project and matching ordering notifications invalidate the captured draft', async () => {
  const { workspace } = await setup(); let listener!: (event: ScheduleChangedEvent) => void;
  const view = createTodayOrderingExample({ ...workspace, schedule: { ...workspace.schedule,
    subscribe: callback => { listener = callback; return () => {}; },
  } }, context); await view.ready;
  try {
    view.begin(); const original = view.getState().captured;
    for (const event of [
      { type: 'holidays.changed', year: 2026, reason: 'updated' },
      { type: 'calendar-event.changed', eventId: id(9), projectId: null, revision: 1, reason: 'created' },
      { type: 'milestone.changed', milestoneId: id(9), projectId: id(8), revision: 1, reason: 'created' },
      { type: 'today-ordering.changed', date: '2026-10-21', timeZone: 'UTC', revision: 1 },
      { type: 'today-ordering.changed', date: context.date, timeZone: 'Etc/UTC', revision: 1 },
    ] as ScheduleChangedEvent[]) {
      listener(event); await view.whenIdle(); assert.equal(view.getState().phase, 'draft');
      assert.deepEqual(view.getState().captured, original);
    }
    for (const event of [
      { type: 'task.changed', taskId: id(99), revision: 1, reason: 'created' },
      { type: 'project.changed', projectId: id(99), revision: 1, reason: 'updated' },
      { type: 'today-ordering.changed', ...context, revision: 1 },
    ] as ScheduleChangedEvent[]) {
      listener(event); await view.whenIdle(); assert.equal(view.getState().phase, 'invalidated');
      assert.equal(view.begin(), true);
    }
  } finally { view.dispose(); }
});

for (const change of ['membership', 'task', 'project', 'order'] as const)
  test(`refresh detects missed ${change} notifications without silently replacing the baseline`, async () => {
    const { workspace } = await setup();
    const project = take(await workspace.projects.create({ id: id(10), name: 'Project' }));
    const task = take(await workspace.tasks.setProject({ id: id(1), expectedRevision: 1, projectId: project.id }));
    const view = createTodayOrderingExample({ ...workspace, schedule: { ...workspace.schedule, subscribe: () => () => {} } }, context);
    await view.ready;
    try {
      view.begin(); const captured = view.getState().captured;
      await view.refresh(); assert.equal(view.getState().phase, 'draft');
      if (change === 'membership') take(await workspace.tasks.create({ id: id(4), title: 'New', due: { kind: 'date', date: context.date } }));
      if (change === 'task') take(await workspace.tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: 'New title' } }));
      if (change === 'project') take(await workspace.projects.update({ id: project.id, expectedRevision: project.revision, changes: { name: 'New name' } }));
      if (change === 'order') take(await workspace.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds: ids(captured!).reverse() }));
      await view.refresh(); assert.equal(view.getState().phase, 'invalidated');
      assert.deepEqual(view.getState().captured, captured);
      assert.equal(await view.submit(), undefined);
    } finally { view.dispose(); }
  });

test('read generations and context switches reject late results and disposal stops publishing', async () => {
  const { workspace } = await setup();
  const snapshot = take(await workspace.schedule.today(context));
  const reads: ((value: Result<TodaySnapshot>) => void)[] = []; let off = 0;
  const order: string[] = [], rendered: unknown[] = [];
  const schedule: ScheduleClient = { ...workspace.schedule,
    subscribe: () => { order.push('subscribe'); return () => { off++; }; },
    today: () => { order.push('read'); return new Promise(resolve => reads.push(resolve)); },
  };
  const view = createTodayOrderingExample({ ...workspace, schedule }, context, state => rendered.push(state));
  assert.equal(order[0], 'subscribe');
  const next = { ...context, date: '2026-10-21' }, change = view.setContext(next);
  reads[1]!({ ok: true, value: { ...snapshot, ...next, todayTasks: [] } }); await change;
  reads[0]!({ ok: true, value: snapshot }); await view.ready;
  assert.equal(take(view.getState().snapshot!).date, next.date);
  const pending = view.refresh(); const count = rendered.length; view.dispose(); view.dispose();
  reads[2]!({ ok: true, value: snapshot }); await pending;
  await view.refresh(); assert.equal(rendered.length, count); assert.equal(off, 1); assert.equal(reads.length, 3);
});

for (const invalidation of ['context', 'source', 'none'] as const) for (const saved of [true, false])
  test(`in-flight ${invalidation} change and saved=${saved} preserves outcome without reviving stale drafts`, async () => {
    const { workspace } = await setup();
    let resolve!: (result: Result<TodayOrderingResult>) => void;
    let submitted!: ReorderTodayTasksInput;
    const view = createTodayOrderingExample({ ...workspace, todayOrdering: {
      reorder: input => { submitted = input; return new Promise(done => { resolve = done; }); },
    } }, context); await view.ready;
    try {
      view.begin(); view.preview(ids(take(view.getState().snapshot!)).reverse());
      const pending = view.submit(); await Promise.resolve();
      assert.equal(view.cancel(), false);
      if (invalidation === 'context') await view.setContext({ ...context, date: '2026-10-21' });
      if (invalidation === 'source') {
        take(await workspace.tasks.update({ id: id(1), expectedRevision: 1, changes: { title: 'Changed' } })); await view.whenIdle();
      }
      resolve(saved ? { ok: true, value: { ...context, revision: 1, taskIds: submitted.taskIds } } : unavailable);
      await pending;
      assert.equal(view.getState().phase, saved ? 'saved' : invalidation === 'none' ? 'rejected' : 'invalidated');
      if (invalidation === 'context') {
        assert.equal(take(view.getState().snapshot!).date, '2026-10-21');
        assert.deepEqual(ids(take(view.getState().snapshot!)), []);
      }
    } finally { view.dispose(); }
  });

test('executable fixture demonstrates save, stale conflict and query-only recovery', async () => {
  const messages: string[] = [];
  await runTodayOrderingExample(undefined, message => messages.push(message));
  assert.ok(messages.includes('排序已保存，任务来源未改变'));
  assert.ok(messages.includes('旧排序被拒绝，重新读取后开始新操作'));
});

test('a rejected save settling with a changed refresh cannot revive the captured draft', async () => {
  const { workspace } = await setup();
  let finishWrite!: (result: Result<TodayOrderingResult>) => void;
  let finishRead!: (result: Result<TodaySnapshot>) => void;
  let deferRead = false, writes = 0;
  const view = createTodayOrderingExample({ ...workspace,
    schedule: { ...workspace.schedule, subscribe: () => () => {},
      today: input => deferRead ? new Promise(resolve => { finishRead = resolve; }) : workspace.schedule.today(input) },
    todayOrdering: { reorder: () => { writes++; return new Promise(resolve => { finishWrite = resolve; }); } },
  }, context);
  await view.ready;
  try {
    view.begin(); const captured = view.getState().captured!;
    view.preview(ids(captured).reverse());
    take(await workspace.tasks.update({ id: id(1), expectedRevision: 1, changes: { title: 'Changed' } }));
    const changed = await workspace.schedule.today(context);
    const save = view.submit(); await Promise.resolve();
    deferRead = true; const refresh = view.refresh();
    finishWrite(unavailable); finishRead(changed);
    await Promise.all([save, refresh]);
    assert.equal(view.getState().phase, 'invalidated');
    assert.deepEqual(view.getState().captured, captured);
    assert.equal(view.preview(ids(captured)), false);
    assert.equal(await view.submit(), undefined);
    assert.equal(writes, 1);
    assert.equal(take(await workspace.schedule.today(context)).taskOrder.revision, 0);
  } finally { view.dispose(); }
});

for (const changed of [false, true])
  test(`submission waits for a pending baseline refresh, changed=${changed}`, async () => {
    const { workspace, calls, todayOrdering } = await setup();
    let finishRead!: (result: Result<TodaySnapshot>) => void;
    let deferRead = false;
    const view = createTodayOrderingExample({ ...workspace, todayOrdering,
      schedule: { ...workspace.schedule, subscribe: () => () => {},
        today: input => deferRead ? new Promise(resolve => { finishRead = resolve; }) : workspace.schedule.today(input) },
    }, context);
    await view.ready;
    try {
      view.begin(); view.preview(ids(view.getState().captured!).reverse());
      if (changed) take(await workspace.tasks.update({ id: id(1), expectedRevision: 1, changes: { title: 'Changed' } }));
      const snapshot = await workspace.schedule.today(context);
      deferRead = true; const refresh = view.refresh();
      const attempt = view.submit(); await Promise.resolve();
      assert.equal(calls.length, 0);
      assert.equal(await attempt, undefined);
      deferRead = false; finishRead(snapshot); await refresh;
      assert.equal(view.getState().phase, changed ? 'invalidated' : 'draft');
      const result = await view.submit();
      if (changed) assert.equal(result, undefined);
      else assert.ok(result?.ok);
      assert.equal(calls.length, changed ? 0 : 1);
      assert.equal(take(await workspace.schedule.today(context)).taskOrder.revision, changed ? 0 : 1);
    } finally { view.dispose(); }
  });
