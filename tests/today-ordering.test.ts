import assert from 'node:assert/strict';
import test from 'node:test';
import { orderTodayTasks, mergeTodayTaskOrder } from '../src/core/today-ordering';
import { projectToday } from '../src/core/schedule-projection';
import type { ScheduleTask, TodayTaskEntry } from '../src/contracts/schedule';

const id = (n: number) => `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { date: '2026-10-20', timeZone: 'Asia/Taipei' };
const task = (n: number): ScheduleTask => ({ id: id(n), title: `Task ${n}`, projectId: null,
  planned: { kind: 'date', date: context.date }, due: null, status: 'open', completedAt: null,
  revision: 1, recurrence: null, canUndoRecurrence: false, source: null, createdAt: '2026-10-20T00:00:00.000Z',
  updatedAt: '2026-10-20T00:00:00.000Z' });
const entries = [1, 2, 3, 4].map(n => ({ task: task(n), project: null }));
const ids = (items: TodayTaskEntry[]) => items.map(item => item.task.id);

test('recorded visible IDs lead; new members keep default order; inputs stay untouched', () => {
  const saved = [id(3), id(9), id(1)], before = structuredClone(entries);
  assert.deepEqual(ids(orderTodayTasks(entries, saved)), [id(3), id(1), id(2), id(4)]);
  assert.deepEqual(orderTodayTasks(entries, []), entries);
  assert.deepEqual(entries, before);
  assert.deepEqual(saved, [id(3), id(9), id(1)]);
});

test('visible permutations preserve hidden slots and append unrecorded members before merging', () => {
  const saved = [id(1), id(2), id(3)];
  const merged = mergeTodayTaskOrder(saved, [id(3), id(1)]);
  assert.deepEqual(merged, [id(3), id(2), id(1)]);
  assert.deepEqual(ids(orderTodayTasks(entries.slice(0, 3), merged)), [id(3), id(2), id(1)]);
  assert.deepEqual(mergeTodayTaskOrder(saved, [id(4), id(3), id(1)]), [id(4), id(2), id(3), id(1)]);
  assert.deepEqual(mergeTodayTaskOrder(saved, []), saved);
  assert.notEqual(mergeTodayTaskOrder(saved, []), saved);
  assert.deepEqual(saved, [id(1), id(2), id(3)]);
});

test('Today projection provides revision zero and preserves default task grouping', () => {
  const snapshot = projectToday({ tasks: [task(3), task(1)], projects: [], events: [], milestones: [] }, context);
  assert.deepEqual(snapshot.taskOrder, { revision: 0 });
  assert.deepEqual(ids(snapshot.todayTasks), [id(1), id(3)]);
  assert.deepEqual(snapshot.overdueTasks, []);
});
