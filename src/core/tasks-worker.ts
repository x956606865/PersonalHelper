import { parentPort, workerData, threadId } from 'node:worker_threads';
import { TaskStore } from './task-store';
import { TaskAttachments } from './task-attachments';
import { taskRequestSchema } from '../contracts/task-wire';

if (!parentPort) throw new Error('Task core requires a worker thread.');
const port = parentPort;
void (async () => {
try {
  const databasePath: unknown = workerData?.databasePath;
  if (typeof databasePath !== 'string') throw new Error('Invalid database path.');
  const store = new TaskStore({ databasePath, onChanged: (event) => port.postMessage({ kind: 'event', event }),
    onOrganizationChanged: (event) => port.postMessage({ kind: 'organization-event', event }) });
  const attachments = new TaskAttachments(store.notes, workerData.attachmentsRoot ?? databasePath + '.assets');
  await attachments.initialize();
  let closing = false;
  port.on('message', (raw: unknown) => {
    if (raw && typeof raw === 'object' && Object.keys(raw).length === 1 && 'kind' in raw && raw.kind === 'close') {
      closing = true;
      void attachments.drain().then(() => { store.close(); port.close(); }); return;
    }
    if (closing) return;
    const request = taskRequestSchema.safeParse(raw);
    if (!request.success) throw new Error('Invalid internal task request.');
    const { requestId, operation, input } = request.data;
    // Fixed dispatch; no caller-supplied property lookup or arbitrary SQL.
    const result = (() => {
      switch (operation) {
        case 'taskNotes.get': return attachments.get(input);
        case 'taskNotes.save': return attachments.save(input);
        case 'taskNotes.importFile': return attachments.importFile(input);
        case 'taskNotes.resolveFile': return attachments.resolveFile(input);
        case 'create': return store.create(input);
        case 'get': return store.get(input);
        case 'list': return store.list(input);
        case 'update': return store.update(input);
        case 'setCompleted': return store.setCompleted(input);
        case 'setRecurrence': return store.setRecurrence(input);
        case 'undoRecurrenceCompletion': return store.undoRecurrenceCompletion(input);
        case 'createSubtask': return store.createSubtask(input);
        case 'updateSubtask': return store.updateSubtask(input);
        case 'setSubtaskCompleted': return store.setSubtaskCompleted(input);
        case 'deleteSubtask': return store.deleteSubtask(input);
        case 'reorderSubtasks': return store.reorderSubtasks(input);
        case 'setProject': return store.setProject(input);
        case 'setListMembership': return store.setListMembership(input);
        case 'projects.create': return store.createProject(input);
        case 'projects.get': return store.getProject(input);
        case 'projects.list': return store.listProjects(input);
        case 'projects.update': return store.updateProject(input);
        case 'projects.setArchived': return store.setProjectArchived(input);
        case 'taskLists.create': return store.createList(input);
        case 'taskLists.get': return store.getList(input);
        case 'taskLists.list': return store.listLists(input);
        case 'taskLists.update': return store.updateList(input);
        case 'taskLists.delete': return store.deleteList(input);
      }
    })();
    void Promise.resolve(result).then((reply) => port.postMessage({ kind: 'response', requestId, result: reply }))
      .catch((error) => { console.error('Task request failed:', error); port.postMessage({ kind: 'failed' }); port.close(); });
  });
  port.postMessage({ kind: 'ready', info: { databasePath, schemaVersion: store.schemaVersion,
    sqliteVersion: store.sqliteVersion, threadId, journalMode: 'wal' } });
} catch (error) {
  console.error('Task core initialization failed:', error);
  port.postMessage({ kind: 'failed' });
  port.close();
}

})();
