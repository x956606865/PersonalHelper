// Test-only worker: commit a cache check, then delay its reply beyond the client deadline.
import { parentPort, workerData, threadId } from 'node:worker_threads';
import { TaskStore } from '../../src/core/task-store';
import { taskRequestSchema } from '../../src/contracts/task-wire';
import { holidayRefreshSchema } from '../../src/contracts/holidays';
import { success } from '../../src/contracts/result';

const port = parentPort!, store = new TaskStore({ databasePath: workerData.databasePath });
port.postMessage({ kind: 'ready', info: { databasePath: workerData.databasePath, schemaVersion: store.schemaVersion,
  sqliteVersion: store.sqliteVersion, threadId, journalMode: 'wal' } });
port.on('message', (raw: unknown) => {
  if (raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'close') { store.close(); port.close(); return; }
  const { requestId, operation, input } = taskRequestSchema.parse(raw);
  const result = operation === 'holidays.query' ? store.holidays.query(input) : success({
    years: holidayRefreshSchema.parse(input).years.map((year) => {
      const checked = store.holidays.recordFailure(year, 'network', new Date().toISOString());
      if (!checked.ok) throw new Error('Fixture could not commit a cache check.');
      return checked.value;
    }),
  });
  setTimeout(() => port.postMessage({ kind: 'response', requestId, result }), 200).unref();
});
