import assert from 'node:assert/strict';
import test from 'node:test';
import { reorderTodayTasksSchema, todayTaskOrderSchema, todayOrderingChangedEventSchema } from '../src/contracts/today-ordering';
import { parseTodayOrderingReply, validateTodayOrderingInput } from '../src/contracts/today-ordering-wire';
import { scheduleChangedEventSchema } from '../src/contracts/schedule';
import { taskErrorSchema } from '../src/contracts/result';

const id = (n: number) => `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { date: '2026-10-20', timeZone: 'Asia/Taipei' };
const input = { ...context, expectedRevision: 0, taskIds: [id(1), id(2)] };

test('ordering accepts zero revisions and complete empty/singleton permutations with literal zones', () => {
  assert.deepEqual(reorderTodayTasksSchema.parse(input), input);
  assert.deepEqual(reorderTodayTasksSchema.parse({ ...input, timeZone: 'asia/taipei' }).timeZone, 'asia/taipei');
  assert.equal(reorderTodayTasksSchema.safeParse({ ...input, taskIds: [] }).success, true);
  assert.equal(reorderTodayTasksSchema.safeParse({ ...input, taskIds: [id(1)] }).success, true);
  assert.equal(todayTaskOrderSchema.safeParse({ revision: 0 }).success, true);
  for (const extra of [{ date: '2026-02-29' }, { timeZone: '+08:00' }, { taskIds: [id(1), id(1)] },
    { taskIds: ['bad'] }, { expectedRevision: -1 }, { expectedRevision: 0.5 },
    { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { filter: 'project' }])
    assert.equal(validateTodayOrderingInput('todayOrdering.reorder', { ...input, ...extra }).ok, false);
});

test('write replies retain context, order and revision, and malformed replies cannot parse', () => {
  const reply = { ok: true, value: { ...context, revision: 1, taskIds: input.taskIds } };
  assert.deepEqual(parseTodayOrderingReply('todayOrdering.reorder', reply), reply);
  for (const extra of [{ revision: -1 }, { taskIds: [id(1), id(1)] }, { date: 'bad' }, { timeZone: 'bad-zone' }, { other: true }])
    assert.equal(parseTodayOrderingReply('todayOrdering.reorder', { ...reply, value: { ...reply.value, ...extra } }), undefined);
  assert.equal(parseTodayOrderingReply('todayOrdering.reorder', { ok: true, value: { ...context, revision: 0, taskIds: [] } })?.ok, true);
});

test('ordering conflicts are independent of task conflicts and events require a persisted revision', () => {
  const conflict = { code: 'TODAY_ORDERING_CONFLICT', writeOutcome: 'not_committed', message: 'refresh',
    ...context, expectedRevision: 0, currentRevision: 0, reason: 'membership' };
  assert.equal(taskErrorSchema.safeParse(conflict).success, true);
  assert.equal(taskErrorSchema.safeParse({ ...conflict, reason: 'task' }).success, false);
  assert.equal(taskErrorSchema.safeParse({ code: 'CONFLICT', taskId: id(1), expectedRevision: 0,
    currentRevision: 1, message: 'refresh', writeOutcome: 'not_committed' }).success, false);
  const event = { type: 'today-ordering.changed', ...context, revision: 1 };
  assert.equal(todayOrderingChangedEventSchema.safeParse(event).success, true);
  assert.equal(scheduleChangedEventSchema.safeParse(event).success, true);
  assert.equal(todayOrderingChangedEventSchema.safeParse({ ...event, revision: 0 }).success, false);
});
