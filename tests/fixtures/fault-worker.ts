// Test-only worker: execute a real operation, then lose or delay its reply.
import { parentPort, workerData, threadId } from 'node:worker_threads';
import path from 'node:path';
import { TaskStore } from '../../src/core/task-store';
import { taskRequestSchema } from '../../src/contracts/task-wire';

const port = parentPort!;
const store = new TaskStore({ databasePath: workerData.databasePath });
port.postMessage({ kind: 'ready', info: { databasePath: workerData.databasePath, schemaVersion: store.schemaVersion,
  sqliteVersion: store.sqliteVersion, threadId, journalMode: 'wal' } });
port.on('message', (message: unknown) => {
  if (message && typeof message === 'object' && 'kind' in message && message.kind === 'close') { store.close(); port.close(); return; }
  const { requestId, operation, input } = taskRequestSchema.parse(message);
  const result = operation === 'todayOrdering.reorder' ? store.todayOrdering.reorder(input) : operation === 'schedule.calendar' ? store.schedule.calendar(input) : operation === 'schedule.today' ? store.schedule.today(input)
    : operation === 'calendarEvents.create' ? store.calendarEvents.create(input) : operation === 'calendarEvents.get' ? store.calendarEvents.get(input)
    : operation === 'create' ? store.create(input) : operation === 'get' ? store.get(input)
    : operation === 'createSubtask' ? store.createSubtask(input)
    : operation === 'setCompleted' ? store.setCompleted(input)
    : operation === 'undoRecurrenceCompletion' ? store.undoRecurrenceCompletion(input)
    : operation === 'projects.create' ? store.createProject(input) : operation === 'projects.get' ? store.getProject(input)
    : operation === 'taskLists.delete' ? store.deleteList(input) : operation === 'taskLists.get' ? store.getList(input) : store.list(input);
  if (operation === 'schedule.calendar' || operation === 'schedule.today') {
    const mode = path.basename(workerData.databasePath);
    if (mode === 'read-crash.sqlite') process.exit(1);
    if (mode === 'read-malformed.sqlite') { port.postMessage({ kind: 'response', requestId, result: { ok: true, value: { bad: true } } }); return; }
    setTimeout(() => port.postMessage({ kind: 'response', requestId, result }), 150).unref();
  } else if (operation === 'todayOrdering.reorder' || operation === 'calendarEvents.create' || operation === 'create' || operation === 'undoRecurrenceCompletion' || operation === 'setCompleted' || operation === 'createSubtask' || operation === 'projects.create' || operation === 'taskLists.delete') {
    const mode = path.basename(workerData.databasePath);
    if (mode === 'crash.sqlite') process.exit(1);
    if (mode === 'malformed.sqlite') { port.postMessage({ kind: 'response', requestId, result: { ok: true, value: { bad: true } } }); return; }
    setTimeout(() => port.postMessage({ kind: 'response', requestId, result }), 150).unref();
  } else port.postMessage({ kind: 'response', requestId, result });
});
