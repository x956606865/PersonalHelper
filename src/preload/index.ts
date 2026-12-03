import type {HttpClient} from '../contracts/http-client';
import {defaultHttpProjectId} from '../contracts/http-project';
import type { ApprovalReminderEvent, TerminalBlockTarget, TerminalClient, TerminalEvent, TerminalReloadRequest } from '../contracts/terminal';
import { collectShelfFile } from './shelf-file';
import { createPinboardClient } from '../client/pinboard-client';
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
import { contextBridge, ipcRenderer, webUtils } from 'electron';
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
import { createTablesClient } from '../client/tables-client';
import { tablesChannels, TABLES_CHANGED_CHANNEL } from '../contracts/tables-wire';
import { createProjectGroupsClient } from '../client/project-groups-client';
import { projectGroupsChannels, PROJECT_GROUPS_CHANGED_CHANNEL } from '../contracts/project-groups-wire';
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

ipcRenderer.on('quit:confirm', (_event, detail: string) => {
  const prompt = document.querySelector<HTMLDialogElement>('#quit-confirm');
  if (!prompt) { ipcRenderer.send('quit:answer', false); return; }
  const answer = (stop: boolean) => {
    window.removeEventListener('keydown', key, true);
    prompt.close();
    ipcRenderer.send('quit:answer', stop);
  };
  const key = (event: KeyboardEvent) => {
    event.stopImmediatePropagation();
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      answer(false);
    }
  };
  prompt.querySelector('#quit-detail')!.textContent = detail;
  prompt.querySelector<HTMLButtonElement>('#quit-cancel')!.onclick = () => answer(false);
  prompt.querySelector<HTMLButtonElement>('#quit-stop')!.onclick = () => answer(true);
  prompt.oncancel = event => { event.preventDefault(); answer(false); };
  window.addEventListener('keydown', key, true);
  prompt.showModal();
});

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
// The reply port belongs to a single request. A busy pane has no docked zsh reader.
type HistoryReader=Parameters<TerminalClient['onReadHistory']>[1];
const historyReaders=new Map<string,HistoryReader>();
ipcRenderer.on('terminal:read-history',(event,[pane,cwd,q]:[string,string,Parameters<HistoryReader>[1]])=>{
  const port=event.ports[0];
  if (!port) return;
  try { port.postMessage(historyReaders.get(pane)?.(cwd,q)??null); }
  catch { port.postMessage(null); } finally { port.close(); }
});
const jobReaders = new Map<string, () => Promise<string | null>>();
ipcRenderer.on('terminal:read-jobs', async (event, pane:string) => {
  const port = event.ports[0];
  if (!port) return;
  try { port.postMessage(await jobReaders.get(pane)?.() ?? null); }
  catch { port.postMessage(null); }
  finally { port.close(); }
});
const terminal: TerminalClient | undefined = process.platform === 'darwin' && !process.argv.includes(DOCK_WINDOW_ARGUMENT) ? {
  pathForFile: file => webUtils.getPathForFile(file),
  onReadHistory:(pane,read)=>{historyReaders.set(pane,read);return ()=>{historyReaders.delete(pane);};},
  onReadJobs: (pane,read) => {
    jobReaders.set(pane,read);
    return () => { jobReaders.delete(pane); };
  },
  backgroundSnapshot:id=>ipcRenderer.invoke('terminal:background-list',id),
  startBackground:(pane,cwd,command)=>ipcRenderer.invoke('terminal:background-start',pane,cwd,command),
  startBackgroundBatch:(name,targets,command)=>ipcRenderer.invoke('terminal:background-batch',name,targets,command),
  retryBackground:id=>ipcRenderer.invoke('terminal:background-retry',id),
  stopBackground:id=>ipcRenderer.invoke('terminal:background-stop',id),
  sshTunnels:(pane,request)=>ipcRenderer.invoke('terminal:ssh-tunnels',pane,request),
  readRemoteLog:(pane,cwd,name,token,follow)=>ipcRenderer.invoke('terminal:remote-log',pane,cwd,name,token,follow),
  stopRemoteLog:(pane,token)=>ipcRenderer.invoke('terminal:remote-log-stop',pane,token),
  onRemoteLog:(token,listener)=>onChanged('terminal:remote-log-data',payload=>{
    const chunk=payload as import('../contracts/terminal').RemoteLogChunk;
    if(chunk.token===token)listener(chunk);
  }),
  readRemoteText:(pane,cwd,name)=>ipcRenderer.invoke('terminal:remote-text',pane,cwd,name),
  saveRemoteText:(pane,cwd,name,revision,text)=>ipcRenderer.invoke('terminal:remote-text-save',pane,cwd,name,revision,text),
  listRemoteEntries:(pane,cwd)=>ipcRenderer.invoke('terminal:remote-entries',pane,cwd),
  listRemoteFiles:(pane,cwd)=>ipcRenderer.invoke('terminal:remote-files',pane,cwd),
  chooseUploadFiles:(pane,cwd)=>ipcRenderer.invoke('terminal:upload-choose',pane,cwd),
  selectDroppedUploads:(pane,cwd,files)=>ipcRenderer.invoke('terminal:upload-drop',pane,cwd,Array.from(files,file=>webUtils.getPathForFile(file))),
  startFileTransfer:(pane,cwd,direction,ids)=>ipcRenderer.invoke('terminal:transfer-start',pane,cwd,direction,ids),
  setTransferCopyName:(scope,item,leaf)=>ipcRenderer.invoke('terminal:transfer-copy-name',scope,item,leaf),
  retryFileTransfer:(id,item)=>ipcRenderer.invoke('terminal:transfer-retry',id,item),
  chooseDownloadDirectory:(pane,cwd,name)=>ipcRenderer.invoke('terminal:download-folder-choose',pane,cwd,name),
  downloadFile:(pane,cwd,name)=>ipcRenderer.invoke('terminal:download',pane,cwd,name),
  processSample:(seconds,pane)=>ipcRenderer.invoke('terminal:processes',seconds,pane),
  performanceSample:(seconds,pane) => ipcRenderer.invoke('terminal:performance', seconds, pane),
  storeSshKeys:host=>ipcRenderer.invoke('terminal:ssh-store-keys',host),
  saveSshPassword:(host,password) => ipcRenderer.invoke('terminal:ssh-save-password',host,password),
  forgetSshPassword:id => ipcRenderer.invoke('terminal:ssh-forget-password',id),
  chooseSshFile:kind => ipcRenderer.invoke('terminal:ssh-choose-file',kind),
  createSsh:(id,cols,rows,host,cwd) => ipcRenderer.invoke('terminal:ssh',id,cols,rows,host,cwd),
  pm2Request:(...args)=>ipcRenderer.invoke('terminal:pm2',...args),
  gitRequest:(...args)=>ipcRenderer.invoke('terminal:git',...args),
  cronRequest:(pane,request)=>ipcRenderer.invoke('terminal:cron',pane,request),
  diskMounts:pane=>ipcRenderer.invoke('terminal:disk-mounts',pane),
  scanDisk:(pane,path)=>ipcRenderer.invoke('terminal:disk-scan',pane,path),
  cancelDisk:pane=>ipcRenderer.invoke('terminal:disk-cancel',pane),
  listListeningPorts:pane=>ipcRenderer.invoke('terminal:listening-ports',pane),
  changeSystemService:(...args)=>ipcRenderer.invoke('terminal:service-action',...args),
  listSystemServices:pane=>ipcRenderer.invoke('terminal:system-services',pane),
  trustServiceJournal:(pane,revision)=>ipcRenderer.invoke('terminal:service-journal-trust',pane,revision),
  readServiceJournal:(pane,unit)=>ipcRenderer.invoke('terminal:service-journal',pane,unit),
  firewallRequest:(...args)=>ipcRenderer.invoke('terminal:firewall',...args),
  nginxRequest:(...args)=>ipcRenderer.invoke('terminal:nginx',...args),
  nginxCertificate:(...args)=>ipcRenderer.invoke('terminal:nginx-certificate',...args),
  nginxCertificateInTerminal:(...args)=>ipcRenderer.invoke('terminal:nginx-certificate-run',...args),
  nginxApplyInTerminal:(...args)=>ipcRenderer.invoke('terminal:nginx-apply',...args),
  openDocker:(pane,cwd,context)=>ipcRenderer.invoke('terminal:docker-open',pane,cwd,context),
  dockerRequest:(...args)=>ipcRenderer.invoke('terminal:docker-request',...args),
  dockerShell:(...args)=>ipcRenderer.invoke('terminal:docker-shell',...args),
  agentTools:(id,cwd)=>ipcRenderer.invoke('terminal:agent-tools',id,cwd),
  installAgentTool:(pane,session,tool,command,cols,rows)=>ipcRenderer.invoke('terminal:install-agent-tool',pane,session,tool,command,cols,rows),
  workingDirectory: id => ipcRenderer.invoke('terminal:working-directory', id),
  chooseDirectory: id => ipcRenderer.invoke('terminal:choose-directory', id),
  approvalVisibility:(ticket,tabTitle,viewing) => ipcRenderer.invoke('terminal:approval-visibility',ticket,tabTitle,viewing),
  onApprovalReminder:listener => onChanged('terminal:approval-reminder',payload => listener(payload as ApprovalReminderEvent)),
  reportCompletion: (notice, viewing) => ipcRenderer.invoke('terminal:completed', notice, viewing),
  onOpenBlock: listener => onChanged('terminal:open-block', payload => listener(payload as TerminalBlockTarget)),
  focusWindow: () => ipcRenderer.invoke('terminal:focus-window'),
  openDiagnostic: (cwd, location) => ipcRenderer.invoke('terminal:open-diagnostic', cwd, location),
  openWebLink: url => ipcRenderer.invoke('terminal:open-web-link', url),
  createForApproval:(ticket,id,cols,rows) => ipcRenderer.invoke('terminal:approved-pane',ticket,id,cols,rows),
  create: (id, cols, rows, directoryFrom, cwd) => ipcRenderer.invoke('terminal:create', id, cols, rows, directoryFrom, cwd),
  getWorkspace: () => ipcRenderer.invoke('terminal:get-workspace'),
  setWorkspace: workspace => ipcRenderer.invoke('terminal:set-workspace', workspace),
  write: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
  writeBinary: (id, data) => ipcRenderer.invoke('terminal:write-binary', id, data),
  resize: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
  close: id => ipcRenderer.invoke('terminal:close', id),
  setActive: active => ipcRenderer.invoke('terminal:active', active),
  onEvent: listener => onChanged('terminal:event', payload => listener(payload as TerminalEvent)),
  onReloadRequested: listener => onChanged('terminal:reload-requested', payload => listener(payload as TerminalReloadRequest)),
  confirmReload: force => ipcRenderer.invoke('terminal:confirm-reload', force),
} : undefined;

function createHttpClient(projectId:string):HttpClient{
  const invoke=(channel:string,...args:unknown[])=>ipcRenderer.invoke(channel,projectId,...args);
  return {browserLogin:(action,context)=>invoke('http:browser-login',action,context),importFilePath:file=>webUtils.getPathForFile(file),socket:action=>invoke('http:socket',action),
    onSocket:listener=>onChanged('http:socket-update:'+projectId,event=>listener(event as import('../contracts/http-websocket').SocketUpdate)),
    readWorkspace:()=>invoke('http:read-workspace'),writeWorkspace:edit=>invoke('http:write-workspace',edit),
    previewCookies:(environment,url)=>invoke('http:preview-cookies',environment,url),
    listCookies:environment=>invoke('http:cookies',environment),
    saveCookie:(environment,cookie,original)=>invoke('http:save-cookie',environment,cookie,original),
    removeCookie:(environment,key)=>invoke('http:remove-cookie',environment,key),
    copyResponseText:text=>invoke('http:copy-response-text',text),
    copyCurl:(draft,environment,files)=>invoke('http:copy-curl',draft,environment,files.map(file=>({path:webUtils.getPathForFile(file),type:file.type}))),
    deleteEnvironment:id=>invoke('http:delete-environment',id),
    listEnvironments:()=>invoke('http:environments'),saveEnvironment:entry=>invoke('http:save-environment',entry),
    markEnvironmentSecrets:(id,keys)=>invoke('http:mark-environment-secrets',id,keys),
    onKnowledgeChanged:listener=>onChanged('http:knowledge-changed:'+projectId, linksOnly=>listener(linksOnly===true)),
    listApiVersions:(id,before)=>invoke('http:api-versions',id,before),
    readApiVersion:(id,version)=>invoke('http:api-version',id,version),
    restoreApiVersion:(id,version,expected)=>invoke('http:restore-api-version',id,version,expected),
    linkedApis:documentId=>invoke('http:linked-apis',documentId),
    readLibraryFiles:()=>invoke('http:library-files'),
    loadImportDocument:url=>invoke('http:load-import-document',url),
    exportEnvironment:(env,keys)=>invoke('http:export-environment',env,keys),
    exportOpenApi:id=>invoke('http:export-openapi',id),
    exportFolder:id=>invoke('http:export-folder',id),
    projectPolicy:()=>invoke('http:project-policy'),saveProjectPolicy:change=>invoke('http:save-project-policy',change),
    projectQuery:()=>invoke('http:project-query'),saveProjectQuery:rows=>invoke('http:save-project-query',rows),
    listFolders:()=>invoke('http:folders'),createFolder:(parent,name)=>invoke('http:create-folder',parent,name),
    copyFolder:(id,name)=>invoke('http:copy-folder',id,name),
    updateFolder:(id,change)=>invoke('http:update-folder',id,change),
    deleteLibraryItems:target=>invoke('http:delete-library-items',target),
    undoLibraryDeletion:id=>invoke('http:undo-library-deletion',id),
    deleteRequest:id=>invoke('http:delete-request',id),
    renameRequest:(id,name)=>invoke('http:rename-request',id,name),
    moveRequest:(id,folder)=>invoke('http:move-request',id,folder),
    list:()=>invoke('http:list'),save:(entry,baseRoute)=>invoke('http:save',baseRoute?{entry,baseRoute}:entry),
    history:filter=>invoke('http:history',filter),historyDetail:id=>invoke('http:history-detail',id),
    cancel:id=>invoke('http:cancel',id),
    onReceiving:listener=>onChanged('http:receiving:'+projectId,update=>listener(update as import('../contracts/http-client').HttpReceiving)),
    send:(request,context,files=[])=>invoke('http:send',request,context,files.map(file=>({path:webUtils.getPathForFile(file),type:file.type})))};
}

const bridge: Extract<ReiPanelBridge, { mode: 'tasks' }> = {
  mode: 'tasks', ai: {
    request: action => ipcRenderer.invoke('ai:settings', action),
    onText: listener => {
      const handler = (_: Electron.IpcRendererEvent, delta: import('../contracts/ai').AiDelta) => listener(delta);
      ipcRenderer.on('ai:sample-text', handler);
      return () => ipcRenderer.removeListener('ai:sample-text', handler);
    },
  }, ...(terminal && { terminal, database:{onAccessChanged:handler=>onChanged('database:access-changed',id=>handler(typeof id==='string'?id:undefined)),request:request=>ipcRenderer.invoke('database:request',request),onDisconnect:handler=>onChanged('database:disconnect',session=>handler(session as string))} }),
  rss:{
    list:(id,unread,limit,options)=>ipcRenderer.invoke('rss:list',id,unread,limit,options??null),
    add:(url,meta)=>ipcRenderer.invoke('rss:add',url,meta??null),
    updateFeed:(id,meta)=>ipcRenderer.invoke('rss:update-feed',id,meta),
    renameFolder:(folder,nextFolder)=>ipcRenderer.invoke('rss:rename-folder',folder,nextFolder??null),
    refresh:id=>ipcRenderer.invoke('rss:refresh',id),
    refreshScope:scope=>ipcRenderer.invoke('rss:refresh-scope',scope??null),
    remove:id=>ipcRenderer.invoke('rss:remove',id),
    article:id=>ipcRenderer.invoke('rss:article',id),
    fetchFullArticle:id=>ipcRenderer.invoke('rss:fetch-full',id),
    markRead:(id,read)=>ipcRenderer.invoke('rss:read',id,read),
    markAllRead:scope=>ipcRenderer.invoke('rss:read-all',scope??null),
    setStarred:(id,starred)=>ipcRenderer.invoke('rss:star',id,starred),
    getSettings:()=>ipcRenderer.invoke('rss:get-settings'),
    setSettings:patch=>ipcRenderer.invoke('rss:set-settings',patch),
    getImageCacheStats:()=>ipcRenderer.invoke('rss:image-cache-stats'),
    clearImageCache:()=>ipcRenderer.invoke('rss:clear-image-cache'),
    importOpml:()=>ipcRenderer.invoke('rss:import-opml'),
    exportOpml:()=>ipcRenderer.invoke('rss:export-opml'),
    openOriginal:id=>ipcRenderer.invoke('rss:open',id),
    openLink:url=>ipcRenderer.invoke('rss:open-link',url),
    subscribe:listener=>onChanged('rss:changed',listener)
  },
  http:createHttpClient(defaultHttpProjectId),httpForProject:createHttpClient,
  shelf: {
    getEnabled: () => ipcRenderer.invoke('shelf:get-enabled'),
    setEnabled: enabled => ipcRenderer.invoke('shelf:set-enabled', enabled),
    onEnabledChanged: listener => onChanged('shelf:enabled-changed', listener),
    save: collectShelfFile,
    collectImage: url => ipcRenderer.invoke('shelf:image', url),
    drag: (id, mode = 'copy') => ipcRenderer.invoke('shelf:drag', id, mode),
    source: file => ipcRenderer.invoke('shelf:source', webUtils.getPathForFile(file)),
  },
  portableUpdate: {
    version: () => ipcRenderer.invoke('portable-update:version'),
    chooseFile: () => ipcRenderer.invoke('portable-update:choose'),
  },
  navigation: {
    getLayout: () => ipcRenderer.invoke('navigation:layout'),
    configure: change => ipcRenderer.invoke('navigation:configure', change),
    get: () => ipcRenderer.invoke('navigation:get'),
    set: (page, enabled) => ipcRenderer.invoke('navigation:set', page, enabled),
    subscribe: listener => onChanged('navigation:changed', listener),
  }, tasks, ...organization,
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
  pinboard: createPinboardClient((op,...args) => ipcRenderer.invoke(pinboardChannels[op],...args), listener => {
    const notify = (_event: Electron.IpcRendererEvent, id: number) => listener(id);
    ipcRenderer.on(wallContentChanged, notify);
    return () => { ipcRenderer.removeListener(wallContentChanged, notify); };
  }),
  windowKind: process.argv.includes(DOCK_WINDOW_ARGUMENT) ? 'dock' : 'main',
  dock: createDockClient({ invoke: (operation, input) => ipcRenderer.invoke(dockChannels[operation], input),
    onChanged: listener => onChanged(DOCK_CHANGED_CHANNEL, listener), onNavigate: listener => onChanged(DOCK_NAVIGATE_CHANNEL, listener) }),
  dashboard: createDashboardClient({ invoke: (operation, input) => ipcRenderer.invoke(dashboardChannels[operation], input) }),
  tables: createTablesClient({
    invoke: (operation, input) => ipcRenderer.invoke(tablesChannels[operation], input),
    onChanged: listener => onChanged(TABLES_CHANGED_CHANNEL, listener),
  }),
  projectGroups: createProjectGroupsClient({
    invoke: (operation, input) => ipcRenderer.invoke(projectGroupsChannels[operation], input),
    onChanged: listener => onChanged(PROJECT_GROUPS_CHANGED_CHANNEL, listener),
  }),
  docker: createDockerClient({ invoke: (operation, input) => ipcRenderer.invoke(dockerChannels[operation], input) }),
  localTools: createLocalToolsClient({ invoke: (operation, input) => ipcRenderer.invoke(localToolsChannels[operation], input) }),
  didaImport: createDidaImportClient({ invoke: (operation, input) => ipcRenderer.invoke(didaImportChannels[operation], input) }),
  projectAgent: {
    previewImport: id => ipcRenderer.invoke('project-agent:preview-import',id),
    applyImport: (id, entries) => ipcRenderer.invoke('project-agent:apply-import',id,entries),
    suggestImport: (id, rows) => ipcRenderer.invoke('project-agent:suggest-import',id,rows),
    setupClient: (id, input) => ipcRenderer.invoke('project-agent:setup-client',id,input),
    status: id => ipcRenderer.invoke('project-agent:status',id),
    enable: id => ipcRenderer.invoke('project-agent:enable',id),
    disable: id => ipcRenderer.invoke('project-agent:disable',id),
    copyConfig: id => ipcRenderer.invoke('project-agent:copy-config',id),
    preview: (id, options) => ipcRenderer.invoke('project-agent:preview',id,options),
    apply: (id, options, hash) => ipcRenderer.invoke('project-agent:apply',id,options,hash),
  },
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
