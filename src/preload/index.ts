import { contextBridge, ipcRenderer } from 'electron';
import { createProjectContentClient } from '../client/project-content-client';
import { createMilestonesClient } from '../client/milestones-client';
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

const tasks = createTasksClient({
  invoke: (operation, input) => ipcRenderer.invoke(taskChannels[operation], input),
  onChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(taskChannels.changed, handler);
    return () => { ipcRenderer.removeListener(taskChannels.changed, handler); };
  },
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
  projectContent: createProjectContentClient({
    invoke: (operation, input) => ipcRenderer.invoke(projectContentChannels[operation], input),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
      ipcRenderer.on(projectContentChannels.changed, handler);
      return () => { ipcRenderer.removeListener(projectContentChannels.changed, handler); };
    },
  }),
  milestones: createMilestonesClient({
    invoke: (operation, input) => ipcRenderer.invoke(milestoneChannels[operation], input),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
      ipcRenderer.on(milestoneChannels.changed, handler);
      return () => { ipcRenderer.removeListener(milestoneChannels.changed, handler); };
    },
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
  run, role: process.argv.includes('--reipanel-test-role=observer') ? 'observer' : 'driver',
  observerReady: (phase = 'tasks') => ipcRenderer.invoke(taskSmokeChannels.observerReady, phase),
  waitForObserver: (phase = 'tasks') => ipcRenderer.invoke(taskSmokeChannels.waitForObserver, phase),
  report: (report) => ipcRenderer.invoke(taskSmokeChannels.report, report),
};
contextBridge.exposeInMainWorld('reiPanel', bridge);
