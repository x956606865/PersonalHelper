import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { createHolidaysClient } from '../src/client/holidays-client';
import { createScheduleClient } from '../src/client/schedule-client';
import type { Result } from '../src/contracts/result';

const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
function connect(databasePath: string, fault = false) {
  const handlers = new Set<(event: unknown) => void>();
  const onChanged = (listener: (event: unknown) => void) => { handlers.add(listener); return () => { handlers.delete(listener); }; };
  const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, fault ? 'holiday-fault-worker.cjs' : 'holiday-worker.cjs'),
    onChanged: () => {}, onResourceChanged: (event) => { for (const handler of handlers) handler(event); }, requestTimeoutMs: fault ? 80 : 10_000 });
  return { core, holidays: createHolidaysClient({ invoke: (op, input) => core.request(`holidays.${op}`, input), onChanged }),
    schedule: createScheduleClient({ invoke: (op, input) => core.request(`schedule.${op}`, input), onChanged }) };
}

test('real Worker serves bundled holidays immediately, stores a correction and reopens the same annual cache', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-holiday-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const database = path.join(root, 'data.sqlite'), first = connect(database);
  const query = { startDate: '2030-01-01', endDate: '2030-01-06' };
  let version: string | null = null;
  try {
    assert.equal(take(await first.core.info()).schemaVersion, 24);
    assert.equal(take(await first.holidays.query({ startDate: '2026-01-04', endDate: '2026-01-04' })).days[0]!.kind, 'makeup-workday');
    assert.equal(take(await first.holidays.query(query)).days[0]!.kind, 'unknown');
    const direct: string[] = [], aggregate: string[] = [];
    const off = first.holidays.subscribe((event) => { if (event.year === 2030) direct.push(event.reason); });
    const offSchedule = first.schedule.subscribe((event) => { if (event.type === 'holidays.changed' && event.year === 2030) aggregate.push(event.reason); });
    const report = take(await first.holidays.refresh({ years: [2030, 2031] }));
    assert.equal(report.years[0]!.availability, 'available'); assert.equal(report.years[0]!.lastError, null);
    assert.equal(report.years[1]!.availability, 'missing'); assert.equal(report.years[1]!.lastError, 'not-found');
    const snapshot = take(await first.holidays.query(query));
    assert.equal(snapshot.days[0]!.kind, 'holiday');
    assert.equal(snapshot.days[5]!.kind, 'makeup-workday');
    assert.equal(snapshot.days[5]!.isWorkday, true);
    version = snapshot.years[0]!.version;
    assert.deepEqual(take(await first.schedule.calendar({ ...query, timeZone: 'UTC' })).holidays, snapshot);
    assert.equal(take(await first.schedule.today({ date: '2030-01-06', timeZone: 'Asia/Taipei' })).holidays.days[0]!.kind, 'makeup-workday');
    assert.deepEqual(direct, ['updated']); assert.deepEqual(aggregate, ['updated']);
    take(await first.holidays.refresh({ years: [2030] }));
    assert.deepEqual(direct, ['updated', 'checked']);
    off(); offSchedule();
  } finally { assert.equal(await first.core.close(), true); }
  const second = connect(database);
  try {
    const restored = take(await second.holidays.query(query));
    assert.equal(restored.years[0]!.version, version);
    assert.equal(restored.years[0]!.origin, 'remote');
    assert.equal(restored.years[0]!.lastCheckedAt, '2026-10-20T00:00:00.000Z');
    assert.equal(restored.days[5]!.isWorkday, true);
    const failed = take(await second.holidays.refresh({ years: [2032, 2033] }));
    assert.deepEqual(failed.years.map((year) => year.lastError), ['invalid-data', 'network']);
    assert.equal(take(await second.holidays.query(query)).years[0]!.version, version);
  } finally { assert.equal(await second.core.close(), true); }
});

for (const operation of ['query', 'refresh'] as const) {
  test(`holidays.${operation} transport timeout keeps its read/write outcome semantics`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-holiday-fault-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const connection = connect(path.join(root, 'timeout.sqlite'), true);
    try {
      take(await connection.core.info());
      const result = operation === 'query'
        ? await connection.holidays.query({ startDate: '2026-01-01', endDate: '2026-01-01' })
        : await connection.holidays.refresh({ years: [2026] });
      assert.ok(!result.ok);
      assert.equal(result.error.code, operation === 'query' ? 'CORE_UNAVAILABLE' : 'OUTCOME_UNKNOWN');
      assert.equal(result.error.writeOutcome, operation === 'query' ? 'not_committed' : 'unknown');
    } finally { await connection.core.close(); }
    if (operation === 'refresh') {
      const reopened = connect(path.join(root, 'timeout.sqlite'));
      try {
        const checked = take(await reopened.holidays.query({ startDate: '2026-01-01', endDate: '2026-01-01' })).years[0]!;
        assert.equal(checked.lastError, 'network');
        assert.notEqual(checked.lastCheckedAt, null, 'A lost refresh reply must not imply that its check was rolled back.');
      } finally { await reopened.core.close(); }
    }
  });
}

test('real HTTP keep-alive sockets do not delay Worker shutdown after refresh and cache commit', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-holiday-http-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ year: 2030, papers: ['https://www.gov.cn/fixture-2030.htm'],
      days: [{ date: '2030-01-01', name: '测试假期', isOffDay: true }] }));
  });
  server.keepAliveTimeout = 60_000;
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const databasePath = path.join(root, 'data.sqlite');
  await writeFile(databasePath + '.http-url', `http://127.0.0.1:${address.port}`);
  const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, 'holiday-http-worker.cjs'), onChanged: () => {} });
  t.after(() => core.close());
  take(await core.info());
  take(await core.request('holidays.refresh', { years: [2030] }));
  assert.equal(await core.close(), true, 'Committed refresh must allow a clean exit with native fetch sockets still idle.');
});
