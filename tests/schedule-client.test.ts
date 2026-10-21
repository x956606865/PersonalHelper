import assert from 'node:assert/strict';
import test from 'node:test';
import { createScheduleClient } from '../src/client/schedule-client';
import type { TodayQuery, ScheduleChangedEvent } from '../src/contracts/schedule';
import { projectHolidays } from '../src/core/holiday-projection';

const date = '2026-10-19', timeZone = 'Asia/Taipei';
const query = { date, timeZone };
const holidays = projectHolidays({ startDate: date, endDate: date }, []);
const recurrenceCoverage = { missingYears: [], dateRangeExceeded: false };
const today = { ...query, taskOrder: { revision: 0 }, recurrenceCoverage, events: [], todayTasks: [], overdueTasks: [], completedTasks: [], milestones: [], holidays, releases: [] };
const calendar = { recurrenceCoverage, startDate: date, endDate: date, timeZone, types: ['event', 'task', 'milestone', 'holiday', 'release'],
  project: { kind: 'all' }, includeArchived: false, entries: [], holidays };
const id = '93000000-0000-4000-8000-000000000001';

test('schedule client validates before transport and returns normalized full snapshots', async () => {
  const calls: { operation: string; input: unknown }[] = [];
  const client = createScheduleClient({ invoke: async (operation, input) => {
    calls.push({ operation, input }); return { ok: true, value: operation === 'today' ? today : calendar };
  }, onChanged: () => () => {} });
  const invalid = await client.today({ ...query, includeArchived: true } as TodayQuery);
  assert.ok(!invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
  assert.equal(calls.length, 0);
  assert.deepEqual(await client.today(query), { ok: true, value: today });
  assert.deepEqual(await client.calendar({ startDate: date, endDate: date, timeZone }), { ok: true, value: calendar });
  assert.deepEqual(calls, [{ operation: 'today', input: query }, { operation: 'calendar', input: {
    startDate: date, endDate: date, timeZone, types: ['event', 'task', 'milestone', 'holiday', 'release'],
    project: { kind: 'all' }, includeArchived: false,
  } }]);
});

test('schedule client classifies rejected transports and malformed replies as retryable read failures', async () => {
  for (const reply of [undefined, { ok: true, value: {} }, { ok: true, value: { ...today, extra: true } }]) {
    const client = createScheduleClient({ invoke: async () => reply, onChanged: () => () => {} });
    const result = await client.today(query);
    assert.ok(!result.ok && result.error.code === 'CORE_UNAVAILABLE' && result.error.writeOutcome === 'not_committed');
  }
  const client = createScheduleClient({ invoke: async () => { throw new Error('lost connection'); }, onChanged: () => () => {} });
  for (const result of [await client.today(query), await client.calendar({ startDate: date, endDate: date, timeZone })])
    assert.ok(!result.ok && result.error.code === 'CORE_UNAVAILABLE' && result.error.writeOutcome === 'not_committed');
  const missing = { ok: false as const, error: { code: 'PROJECT_NOT_FOUND' as const, writeOutcome: 'not_committed' as const,
    message: '项目不存在。', projectId: id } };
  const rejected = createScheduleClient({ invoke: async () => missing, onChanged: () => () => {} });
  assert.deepEqual(await rejected.calendar({ startDate: date, endDate: date, timeZone, project: { kind: 'project', projectId: id } }), missing);
});

test('schedule subscription accepts source and ordering invalidations and contains listener failures', () => {
  const handlers = new Set<(event: unknown) => void>();
  const client = createScheduleClient({ invoke: async () => undefined, onChanged: (listener) => {
    handlers.add(listener); return () => { handlers.delete(listener); };
  } });
  const seen: ScheduleChangedEvent[] = [];
  const originalError = console.error;
  let failures = 0;
  console.error = () => { failures++; };
  const offThrowing = client.subscribe(() => { throw new Error('UI listener failed'); });
  const off = client.subscribe((event) => seen.push(event));
  const emit = (event: unknown) => { for (const handler of handlers) handler(event); };
  const events: ScheduleChangedEvent[] = [
    { type: 'task.changed', taskId: id, revision: 1, reason: 'created' },
    { type: 'project.changed', projectId: id, revision: 1, reason: 'created' },
    { type: 'calendar-event.changed', eventId: id, projectId: null, revision: 1, reason: 'created' },
    { type: 'milestone.changed', milestoneId: id, projectId: id, revision: 1, reason: 'created' },
    { type: 'holidays.changed', year: 2026, reason: 'checked' },
    { type: 'today-ordering.changed', ...query, revision: 1 },
  ];
  try {
    emit({ type: 'task-list.changed', listId: id, revision: 1, reason: 'created' });
    emit({ ...events[0], revision: 0 });
    for (const event of events) emit(event);
    assert.deepEqual(seen, events);
    assert.equal(failures, 6);
    off(); offThrowing();
    assert.equal(handlers.size, 0);
    emit(events[0]);
    assert.equal(seen.length, 6);
  } finally { off(); offThrowing(); console.error = originalError; }
});
