import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { TaskCore } from '../src/main/task-core';
import type { CalendarEvent } from '../src/contracts/calendar-events';
import { parseCalendarEventsReply, parseCalendarEventsCoreReply } from '../src/contracts/calendar-events-wire';
import type { CalendarEventsOperation, CalendarEventsCoreOperation } from '../src/contracts/calendar-events-wire';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `a4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
const root: CalendarEvent = { id: id(1), projectId: null, title: '系列', markdown: '', images: [], revision: 2,
  createdAt: '2026-10-20T01:00:00.000Z', updatedAt: '2026-10-20T01:00:00.000Z',
  time: { kind: 'all-day', startDate: '2026-10-20', endDate: '2026-10-20' },
  recurrence: { rule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } },
    occurrence: null, detached: false, coverage: { missingYears: [], dateRangeExceeded: false } } };
const instance = { ...root, recurrence: { ...root.recurrence!, occurrence } };
const otherRoot = { ...root, id: id(2) };
const otherInstance = { ...instance, recurrence: { ...instance.recurrence, occurrence: { ...occurrence, segmentId: 2 } } };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
const update = { id: root.id, expectedRevision: 1, target: { scope: 'this' as const, occurrence }, changes: { title: '修改' } };
const imported = { eventId: root.id, expectedRevision: 1, imageId: id(3), selectionId: id(4), target: update.target };
const coreImport = { eventId: root.id, expectedRevision: 1, imageId: id(3), originalName: 'a.png', sourcePath: '/tmp/a.png', target: update.target };
const write = (event: CalendarEvent) => ({ event, cleanupPending: false });
const cases: { name: string; operation: CalendarEventsOperation; coreOperation: CalendarEventsCoreOperation; input: unknown; coreInput?: unknown; value: unknown; error?: string }[] = [
  { name: 'root rejects occurrence', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id }, value: instance, error: 'CORE_UNAVAILABLE' },
  { name: 'occurrence rejects root', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id, occurrence }, value: root, error: 'CORE_UNAVAILABLE' },
  { name: 'occurrence rejects other ref', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id, occurrence }, value: otherInstance, error: 'CORE_UNAVAILABLE' },
  { name: 'occurrence rejects other original date', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id, occurrence }, value: { ...instance, recurrence: { ...instance.recurrence, occurrence: { ...occurrence, originalDate: '2026-10-21' } } }, error: 'CORE_UNAVAILABLE' },
  { name: 'root rejects other root', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id }, value: otherRoot, error: 'CORE_UNAVAILABLE' },
  { name: 'legacy nonrecurring root remains valid', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id }, value: { ...root, recurrence: null } },
  { name: 'occurrence rejects other root', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id, occurrence }, value: { ...instance, id: id(2) }, error: 'CORE_UNAVAILABLE' },
  { name: 'root accepts root', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id }, value: root },
  { name: 'occurrence accepts matching immutable ref', operation: 'get', coreOperation: 'calendarEvents.get', input: { id: root.id, occurrence }, value: { ...instance, time: { kind: 'all-day', startDate: '2026-11-02', endDate: '2026-11-02' } } },
  ...(['create', 'update', 'importImage'] as const).flatMap((operation) => [root, instance, otherRoot].map((event) => ({
    name: `${operation} ${event === root ? 'accepts canonical root' : event === instance ? 'rejects occurrence write reply' : 'rejects other root write reply'}`,
    operation, coreOperation: (operation === 'importImage' ? 'calendarEvents.importFile' : `calendarEvents.${operation}`) as CalendarEventsCoreOperation,
    input: operation === 'create' ? { id: root.id, title: root.title, time: root.time, recurrenceRule: root.recurrence!.rule } : operation === 'update' ? update : imported,
    coreInput: operation === 'importImage' ? coreImport : undefined,
    value: operation === 'create' ? event : write(event), error: event === root ? undefined : 'OUTCOME_UNKNOWN',
  }))),
  { name: 'scoped delete rejects different root', operation: 'delete', coreOperation: 'calendarEvents.delete', input: { id: root.id, expectedRevision: 1, target: update.target }, value: { id: id(2), projectId: null, cleanupPending: false }, error: 'OUTCOME_UNKNOWN' },
];

for (const scenario of cases) {
  test(`calendar public correlation: ${scenario.name}`, async () => {
    const raw = { ok: true, value: scenario.value };
    assert.ok(parseCalendarEventsReply(scenario.operation, raw), 'fixture must be schema-valid without request context');
    const client = createCalendarEventsClient({ invoke: async () => raw, onChanged: () => () => {} });
    const method = client[scenario.operation] as (input: unknown) => Promise<Result<unknown>>;
    assert.equal(code(await method(scenario.input)), scenario.error);
  });
  test(`calendar worker correlation: ${scenario.name}`, async (t) => {
    const raw = { ok: true, value: scenario.value };
    assert.ok(parseCalendarEventsCoreReply(scenario.coreOperation, raw), 'fixture must be schema-valid without request context');
    const base = path.resolve('.cache/recurrence-u4a'); await mkdir(base, { recursive: true });
    const dir = await mkdtemp(path.join(base, 'worker-')); t.after(() => rm(dir, { recursive: true, force: true }));
    const workerPath = path.join(dir, 'worker.cjs');
    await writeFile(workerPath, `const { parentPort, threadId } = require('node:worker_threads');
      parentPort.postMessage({ kind: 'ready', info: { databasePath: '', schemaVersion: 10, sqliteVersion: 'fixture', threadId, journalMode: 'wal' } });
      parentPort.on('message', message => { if (message.kind === 'close') { parentPort.close(); return; }
        parentPort.postMessage({ kind: 'response', requestId: message.requestId, result: ${JSON.stringify(raw)} }); });`);
    const core = new TaskCore({ workerPath, databasePath: path.join(dir, 'unused.sqlite'), onChanged: () => {} });
    t.after(() => core.close());
    assert.equal(code(await core.request(scenario.coreOperation, scenario.coreInput ?? scenario.input)), scenario.error);
  });
}

test('calendar validates recurrence requests before transport and detaches request/reply snapshots', async () => {
  let calls = 0, sent: unknown, release!: (value: unknown) => void;
  const client = createCalendarEventsClient({ invoke: async (_operation, input) => { calls++; sent = input; return new Promise((resolve) => { release = resolve; }); }, onChanged: () => () => {} });
  const bad = { ...update, target: { scope: 'all', occurrence } };
  assert.equal(code(await client.update(bad as unknown as Parameters<typeof client.update>[0])), 'VALIDATION_ERROR'); assert.equal(calls, 0);
  const input = structuredClone(update), pending = client.update(input);
  input.target.occurrence.originalDate = '2026-10-21'; input.changes.title = 'caller changed';
  assert.deepEqual(sent, update);
  (sent as typeof update).id = id(2); // Transport mutation must not replace the request identity used for correlation.
  const raw = { ok: true, value: write(structuredClone(root)) }; release(raw);
  const result = await pending; assert.ok(result.ok);
  raw.value.event.title = 'transport changed'; assert.equal(result.value.event.title, root.title);
  result.value.event.time = { kind: 'all-day', startDate: '2026-11-01', endDate: '2026-11-01' };
  assert.deepEqual(raw.value.event.time, root.time);
});

for (const failure of ['malformed', 'lost'] as const) test(`calendar scoped writes preserve unknown outcomes: ${failure}`, async () => {
  const client = createCalendarEventsClient({ invoke: async () => { if (failure === 'lost') throw new Error('lost'); return { ok: true, value: {} }; }, onChanged: () => () => {} });
  for (const result of [await client.update(update), await client.importImage(imported), await client.delete({ id: root.id, expectedRevision: 1, target: update.target })]) {
    assert.ok(!result.ok); assert.equal(result.error.code, 'OUTCOME_UNKNOWN'); assert.equal(result.error.writeOutcome, 'unknown');
  }
});
