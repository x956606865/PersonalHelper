import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { TaskNotesHost } from '../src/main/task-notes-host';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { sampleNoteFiles } from '../src/mocks/task-notes-fixtures';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const time = { kind: 'all-day' as const, startDate: '2026-10-19', endDate: '2026-10-21' };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
function connect(databasePath: string, fault = false) {
  const core = new TaskCore({ workerPath: path.resolve(`.cache/core-tests/${fault ? 'fault-worker' : 'tasks-worker'}.cjs`),
    databasePath, onChanged: () => {}, requestTimeoutMs: fault ? 30 : 10_000 });
  const host = new TaskNotesHost({ request: (operation, input) => core.request(operation, input), chooseFiles: async () => null,
    chooseExport: async () => null, isWindowAlive: () => true, reveal: () => {}, openLink: async () => {} }, path.dirname(databasePath));
  const client = createCalendarEventsClient({ invoke: (operation, input) => host.requestCalendarEvents(1, operation, input), onChanged: () => () => {} });
  return { core, client, close: async () => { await host.close(); return core.close(); } };
}
test('calendar event and internal image survive a separate Worker restart after original removal', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-calendar-restart-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const databasePath = path.join(root, 'db.sqlite'), source = path.join(root, 'source.png');
  const bytes = sampleNoteFiles()[0]!.bytes; await writeFile(source, bytes);
  const first = connect(databasePath);
  try {
    take(await first.core.info()); take(await first.client.create({ id: id(1), title: '重启日程', time }));
    take(await first.core.request('calendarEvents.importFile', { eventId: id(1), expectedRevision: 1, imageId: id(2), originalName: 'source.png', sourcePath: source }));
    take(await first.client.update({ id: id(1), expectedRevision: 2, changes: { markdown: `![图](attachment:${id(2)})` } }));
  } finally { assert.equal(await first.close(), true); }
  await rm(source);
  const second = connect(databasePath);
  try {
    take(await second.core.info()); const event = take(await second.client.get({ id: id(1) }));
    assert.equal(event.revision, 3); assert.deepEqual(event.time, time); assert.equal(event.images[0]!.id, id(2));
    const resolved = take(await second.core.request('calendarEvents.resolveFile', { eventId: id(1), imageId: id(2) })); assert.ok('path' in resolved);
    assert.deepEqual(new Uint8Array(await readFile(resolved.path)), bytes);
    assert.equal(take(await second.client.delete({ id: event.id, expectedRevision: event.revision })).cleanupPending, false);
    await assert.rejects(readFile(resolved.path), { code: 'ENOENT' });
  } finally { await second.close(); }
});
for (const mode of ['timeout', 'crash', 'malformed']) {
  test(`calendar ${mode}: a lost create reply is unknown and original ID recovers exactly one event`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-calendar-fault-'));
    t.after(() => rm(root, { force: true, recursive: true }));
    const databasePath = path.join(root, `${mode}.sqlite`), first = connect(databasePath, true);
    try {
      take(await first.core.info());
      const result = await first.client.create({ id: id(1), title: '已提交日程', time });
      assert.equal(result.ok, false);
      if (!result.ok) { assert.equal(result.error.code, 'OUTCOME_UNKNOWN'); assert.equal(result.error.writeOutcome, 'unknown'); }
      if (mode === 'timeout') assert.equal(take(await first.client.get({ id: id(1) })).title, '已提交日程');
    } finally { await first.close(); }
    const recovered = connect(databasePath);
    try {
      assert.equal(take(await recovered.client.get({ id: id(1) })).revision, 1);
      const duplicate = await recovered.client.create({ id: id(1), title: '重复提交', time });
      assert.ok(!duplicate.ok && duplicate.error.code === 'CALENDAR_EVENT_ALREADY_EXISTS');
      assert.equal(take(await recovered.client.list()).items.length, 1);
    } finally { await recovered.close(); }
  });
}
