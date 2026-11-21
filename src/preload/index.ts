import { lanWebChannel } from '../contracts/lan-web';
import { sharedClipboardChannel, sharedClipboardChanged } from '../contracts/shared-clipboard';
import { pinboardChannels, wallContentChanged } from '../contracts/pinboard';
import { createTodayOrderingClient } from '../client/today-ordering-client';
import { createEnvClient } from '../client/env-client';
import { createServicesClient } from '../client/services-client';
import { releasesChannels, RELEASES_CHANGED_CHANNEL } from '../contracts/releases-wire';
import { createReleasesClient } from '../client/releases-client';
import { createGitClient } from '../client/git-client';
import { gitChannels, GIT_CHANGED_CHANNEL } from '../contracts/git-wire';
import { servicesChannels, SERVICES_CHANGED_CHANNEL, SERVICES_LOG_CHANNEL } from '../contracts/services-wire';
import { envChannels, ENV_CHANGED_CHANNEL } from '../contracts/env-wire';
import { createEnvAppliedClient } from '../client/env-applied-client';
import { ENV_APPLIED_CHANNEL } from '../contracts/env-applied';
import { todayOrderingChannels } from '../contracts/today-ordering-wire';
import { contextBridge, ipcRenderer } from 'electron';
import { createProjectContentClient } from '../client/project-content-client';
import { createMilestonesClient } from '../client/milestones-client';
import { createCalendarEventsClient } from '../client/calendar-events-client';
import { createScheduleClient } from '../client/schedule-client';
import { createHolidaysClient } from '../client/holidays-client';
import { holidayChannels } from '../contracts/holidays-wire';
import { scheduleChannels } from '../contracts/schedule-wire';
import { calendarEventsChannels } from '../contracts/calendar-events-wire';
import { projectContentChannels } from '../contracts/project-content-wire';
import { milestoneChannels } from '../contracts/milestones-wire';
import { createTaskNotesClient } from '../client/task-notes-client';
import { taskNotesChannels } from '../contracts/task-notes-wire';
import { createTasksClient } from '../client/tasks-client';
import { taskChannels, taskCoreInfoSchema, unavailable } from '../contracts/task-wire';
import { resultSchema } from '../contracts/result';
import type { ReiPanelBridge } from '../contracts/desktop';
import { taskSmokeChannels } from '../contracts/task-smoke';
import { createOrganizationClients } from '../client/organization-client';
import { organizationChannels } from '../contracts/organization-wire';
import { createProjectDirectoryClient } from '../client/project-directory-client';
import { projectDirectoryChannels } from '../contracts/project-directory-wire';
import { createDockClient } from '../client/dock-client';
import { createDashboardClient } from '../client/dashboard-client';
import { dashboardChannels } from '../contracts/dashboard-wire';
import { createDockerClient } from '../client/docker-client';
import { dockerChannels } from '../contracts/docker-wire';
import { createLocalToolsClient } from '../client/local-tools-client';
import { localToolsChannels } from '../contracts/local-tools-wire';
import { createDidaImportClient } from '../client/dida-import-client';
import { didaImportChannels } from '../contracts/dida-import-wire';
import { dockChannels, DOCK_CHANGED_CHANNEL, DOCK_NAVIGATE_CHANNEL } from '../contracts/dock-wire';
import { DOCK_WINDOW_ARGUMENT } from '../contracts/dock';

function onChanged(channel: string, listener: (payload: unknown) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
}

const tasks = createTasksClient({
  invoke: (operation, input) => ipcRenderer.invoke(taskChannels[operation], input),
  onChanged: (listener) => onChanged(taskChannels.changed, listener),
});
const infoSchema = resultSchema(taskCoreInfoSchema);
const organization = createOrganizationClients({
  invoke: (operation, input) => ipcRenderer.invoke(organizationChannels[operation], input),
  onChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(organizationChannels.projectChanged, handler);
    ipcRenderer.on(organizationChannels.listChanged, handler);
    return () => { ipcRenderer.removeListener(organizationChannels.projectChanged, handler);
      ipcRenderer.removeListener(organizationChannels.listChanged, handler); };
  },
});
const bridge: Extract<ReiPanelBridge, { mode: 'tasks' }> = {
  mode: 'tasks', tasks, ...organization,
  lanWeb: {
    access: () => ipcRenderer.invoke(lanWebChannel, 'access'),
    open: () => ipcRenderer.invoke(lanWebChannel, 'open'),
    requireCode: enabled => ipcRenderer.invoke(lanWebChannel, 'requireCode', enabled),
  },
  sharedClipboard: {
    state: () => ipcRenderer.invoke(sharedClipboardChannel,'state'),
    list: query => ipcRenderer.invoke(sharedClipboardChannel,'list',query),
    setAuto: enabled => ipcRenderer.invoke(sharedClipboardChannel,'setAuto',enabled),
    send: () => ipcRenderer.invoke(sharedClipboardChannel,'send'),
    restore: id => ipcRenderer.invoke(sharedClipboardChannel,'restore',id),
    remove: id => ipcRenderer.invoke(sharedClipboardChannel,'remove',id),
    clear: () => ipcRenderer.invoke(sharedClipboardChannel,'clear'),
    subscribe: listener => onChanged(sharedClipboardChanged,listener),
  },
  pinboard: {
    subscribe: listener => {
      const notify = (_event: Electron.IpcRendererEvent, id: number) => listener(id);
      ipcRenderer.on(wallContentChanged, notify);
      return () => { ipcRenderer.removeListener(wallContentChanged, notify); };
    },
    addCollage: (wall, value) => ipcRenderer.invoke(pinboardChannels.addCollage, wall, value),
    editFilm: (id, film) => ipcRenderer.invoke(pinboardChannels.editFilm, id, film),
    setPocket: (id, pocketId) => ipcRenderer.invoke(pinboardChannels.setPocket, id, pocketId),
    addCutout: (wall, data) => ipcRenderer.invoke(pinboardChannels.addCutout, wall, data),
    cutouts: () => ipcRenderer.invoke(pinboardChannels.cutouts),
    originalPhoto: id => ipcRenderer.invoke(pinboardChannels.originalPhoto, id),
    rememberTasks: (id, tasks) => ipcRenderer.invoke(pinboardChannels.rememberTasks, id, tasks),
    clearRows: (id, rows) => ipcRenderer.invoke(pinboardChannels.clearRows, id, rows),
    links: id => ipcRenderer.invoke(pinboardChannels.links, id),
    connect: link => ipcRenderer.invoke(pinboardChannels.connect, link),
    disconnect: link => ipcRenderer.invoke(pinboardChannels.disconnect, link),
    exportView: rect => ipcRenderer.invoke(pinboardChannels.exportView, rect),
    addMark: (wallId, mark) => ipcRenderer.invoke(pinboardChannels.addMark, wallId, mark),
    updateMark: (id, mark) => ipcRenderer.invoke(pinboardChannels.updateMark, id, mark),
    setStationery: (id, style) => ipcRenderer.invoke(pinboardChannels.setStationery, id, style),
    setPhotoStamp: (id, stamp) => ipcRenderer.invoke(pinboardChannels.setPhotoStamp, id, stamp),
    addSticker: (wallId, png) => ipcRenderer.invoke(pinboardChannels.addSticker, wallId, png),
    walls: () => ipcRenderer.invoke(pinboardChannels.walls),
    background: id => ipcRenderer.invoke(pinboardChannels.background, id),
    setBackground: (id, value) => ipcRenderer.invoke(pinboardChannels.setBackground, id, value),
    createWall: name => ipcRenderer.invoke(pinboardChannels.createWall, name),
    list: (wallId = 1) => ipcRenderer.invoke(pinboardChannels.list, wallId),
    addText: (text, wallId = 1) => ipcRenderer.invoke(pinboardChannels.addText, text, wallId),
    paste: (wallId = 1) => ipcRenderer.invoke(pinboardChannels.paste, wallId),
    addPanel: (wallId, panel) => ipcRenderer.invoke(pinboardChannels.addPanel, wallId, panel),
    updatePanel: (id, panel) => ipcRenderer.invoke(pinboardChannels.updatePanel, id, panel),
    setLock: (id, position) => ipcRenderer.invoke(pinboardChannels.setLock, id, position),
    setTextFont: (id, font) => ipcRenderer.invoke(pinboardChannels.setTextFont, id, font),
    resizeTaskPanel: (id, rect) => ipcRenderer.invoke(pinboardChannels.resizeTaskPanel, id, rect),
    resizeText: (id, rect) => ipcRenderer.invoke(pinboardChannels.resizeText, id, rect),
    setScalePercent: (id, percent) => ipcRenderer.invoke(pinboardChannels.setScalePercent, id, percent),
    setAngle: (id, angle) => ipcRenderer.invoke(pinboardChannels.setAngle, id, angle),
    setPhotoStyle: (id, style) => ipcRenderer.invoke(pinboardChannels.setPhotoStyle, id, style),
    move: (id, position) => ipcRenderer.invoke(pinboardChannels.move, id, position.x, position.y),
    copy: id => ipcRenderer.invoke(pinboardChannels.copy, id),
    remove: id => ipcRenderer.invoke(pinboardChannels.remove, id),
  },
  windowKind: process.argv.includes(DOCK_WINDOW_ARGUMENT) ? 'dock' : 'main',
  dock: createDockClient({ invoke: (operation, input) => ipcRenderer.invoke(dockChannels[operation], input),
    onChanged: listener => onChanged(DOCK_CHANGED_CHANNEL, listener), onNavigate: listener => onChanged(DOCK_NAVIGATE_CHANNEL, listener) }),
  dashboard: createDashboardClient({ invoke: (operation, input) => ipcRenderer.invoke(dashboardChannels[operation], input) }),
  docker: createDockerClient({ invoke: (operation, input) => ipcRenderer.invoke(dockerChannels[operation], input) }),
  localTools: createLocalToolsClient({ invoke: (operation, input) => ipcRenderer.invoke(localToolsChannels[operation], input) }),
  didaImport: createDidaImportClient({ invoke: (operation, input) => ipcRenderer.invoke(didaImportChannels[operation], input) }),
  projectDirectory: createProjectDirectoryClient({ invoke: (operation, input) => ipcRenderer.invoke(projectDirectoryChannels[operation], input) }),
  git: createGitClient({ invoke: (operation, input) => ipcRenderer.invoke(gitChannels[operation], input),
    onChanged: listener => onChanged(GIT_CHANGED_CHANNEL, listener) }),
  releases: createReleasesClient({ invoke: (operation, input) => ipcRenderer.invoke(releasesChannels[operation], input),
    onChanged: listener => onChanged(RELEASES_CHANGED_CHANNEL, listener) }),
  services: createServicesClient({ invoke: (operation, input) => ipcRenderer.invoke(servicesChannels[operation], input),
    onChanged: listener => onChanged(SERVICES_CHANGED_CHANNEL, listener), onLog: listener => onChanged(SERVICES_LOG_CHANNEL, listener) }),
  env: createEnvClient({ invoke: (operation, input) => ipcRenderer.invoke(envChannels[operation], input),
    onChanged: listener => onChanged(ENV_CHANGED_CHANNEL, listener) }),
  envApplied: createEnvAppliedClient(input => ipcRenderer.invoke(ENV_APPLIED_CHANNEL, input)),
  todayOrdering: createTodayOrderingClient({ invoke: (operation, input) => ipcRenderer.invoke(todayOrderingChannels[operation], input) }),
  holidays: createHolidaysClient({
    invoke: (operation, input) => ipcRenderer.invoke(holidayChannels[operation], input),
    onChanged: (listener) => onChanged(holidayChannels.changed, listener),
  }),
  schedule: createScheduleClient({
    invoke: (operation, input) => ipcRenderer.invoke(scheduleChannels[operation], input),
    onChanged: (listener) => {
      const unsubscribe = [taskChannels.changed, organizationChannels.projectChanged,
        calendarEventsChannels.changed, milestoneChannels.changed, holidayChannels.changed, todayOrderingChannels.changed, RELEASES_CHANGED_CHANNEL].map((channel) => onChanged(channel, listener));
      return () => { unsubscribe.forEach((off) => off()); };
    },
  }),
  calendarEvents: createCalendarEventsClient({
    invoke: (operation, input) => ipcRenderer.invoke(calendarEventsChannels[operation], input),
    onChanged: (listener) => onChanged(calendarEventsChannels.changed, listener),
  }),
  projectContent: createProjectContentClient({
    invoke: (operation, input) => ipcRenderer.invoke(projectContentChannels[operation], input),
    onChanged: (listener) => onChanged(projectContentChannels.changed, listener),
  }),
  milestones: createMilestonesClient({
    invoke: (operation, input) => ipcRenderer.invoke(milestoneChannels[operation], input),
    onChanged: (listener) => onChanged(milestoneChannels.changed, listener),
  }),
  taskNotes: createTaskNotesClient((operation, input) => ipcRenderer.invoke(taskNotesChannels[operation], input)),
  core: { info: async () => {
    try {
      const parsed = infoSchema.safeParse(await ipcRenderer.invoke(taskChannels.info));
      return parsed.success ? parsed.data : unavailable();
    } catch { return unavailable(); }
  } },
};
const run = process.argv.includes('--reipanel-test-run=1') ? 1 : process.argv.includes('--reipanel-test-run=2') ? 2 : undefined;
if (run) bridge.testing = {
  envAction: action => ipcRenderer.invoke(taskSmokeChannels.envAction, action),
  run, role: process.argv.includes('--reipanel-test-role=observer') ? 'observer' : 'driver',
  observerReady: (phase = 'tasks') => ipcRenderer.invoke(taskSmokeChannels.observerReady, phase),
  waitForObserver: (phase = 'tasks') => ipcRenderer.invoke(taskSmokeChannels.waitForObserver, phase),
  report: (report) => ipcRenderer.invoke(taskSmokeChannels.report, report),
};
contextBridge.exposeInMainWorld('reiPanel', bridge);
