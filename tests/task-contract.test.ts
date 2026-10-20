import { sampleRecurrenceWorkspace } from '../src/mocks/recurrence-fixtures';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Result } from '../src/contracts/result';
import { createMockTasksClient } from '../src/mocks/tasks';
import { sampleTasks } from '../src/mocks/task-fixtures';
import { resolveLocalTaskTime, resolvePreciseLocalTaskTime, taskDateForDisplay } from '../src/contracts/task-dates';
import { createTaskSchema } from '../src/contracts/tasks';
import type { TaskChangedEvent } from '../src/contracts/tasks';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T01:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = <T>(result: Result<T>): string => { assert.equal(result.ok, false); if (result.ok) throw new Error('Expected error'); return result.error.code; };

test('creation normalizes title, keeps absent dates null and prevents duplicate task IDs', async () => {
  const client = createMockTasksClient({ now: () => now });
  assert.deepEqual(take(await client.list()).items, []);
  const task = take(await client.create({ id: id(1), title: '  第一个任务  ' }));
  assert.equal(task.title, '第一个任务'); assert.equal(task.planned, null); assert.equal(task.due, null);
  assert.equal(task.status, 'open'); assert.equal(task.revision, 1);
  assert.equal(code(await client.create({ id: id(1), title: '不应覆盖' })), 'ALREADY_EXISTS');
  assert.equal(take(await client.get({ id: id(1) })).title, '第一个任务');
});

test('runtime schemas reject unknown fields, malformed dates and empty patches', async () => {
  const client = createMockTasksClient();
  for (const input of [
    { id: id(1), title: ' ' }, { id: 'invalid', title: '任务' },
    { id: id(1), title: '任务', priority: 'high' },
    { id: id(1), title: '任务', planned: { kind: 'date', date: '2026-02-29' } },
    { id: id(1), title: '任务', planned: { kind: 'date', date: '2026-10-19', timeZone: 'UTC' } },
    { id: id(1), title: '任务', due: { kind: 'datetime', instant: '2026-10-19T00:00:00Z', timeZone: 'UTC' } },
    { id: id(1), title: '任务', due: { kind: 'datetime', instant: now, timeZone: '+08:00' } },
  ]) assert.equal(createTaskSchema.safeParse(input).success, false);
  take(await client.create({ id: id(1), title: '🙂'.repeat(500) }));
  assert.equal(code(await client.create({ id: id(2), title: '🙂'.repeat(501) })), 'VALIDATION_ERROR');
  assert.equal(code(await client.update({ id: id(1), expectedRevision: 1, changes: {} })), 'VALIDATION_ERROR');
});

test('omitted update fields are retained, explicit null clears, and planned after due remains valid', async () => {
  const client = createMockTasksClient({ now: () => now });
  const initial = take(await client.create({ id: id(1), title: '补做任务',
    planned: { kind: 'date', date: '2026-10-21' }, due: { kind: 'date', date: '2026-10-19' } }));
  const updated = take(await client.update({ id: id(1), expectedRevision: 1, changes: { due: null } }));
  assert.deepEqual(updated.planned, initial.planned); assert.equal(updated.due, null); assert.equal(updated.revision, 2);
  const unchanged = take(await client.update({ id: id(1), expectedRevision: 2, changes: { title: '补做任务' } }));
  assert.equal(unchanged.revision, 2);
});

test('concurrent saves from the same revision allow exactly one update; stale no-ops still conflict', async () => {
  const client = createMockTasksClient({ latencyMs: 2, now: () => now });
  take(await client.create({ id: id(1), title: '原始内容' }));
  const results = await Promise.all(['窗口 A', '窗口 B'].map((title) => client.update({ id: id(1), expectedRevision: 1, changes: { title } })));
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => !r.ok && r.error.code === 'CONFLICT').length, 1);
  const current = take(await client.get({ id: id(1) }));
  assert.equal(code(await client.update({ id: id(1), expectedRevision: 1, changes: { title: current.title } })), 'CONFLICT');
});

test('completion preserves task dates; repeated completion does not change the timestamp; reopening clears it', async () => {
  let clock = now;
  const client = createMockTasksClient({ now: () => clock });
  const task = take(await client.create({ id: id(1), title: '任务', planned: { kind: 'date', date: '2026-10-19' } }));
  const completed = take(await client.setCompleted({ id: id(1), expectedRevision: 1, completed: true }));
  clock = '2026-10-20T01:00:00.000Z';
  const repeated = take(await client.setCompleted({ id: id(1), expectedRevision: 2, completed: true }));
  assert.equal(repeated.completedAt, now); assert.equal(repeated.revision, 2);
  assert.deepEqual(completed.planned, task.planned); assert.equal(take(await client.list()).items.length, 0);
  assert.equal(take(await client.list({ status: 'completed' })).items.length, 1);
  const reopened = take(await client.setCompleted({ id: id(1), expectedRevision: 2, completed: false }));
  assert.equal(reopened.status, 'open'); assert.equal(reopened.completedAt, null); assert.equal(reopened.revision, 3);
});

test('pagination has deterministic tie ordering, a filter-bound cursor and no duplicates across pages', async () => {
  const client = createMockTasksClient({ now: () => now });
  for (let n = 1; n <= 5; n++) take(await client.create({ id: id(n), title: `任务 ${n}` }));
  const first = take(await client.list({ limit: 2 }));
  assert.deepEqual(first.items.map((t) => t.id), [id(5), id(4)]);
  const second = take(await client.list({ cursor: first.nextCursor, limit: 2 }));
  const third = take(await client.list({ cursor: second.nextCursor, limit: 2 }));
  assert.deepEqual([...second.items, ...third.items].map((t) => t.id), [id(3), id(2), id(1)]);
  assert.equal(third.nextCursor, null);
  assert.equal(code(await client.list({ status: 'completed', cursor: first.nextCursor })), 'VALIDATION_ERROR');
});

test('mock snapshots input and output; unsubscribing stops notifications', async () => {
  const client = createMockTasksClient({ latencyMs: 2, now: () => now });
  const events: TaskChangedEvent[] = [];
  const unsubscribe = client.subscribe((event) => events.push(event));
  const input = { id: id(1), title: '调用时的内容' };
  const pending = client.create(input); input.title = '等待时修改';
  const created = take(await pending); assert.equal(created.title, '调用时的内容');
  created.title = '修改返回对象'; assert.equal(take(await client.get({ id: id(1) })).title, '调用时的内容');
  unsubscribe(); take(await client.setCompleted({ id: id(1), expectedRevision: 1, completed: true }));
  assert.deepEqual(events.map((event) => event.reason), ['created']);
});

test('nested subscriber mutations keep event revision order', async () => {
  const client = createMockTasksClient({ now: () => now });
  const revisions: number[] = [];
  client.subscribe((event) => {
    if (event.reason === 'created') void client.update({ id: event.taskId, expectedRevision: 1, changes: { title: '事件中的更新' } });
  });
  client.subscribe((event) => revisions.push(event.revision));
  take(await client.create({ id: id(1), title: '原始' }));
  await Promise.resolve();
  assert.deepEqual(revisions, [1, 2]);
});

test('resubscribing the same callback cannot revive a cancelled queued notification', async () => {
  const client = createMockTasksClient({ now: () => now });
  const events: TaskChangedEvent[] = [];
  const listener = (event: TaskChangedEvent) => { events.push(event); };
  const unsubscribe = client.subscribe(listener);
  const pending = client.create({ id: id(1), title: '任务' });
  unsubscribe();
  const unsubscribeAgain = client.subscribe(listener);
  take(await pending);
  assert.equal(events.length, 0);
  take(await client.update({ id: id(1), expectedRevision: 1, changes: { title: '更新' } }));
  take(await client.update({ id: id(1), expectedRevision: 2, changes: { title: '更新' } }));
  assert.deepEqual(events.map((event) => event.reason), ['updated']);
  unsubscribeAgain();
});

test('missing tasks and injected infrastructure failures have explicit no-write outcomes', async () => {
  assert.equal(code(await createMockTasksClient().get({ id: id(99) })), 'NOT_FOUND');
  const client = createMockTasksClient({ failure: 'STORAGE_UNAVAILABLE' });
  const result = await client.create({ id: id(1), title: '不会写入' });
  assert.equal(code(result), 'STORAGE_UNAVAILABLE');
  if (!result.ok) assert.equal(result.error.writeOutcome, 'not_committed');
  assert.equal(take(await createMockTasksClient({ initialTasks: sampleTasks() }).list({ status: 'all' })).items.length, 3);
});

test('date-only values stay unchanged across zones while concrete instants display in the chosen zone', () => {
  const resolved = take(resolveLocalTaskTime({ localDateTime: '2026-10-19T15:00', timeZone: 'Asia/Taipei' }));
  assert.equal(resolved.kind, 'resolved');
  if (resolved.kind !== 'resolved') throw new Error('Unexpected resolution');
  assert.equal(resolved.value.instant, '2026-10-19T07:00:00.000Z');
  assert.equal(take(taskDateForDisplay({ value: resolved.value, timeZone: 'Asia/Tokyo' })).time, '16:00');
  assert.deepEqual(take(taskDateForDisplay({ value: { kind: 'date', date: '2026-10-19' }, timeZone: 'America/Los_Angeles' })),
    { date: '2026-10-19', time: null, offset: null });
});

test('DST skipped local time requires reselection; repeated local time returns both actual instants', () => {
  assert.deepEqual(take(resolveLocalTaskTime({ localDateTime: '2026-03-08T02:30', timeZone: 'America/New_York' })), { kind: 'nonexistent' });
  const repeated = take(resolveLocalTaskTime({ localDateTime: '2026-11-01T01:30', timeZone: 'America/New_York' }));
  assert.equal(repeated.kind, 'ambiguous');
  if (repeated.kind !== 'ambiguous') throw new Error('Unexpected resolution');
  assert.deepEqual(repeated.choices.map((value) => value.instant), ['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z']);
  assert.deepEqual(repeated.offsets, ['-04:00', '-05:00']);
  assert.equal(code(resolveLocalTaskTime({ localDateTime: '2026-02-30T12:00', timeZone: 'UTC' })), 'VALIDATION_ERROR');
});


test('recurrence UI fixture provides a working single undo and isolated snapshots', async () => {
  const fixture = sampleRecurrenceWorkspace();
  const client = createMockWorkspaceClient(fixture).tasks;
  const task = fixture.initialTasks![0]!;
  const result = await client.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.planned, { kind: 'date', date: '2027-01-31' });
    assert.equal(result.value.canUndoRecurrence, false);
    assert.equal(result.value.recurrence!.completedCount, 0);
  }
  assert.equal(fixture.initialTasks![0]!.canUndoRecurrence, true);
});

import { sampleNotesWorkspace } from '../src/mocks/task-notes-fixtures';
import { attachmentMarkdown, NOTE_MAX_CODE_UNITS, saveTaskNoteSchema } from '../src/contracts/task-notes';
import { createTaskNotesClient } from '../src/client/task-notes-client';
import { taskNotesOperationSchema, validateTaskNotesInput } from '../src/contracts/task-notes-wire';

test('notes fixture supports image previews, missing-file state, exact Markdown and task events', async () => {
  const fixture = sampleNotesWorkspace(), workspace = createMockWorkspaceClient(fixture);
  const taskId = fixture.initialTasks![0]!.id, attachmentId = fixture.initialNotes![0]!.attachments[0]!.id;
  const note = take(await workspace.taskNotes.get({ taskId }));
  assert.ok(attachmentMarkdown(note.attachments[0]!).includes('attachment:' + attachmentId));
  assert.ok(take(await workspace.taskNotes.getPreview({ taskId, attachmentId })).url.startsWith('data:image/png;base64,'));
  const events: TaskChangedEvent[] = []; const off = workspace.tasks.subscribe((event) => events.push(event));
  const markdown = '  # 原样\r\n\n[链接](https://example.com)  ';
  take(await workspace.taskNotes.save({ taskId, expectedRevision: 1, markdown }));
  assert.equal(take(await workspace.taskNotes.get({ taskId })).markdown, markdown);
  assert.equal(events[0]!.reason, 'notes'); off();
  const missing = createMockWorkspaceClient({ ...fixture, missingAttachmentIds: [attachmentId] });
  assert.equal(code(await missing.taskNotes.getPreview({ taskId, attachmentId })), 'FILE_UNAVAILABLE');
});

test('notes public contract rejects paths, child targets, invalid limits and unsafe links before invoking transport', async () => {
  assert.equal(saveTaskNoteSchema.safeParse({ taskId: id(1), expectedRevision: 1, markdown: 'x'.repeat(NOTE_MAX_CODE_UNITS + 1) }).success, false);
  for (const markdown of ['\0', null]) assert.equal(saveTaskNoteSchema.safeParse({ taskId: id(1), expectedRevision: 1, markdown }).success, false);
  assert.equal(validateTaskNotesInput('get', { taskId: id(1), subtaskId: id(2) }).ok, false);
  assert.equal(validateTaskNotesInput('importAttachment', { taskId: id(1), expectedRevision: 1, attachmentId: id(2), selectionId: id(3), sourcePath: '/tmp/file' }).ok, false);
  assert.equal(taskNotesOperationSchema.safeParse('resolveFile').success, false);
  let calls = 0; const client = createTaskNotesClient(async () => { calls++; return {}; });
  assert.equal(code(await client.openLink({ url: 'file:///private/data' })), 'VALIDATION_ERROR'); assert.equal(calls, 0);
  assert.equal(code(await client.get({ taskId: id(1) })), 'CORE_UNAVAILABLE');
  assert.equal(code(await client.save({ taskId: id(1), expectedRevision: 1, markdown: '' })), 'OUTCOME_UNKNOWN');
});


test('precise local resolver preserves milliseconds without broadening the minute API', () => {
  const input = { localDateTime: '2026-11-01T01:30:17.123', timeZone: 'America/New_York' };
  assert.equal(resolveLocalTaskTime(input).ok, false);
  const resolution = take(resolvePreciseLocalTaskTime(input));
  assert.equal(resolution.kind, 'ambiguous');
  if (resolution.kind !== 'ambiguous') throw new Error('Expected overlap');
  assert.deepEqual(resolution.choices.map((value) => value.instant), ['2026-11-01T05:30:17.123Z', '2026-11-01T06:30:17.123Z']);
  for (const localDateTime of ['0001-01-01T00:00:00.000', '9999-12-31T23:59:59.999']) {
    const result = resolvePreciseLocalTaskTime({ localDateTime, timeZone: localDateTime.startsWith('0001') ? 'Asia/Tokyo' : 'America/New_York' });
    assert.equal(result.ok, false);
  }
});
