import { parentPort, workerData, threadId } from 'node:worker_threads';
import path from 'node:path';
import { EnvCoordinator } from './env-coordinator';
import { EnvFiles } from './env-files';
import { TaskStore } from './task-store';
import { HolidayRefresh } from './holiday-refresh';
import { ReleaseRefresh } from './release-refresh';
import { createBridgedFetch } from './bridged-fetch';
import { TaskAttachments } from './task-attachments';
import { AttachmentCoordinator } from './attachment-coordinator';
import { ProjectContentAttachments } from './project-content-attachments';
import { CalendarEventImages } from './calendar-event-images';
import { taskRequestSchema, unavailable } from '../contracts/task-wire';

if (!parentPort) throw new Error('Task core requires a worker thread.');
const port = parentPort;
void (async () => {
try {
  const databasePath: unknown = workerData?.databasePath;
  if (typeof databasePath !== 'string') throw new Error('Invalid database path.');
  const store = new TaskStore({ databasePath, onChanged: (event) => port.postMessage({ kind: 'event', event }),
    onOrganizationChanged: (event) => port.postMessage({ kind: 'organization-event', event }),
    onResourceChanged: (event) => port.postMessage({ kind: 'resource-event', event }) });
  const files = new AttachmentCoordinator(store.notes, workerData.attachmentsRoot ?? databasePath + '.assets');
  const attachments = new TaskAttachments(store.notes, files);
  const content = new ProjectContentAttachments(store.projectContent, files);
  const calendar = new CalendarEventImages(store.calendarEvents, files);
  const env = new EnvCoordinator(store.env, new EnvFiles(workerData.envDataRoot ?? path.dirname(databasePath)));
  await files.initialize();
  await env.initialize();
  // In the app, downloads are relayed to the main process so they follow the system proxy.
  const bridge = workerData.netFetch === true ? createBridgedFetch((message) => port.postMessage(message)) : null;
  const fetcher = bridge?.fetch;
  const holidays = new HolidayRefresh(store.holidays, fetcher ? { fetcher } : {});
  const releases = new ReleaseRefresh(store.releases, fetcher ? { fetcher } : {});
  let closing = false;
  port.on('message', (raw: unknown) => {
    if (bridge?.handle(raw)) return;
    if (raw && typeof raw === 'object' && Object.keys(raw).length === 1 && 'kind' in raw && raw.kind === 'close') {
      closing = true;
      void Promise.all([files.drain(), holidays.close(), env.close(), releases.close()]).then(() => {
        store.close(); port.close();
        // Fetch may retain connection handles after abort. All writes have drained and SQLite is closed.
        process.exit(0);
      }); return;
    }
    if (closing) return;
    const request = taskRequestSchema.safeParse(raw);
    if (!request.success) throw new Error('Invalid internal task request.');
    const { requestId, operation, input } = request.data;
    // Fixed dispatch; no caller-supplied property lookup or arbitrary SQL.
    const result = (() => {
      switch (operation) {
        case 'git.list': return store.git.list(input);
        case 'git.get': return store.git.get(input);
        case 'git.registerRoot': return store.git.registerRoot(input);
        case 'git.rename': return store.git.rename(input);
        case 'git.unregister': return store.git.unregister(input);
        case 'releases.getSource': return store.releases.getSource(input);
        case 'releases.setSource': return releases.setSource(input);
        case 'releases.clearSource': return store.releases.clearSource(input);
        case 'releases.refresh': return releases.refresh();
        case 'releases.listVolumes': return store.releases.listVolumes(input);
        case 'releases.setExcluded': return store.releases.setExcluded(input);
        case 'releases.checkDay': return releases.checkDay(true) ?? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '作品发售服务已关闭。' } };
        case 'services.list': return store.services.list(input);
        case 'services.get': return store.services.get(input);
        case 'services.create': return store.services.create(input);
        case 'services.update': return store.services.update(input);
        case 'services.delete': return store.services.delete(input);
        case 'services.reorder': return store.services.reorder(input);
        case 'services.prepareRun': return store.services.prepareRun(input);
        case 'services.recordRun': return store.services.recordRun(input);
        case 'services.deleteRun': return store.services.deleteRun(input);
        case 'services.listAutoStart': return store.services.listAutoStart();
        case 'services.listRuns': return store.services.listRuns(input);
        case 'env.registerFile': return env.registerFile(input);
        case 'env.getTarget': return env.getTarget(input);
        case 'env.listTargets': return env.listTargets(input);
        case 'env.listPresets': return env.listPresets(input);
        case 'env.savePreset': return env.savePreset(input);
        case 'env.deletePreset': return env.deletePreset(input);
        case 'env.listConfigs': return env.listConfigs(input);
        case 'env.createConfig': return env.createConfig(input);
        case 'env.updateConfig': return env.updateConfig(input);
        case 'env.deleteConfig': return env.deleteConfig(input);
        case 'env.getPreferences': return env.getPreferences();
        case 'env.setPreferences': return env.setPreferences(input);
        case 'env.observe': return env.observe(input);
        case 'env.refresh': return env.refresh();
        case 'env.prepareApply': return env.prepareApply(input);
        case 'env.prepareRestore': return env.prepareRestore(input);
        case 'env.commit': return env.commit(input);
        case 'env.getOperation': return env.getOperation(input);
        case 'env.importObserved': return env.importObserved(input);
        case 'env.ignoreObserved': return env.ignoreObserved(input);
        case 'holidays.query': return store.holidays.query(input);
        case 'holidays.refresh': return holidays.refresh(input);
        case 'schedule.calendar': return store.schedule.calendar(input);
        case 'todayOrdering.reorder': return store.todayOrdering.reorder(input);
        case 'schedule.today': return store.schedule.today(input);
        case 'calendarEvents.create': return calendar.create(input);
        case 'calendarEvents.get': return calendar.get(input);
        case 'calendarEvents.list': return calendar.list(input);
        case 'calendarEvents.update': return calendar.update(input);
        case 'calendarEvents.delete': return calendar.delete(input);
        case 'calendarEvents.importFile': return calendar.importFile(input);
        case 'calendarEvents.resolveFile': return calendar.resolveFile(input);

        case 'projectContent.getNote': return content.getNote(input);
        case 'projectContent.saveNote': return content.saveNote(input);
        case 'projectContent.createDocument': return content.createDocument(input);
        case 'projectContent.listDocumentVersions': return content.listDocumentVersions(input);
        case 'projectContent.getDocumentVersion': return content.getDocumentVersion(input);
        case 'projectContent.restoreDocumentVersion': return content.restoreDocumentVersion(input);
        case 'projectContent.getDocument': return content.getDocument(input);
        case 'projectContent.listDocuments': return content.listDocuments(input);
        case 'projectContent.updateDocument': return content.updateDocument(input);
        case 'projectContent.deleteDocument': return content.deleteDocument(input);
        case 'projectContent.importFile': return content.importFile(input);
        case 'projectContent.resolveFile': return content.resolveFile(input);
        case 'milestones.create': return store.milestones.create(input);
        case 'milestones.get': return store.milestones.get(input);
        case 'milestones.list': return store.milestones.list(input);
        case 'milestones.update': return store.milestones.update(input);
        case 'milestones.setTasks': return store.milestones.setTasks(input);
        case 'milestones.setAchieved': return store.milestones.setAchieved(input);
        case 'milestones.delete': return store.milestones.delete(input);
        case 'projects.getOverview': return store.getProjectOverview(input);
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
        case 'projects.getLinks': return store.readProjectLinks(input);
        case 'projects.setLinks': return store.storeProjectLinks(input);
        case 'projects.readDirectory': return store.readProjectDirectory(input);
        case 'projects.storeDirectory': return store.storeProjectDirectory(input);
        case 'taskLists.create': return store.createList(input);
        case 'taskLists.get': return store.getList(input);
        case 'taskLists.list': return store.listLists(input);
        case 'taskLists.update': return store.updateList(input);
        case 'taskLists.delete': return store.deleteList(input);
      }
    })();
    void Promise.resolve(result).then((reply) => { if (!closing) port.postMessage({ kind: 'response', requestId, result: reply }); })
      .catch((error) => { console.error('Task request failed:', error); port.postMessage({ kind: 'failed' }); port.close(); });
  });
  port.postMessage({ kind: 'ready', info: { databasePath, schemaVersion: store.schemaVersion,
    sqliteVersion: store.sqliteVersion, threadId, journalMode: 'wal' } });
  releases.start();
  void holidays.refreshDue(new Date().getFullYear()).catch((error) => { console.error('Holiday startup refresh failed:', error); });
} catch (error) {
  console.error('Task core initialization failed:', error);
  port.postMessage({ kind: 'failed' });
  port.close();
}

})();
