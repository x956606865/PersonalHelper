import {classifyImport} from './project-knowledge-classification';
import {registerRss, type RssHost} from './rss';
import {registerHttpIpc} from './http-ipc';
import {registerProjectAgent} from './project-agent-ipc';
import {defaultHttpProjectId} from '../contracts/http-project';
import {DatabaseHost} from './database';
import { SshPasswords } from './ssh-password';
import { SshFileAccess } from './ssh-file-access';
import { sshFileKind,sshFileLabels,sshLabel,sshHostSchema, type SshHost } from '../contracts/ssh';
import { aiActionSchema } from '../contracts/ai';
import { AgentApprovalReminder } from './agent-approval-reminder';
import { AiSettingsHost } from './ai-settings';
import { openTerminalDiagnostic } from './terminal-diagnostic';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { portableLayout } from './portable-layout';
import { preparePortableUpdate } from './portable-update';
import { openNavigationSettings } from './navigation-settings';
import { boardArity, boardOperations, changesBoard, runBoardOperation } from './pinboard-operations';
import { lanWebChannel } from '../contracts/lan-web';
import { LanWeb } from './lan-web';
import { SharedClipboard } from './shared-clipboard';
import { sharedClipboardChannel, sharedClipboardChanged, validHistoryQuery } from '../contracts/shared-clipboard';
import { windowsRelease } from './windows-release';
import { exportPinboardView } from './pinboard-export';
import { Pinboard } from './pinboard';
import { inboxDestination, pinboardChannels, wallContentChanged } from '../contracts/pinboard';
import { todayOrderingChannels, todayOrderingOperationSchema } from '../contracts/today-ordering-wire';
import { PRODUCT_NAME } from '../contracts/product';
import { envChannels, envOperationNames, ENV_CHANGED_CHANNEL } from '../contracts/env-wire';
import {TransferJobs} from './terminal-transfer-jobs';
import {TransferSelections,type UploadEntry,type DownloadEntry,prepareDownloads,downloadFolderItem,prepareUploads,remoteEntries,uploadRemote,downloadRemote,readHostText,saveHostText} from './terminal-file-transfer';
import { refreshSeconds } from '../contracts/terminal-performance';
import { TerminalHost } from './terminal-host';
import { openTerminalWorkspace } from './terminal-workspace';
import { installMacMenu, reloadWindow, requestWindowReload } from './mac-menu';
import { confirmMacQuit } from './mac-quit-prompt';
import { completionText, longCommandMs, terminalFontShortcut, type DiagnosticLocation, type TerminalClient, type TerminalCompletionNotice } from '../contracts/terminal';
import { EnvHost } from './env-host';
import { EnvAppliedStore } from './env-applied-store';
import { ENV_APPLIED_CHANNEL, getEnvAppliedSchema } from '../contracts/env-applied';
import { envTargetSchema } from '../contracts/env';
import { resultSchema, success, validate } from '../contracts/result';
import { servicesChannels, servicesOperationNames, SERVICES_CHANGED_CHANNEL } from '../contracts/services-wire';
import { ServicesHost } from './services-host';
import { releasesChannels, releasesOperationNames, RELEASES_CHANGED_CHANNEL } from '../contracts/releases-wire';
import { gitChannels, gitOperationNames, GIT_CHANGED_CHANNEL } from '../contracts/git-wire';
import { GitHost } from './git-host';
import { isDirectory, ProjectDirectoryHost } from './project-directory-host';
import { projectDirectoryChannels, projectDirectoryOperationNames } from '../contracts/project-directory-wire';
import { readLoginEnvironment, resolveUserShell, shellEnvironment } from './service-shell';
import { randomUUID } from 'node:crypto';
import { describeOwned, QuitCoordinator, QUIT_STOP_DEADLINE_MS } from './quit-coordinator';
import { createTray } from './tray';
import { DockHost } from './dock-host';
import { DashboardHost } from './dashboard-host';
import { FileTablesStore } from './tables-store';
import { TablesHost } from './tables-host';
import { tablesChannels, tablesOperationNames, TABLES_CHANGED_CHANNEL } from '../contracts/tables-wire';
import { FileProjectGroupsStore } from './project-groups-store';
import { ProjectGroupsHost } from './project-groups-host';
import { projectGroupsChannels, projectGroupsOperationNames } from '../contracts/project-groups-wire';
import { DockerHost } from './docker-host';
import { LocalToolsHost } from './local-tools-host';
import { localToolsChannels, localToolsOperationNames } from '../contracts/local-tools-wire';
import { dockerChannels, dockerOperationNames } from '../contracts/docker-wire';
import { dashboardChannels, dashboardOperationNames } from '../contracts/dashboard-wire';
import { DidaImportHost } from './dida-import-host';
import { didaImportChannels, didaImportOperationNames } from '../contracts/dida-import-wire';
import type { ServiceDefinition } from '../contracts/services';
import { createDockWindow, followPrimaryDisplay } from './dock-window';
import { dockChannels, dockOperationNames, DOCK_NAVIGATE_CHANNEL } from '../contracts/dock-wire';
import type { Tray } from 'electron';
import { app, BrowserWindow, clipboard, dialog, Notification, MessageChannelMain, ipcMain, net, powerMonitor, protocol, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { ATTACHMENT_MAX_BYTES } from '../contracts/attachment-limit';
import { copyFile, mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DragShelf, readDraggedImage } from './drag-shelf';
import { TaskCore } from './task-core';
import { taskChannels, taskOperationSchema, unavailable } from '../contracts/task-wire';
import { taskSmokeChannels, taskSmokeReportSchema, taskSmokePhaseSchema, taskSmokeEnvActionSchema } from '../contracts/task-smoke';
import type { TaskSmokeReport } from '../contracts/task-smoke';
import { organizationChannels, organizationOperationSchema } from '../contracts/organization-wire';
import { milestoneChannels, milestoneOperationSchema } from '../contracts/milestones-wire';
import { projectContentChannels, projectContentOperationSchema } from '../contracts/project-content-wire';
import { calendarEventsChannels, calendarEventsOperationSchema } from '../contracts/calendar-events-wire';
import { scheduleChannels, scheduleOperationSchema } from '../contracts/schedule-wire';
import { holidayChannels, holidayOperationSchema } from '../contracts/holidays-wire';

import { ATTACHMENT_SCHEME, TaskNotesHost } from './task-notes-host';
import { NOTE_FIXTURE_PNG_BASE64 } from '../mocks/task-notes-fixtures';
import { taskNotesChannels, taskNotesOperationSchema } from '../contracts/task-notes-wire';

protocol.registerSchemesAsPrivileged([{ scheme: ATTACHMENT_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
// The display name only. The data directory below stays `reiPanel`, so renaming the product never moves anyone's data.
app.setName(PRODUCT_NAME);
const directoryArgument = process.argv.find((arg) => arg.startsWith('--core-user-data='));
const smokeArgument = process.argv.find((arg) => arg.startsWith('--task-smoke='));
const smokeRun = smokeArgument === '--task-smoke=1' ? 1 : smokeArgument === '--task-smoke=2' ? 2 : undefined;
const nativeEnvSelection = Boolean(smokeRun && process.argv.includes('--env-native-selection'));
if (smokeArgument && (!smokeRun || !directoryArgument)) throw new Error('Task smoke tests require run 1/2 and an explicit isolated data directory.');
const userData = directoryArgument ? directoryArgument.slice('--core-user-data='.length)
  : app.isPackaged ? path.join(app.getPath('appData'), 'reiPanel') : path.join(app.getAppPath(), '.local-data', 'development');
if (!path.isAbsolute(userData)) throw new Error('Core user data must be an absolute path.');
app.setPath('userData', userData);

const windows = new Map<BrowserWindow, 'driver' | 'observer' | 'dock' | 'shelf'>();
/** The dock shares `windows` for IPC trust and broadcasts, but must never be what "show reiPanel" brings up. */
const mainWindows = () => [...windows].filter(([window, role]) => (role === 'driver' || role === 'observer') && !window.isDestroyed()).map(([window]) => window);
const htmlPath = path.join(__dirname, '../renderer/index.html');
const trustedURL = pathToFileURL(htmlPath).href;
const shelfPath = path.join(__dirname, '../renderer/shelf.html');
const shelfURL = pathToFileURL(shelfPath).href;
let core: TaskCore | undefined;
let rssHost: RssHost | undefined;
let notesHost: TaskNotesHost | undefined;
let envHost: EnvHost | undefined;
let servicesHost: ServicesHost | undefined;
let gitHost: GitHost | undefined;
let projectAgent: ReturnType<typeof registerProjectAgent> | undefined;
let projectDirectoryHost: ProjectDirectoryHost | undefined;
let dockHost: DockHost | undefined;
let dockWindow: BrowserWindow | undefined;
let shelf: DragShelf | undefined;
let closing = false;
const pinboard = new Pinboard(path.join(userData, 'pinboard.sqlite'));
let web: LanWeb | undefined;
let sharedClipboard: SharedClipboard | undefined;
let exitCode = 0;
let loseNextEnvCommitReply = false;

function verifySender(event: IpcMainInvokeEvent, args: unknown[], count: number): BrowserWindow {
  const window = [...windows.keys()].find((candidate) => candidate.webContents === event.sender);
  if (closing || args.length !== count || !window || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame?.url !== (windows.get(window) === 'shelf' ? shelfURL : trustedURL)) throw new Error('Invalid core request.');
  return window;
}

const terminalNotices = new Map<Notification, number>();
const terminalActive = new Set<number>();
const terminals = process.platform === 'darwin' ? new TerminalHost((owner, event) => {
  const window = BrowserWindow.fromId(owner);
  if (window && !window.isDestroyed() && window.webContents.getURL() === trustedURL) {
    window.webContents.send('terminal:event', event);
  }
}) : undefined;

const transferJobs=new TransferJobs((owner,previous)=>terminals?.reconnectedTransfer(owner,previous));
const uploadSelections=new TransferSelections<UploadEntry>();
const downloadSelections=new TransferSelections<DownloadEntry>();
const sshFiles=new SshFileAccess(path.join(userData,'ssh-file-permissions'));
async function authorizeSshFiles(owner:number,host:SshHost):Promise<void> {
  if(host.jump)await authorizeSshFiles(owner,host.jump);
  return sshFiles.authorize(host,async files=>{
    const window=BrowserWindow.fromId(owner);
    if(!window || window.isDestroyed())return false;
    const detail=files.map(file=>sshFileLabels[file.kind]+' · '+file.path).join('\n');
    const note=files.some(file=>file.kind==='config')?'\n\nSSH 配置可以在本机运行命令。':'';
    const answer=await dialog.showMessageBox(window,{type:'question',message:'允许 SSH 使用这些本机文件？',
      detail:sshLabel(host)+'\n\n'+detail+note,buttons:['取消','允许并记住'],defaultId:0,cancelId:0});
    return answer.response===1 && !window.isDestroyed();
  });
}
async function storeSshKeys(owner:number,host:SshHost){
  if(host.auth?.method!=='key')return host;
  await authorizeSshFiles(owner,host);
  if(!host.auth.certificate){
    const companion=host.auth.identity+'-cert.pub';
    if(existsSync(companion)){
      const window=BrowserWindow.fromId(owner);
      if(!window || window.isDestroyed())throw new Error('窗口已关闭。');
      const choice=await dialog.showMessageBox(window,{type:'question',message:'一并保存同名的 OpenSSH 证书？',
        detail:sshLabel(host)+'\n\n'+companion,buttons:['仅保存私钥','保存私钥和证书'],defaultId:0,cancelId:0});
      if(window.isDestroyed())throw new Error('窗口已关闭。');
      if(choice.response===1){
        host={...host,auth:{...host.auth,certificate:companion}};
        await sshFiles.remember({kind:'certificate',path:companion});
      }
    }
  }
  return sshFiles.storeKeys(host);
}
const database=new DatabaseHost(userData,(owner,session)=>{
  const window=BrowserWindow.fromId(owner);
  if(window && !window.isDestroyed() && window.webContents.getURL()===trustedURL)window.webContents.send('database:disconnect',session);
},authorizeSshFiles,storeSshKeys,(requestOwner,requestId)=>{
  for(const window of mainWindows())if(window.webContents.getURL()===trustedURL)
    window.webContents.send('database:access-changed',window.id===requestOwner?requestId:undefined);
  syncDatabaseNotices();
},async id=>{
  const project=await core?.request('projects.get',{id});
  if(!project?.ok || !('name' in project.value))throw new Error('无法读取数据库连接的所属项目。');
  return String(project.value.name);
},id => projectDirectoryHost?.startingPoint(id) ?? Promise.resolve(undefined),()=>{
  for(const window of mainWindows())if(window.webContents.getURL()===trustedURL)window.webContents.send(TABLES_CHANGED_CHANNEL);
});
const databaseNotices=new Map<string,Notification>();
function syncDatabaseNotices(){
  const pending=database.pendingApprovals();
  const keys=new Set(pending.map(p=>p.id+'/'+p.revision));
  for(const [key,notice] of databaseNotices)if(!keys.has(key)){databaseNotices.delete(key);notice.close();}
  if(app.isActive() || !Notification.isSupported())return;
  for(const p of pending){
    const key=p.id+'/'+p.revision;
    const window=BrowserWindow.fromId(p.owner);
    if(databaseNotices.has(key) || !window || window.isDestroyed() || window.webContents.getURL()!==trustedURL)continue;
    const notice=new Notification({title:p.title,
      body:p.connection+' · '+p.database,actions:[{type:'button',text:'查看请求'}]});
    databaseNotices.set(key,notice);
    const reveal=()=>{
      if(databaseNotices.get(key)!==notice || window.isDestroyed() || window.webContents.getURL()!==trustedURL)return;
      if(window.isMinimized())window.restore();
      window.show();app.focus({steal:true});window.focus();
      window.webContents.send('database:access-changed',p.id);
    };
    notice.once('click',reveal);notice.once('action',reveal);notice.show();
  }
}
let terminalWorkspace: Awaited<ReturnType<typeof openTerminalWorkspace>> | undefined;
function registerTerminalIpc(host: TerminalHost, workspace: Awaited<ReturnType<typeof openTerminalWorkspace>>): void {
  function owner(event: IpcMainInvokeEvent, args: unknown[], arity: number): number {
    const window = verifySender(event, args, arity);
    if (!mainWindows().includes(window)) throw new Error('终端仅可在主窗口使用。');
    return window.id;
  }
  ipcMain.handle('database:request',(event,...args:[import('../contracts/database').DbRequest])=>database.request(owner(event,args,1),args[0]));
  ipcMain.handle('terminal:pm2',(e,...args:[string,import('../contracts/terminal-pm2').Pm2Request])=>host.pm2(owner(e,args,2),args[0]).request(args[1]));
  ipcMain.handle('terminal:git',(e,...args:[string,import('../contracts/terminal-git').TerminalGitRequest])=>host.git(owner(e,args,2),args[0]).request(args[1]));
  ipcMain.handle('terminal:cron',(e,...args:Parameters<TerminalClient['cronRequest']>)=>host.cron(owner(e,args,2),...args));
  ipcMain.handle('terminal:disk-mounts',(e,...args:[string])=>host.diskMounts(owner(e,args,1),...args));
  ipcMain.handle('terminal:disk-scan',(e,...args:[string,string])=>host.scanDisk(owner(e,args,2),...args));
  ipcMain.handle('terminal:disk-cancel',(e,...args:[string])=>host.cancelDisk(owner(e,args,1),...args));
  ipcMain.handle('terminal:listening-ports',(e,...args:[string])=>host.listeningPorts(owner(e,args,1),...args));
  ipcMain.handle('terminal:system-services',(e,...args:[string])=>host.systemServices(owner(e,args,1),...args));
  ipcMain.handle('terminal:service-action',(e,...args:Parameters<TerminalClient['changeSystemService']>)=>host.changeService(owner(e,args,args.length===4?4:3),...args));
  ipcMain.handle('terminal:service-journal',(e,...args:[string,string])=>host.serviceJournal(owner(e,args,2),args[0]).read(args[1]));
  ipcMain.handle('terminal:service-journal-trust',(e,...args:[string,string])=>host.serviceJournal(owner(e,args,2),args[0]).trust(args[1]));
  ipcMain.handle('terminal:firewall',(e,...args:Parameters<TerminalClient['firewallRequest']>)=>host.firewall(owner(e,args,args.length===3?3:2),...args));
  ipcMain.handle('terminal:nginx',(e,...args:Parameters<TerminalClient['nginxRequest']>)=>host.nginx(owner(e,args,args.length===3?3:2),args[0]).request(args[1],args[2]));
  ipcMain.handle('terminal:nginx-certificate',(e,...args:Parameters<TerminalClient['nginxCertificate']>)=>host.nginxCertificates(owner(e,args,2),args[0]).status(args[1]));
  ipcMain.handle('terminal:nginx-certificate-run',(e,...args:Parameters<TerminalClient['nginxCertificateInTerminal']>)=>host.nginxCertificateRun(owner(e,args,5),...args));
  ipcMain.handle('terminal:nginx-apply',(e,...args:Parameters<TerminalClient['nginxApplyInTerminal']>)=>host.nginxApply(owner(e,args,5),...args));
  ipcMain.handle('terminal:docker-open',(e,...args:[string,string|undefined,string|undefined])=>host.openDocker(owner(e,args,3),...args));
  ipcMain.handle('terminal:docker-request',(e,...args:[string,string,import('../contracts/terminal-docker').DockerRequest])=>host.dockerRequest(owner(e,args,3),...args));
  ipcMain.handle('terminal:docker-shell',(e,...args:[string,string,string,string,number,number,string|undefined])=>host.dockerShell(owner(e,args,7),...args));
  ipcMain.handle('terminal:performance', (event, ...args: [number, string | undefined]) => {
    const id = owner(event, args, 2);
    const [seconds, pane] = args;
    if (!refreshSeconds.some(value => value === seconds)) throw new Error('无效的刷新间隔。');
    return host.performance(id,pane,seconds);
  });
  ipcMain.handle('terminal:background-list',(e,...args:[string|undefined])=>{
    const id=owner(e,args,1),commands=host.backgroundSnapshot(id,args[0]),files=transferJobs.snapshot(id,args[0]);
    return {...commands,pending:files.pending,tasks:[...commands.tasks,...files.tasks].sort((a,b)=>b.started-a.started)};
  });
  ipcMain.handle('terminal:background-start',(e,...args:[string,string,string])=>host.startBackground(owner(e,args,3),...args));
  ipcMain.handle('terminal:background-batch',(e,...args:Parameters<TerminalClient['startBackgroundBatch']>)=>host.startBackgroundBatch(owner(e,args,3),...args));
  ipcMain.handle('terminal:background-retry',(e,...args:[string])=>host.retryBackground(owner(e,args,1),args[0]));
  ipcMain.handle('terminal:background-stop',(e,...args:[string])=>{
    const id=owner(e,args,1);
    return transferJobs.owns(id,args[0])?transferJobs.stop(id,args[0]):host.stopBackground(id,args[0]);
  });
  ipcMain.handle('terminal:ssh-tunnels',(event,...args:[string,import('../contracts/ssh-tunnel').TunnelRequest])=>
    host.remote(owner(event,args,2),args[0]).tunnelRequest(args[1]));
  ipcMain.handle('terminal:remote-log',(e,...args:Parameters<TerminalClient['readRemoteLog']>)=>{
    const id=owner(e,args,5);
    return host.readRemoteLog(id,...args,chunk=>{
      if(!e.sender.isDestroyed() && e.sender.getURL()===trustedURL)e.sender.send('terminal:remote-log-data',chunk);
    });
  });
  ipcMain.handle('terminal:remote-log-stop',(e,...args:[string,string])=>host.stopRemoteLog(owner(e,args,2),...args));
  ipcMain.handle('terminal:remote-text',(event,...args:Parameters<TerminalClient['readRemoteText']>)=>
    readHostText(host.remote(owner(event,args,3),args[0]),args[1],args[2]));
  ipcMain.handle('terminal:remote-text-save',(event,...args:Parameters<TerminalClient['saveRemoteText']>)=>
    saveHostText(host.remote(owner(event,args,5),args[0]),args[1],args[2],args[3],args[4]));
  ipcMain.handle('terminal:remote-entries',(event,...args:[string,string])=>{
    const remote=host.remote(owner(event,args,2),args[0]);
    return remoteEntries(remote,args[1]);
  });
  ipcMain.handle('terminal:remote-files',async(event,...args:[string,string])=>{
    const remote=host.remote(owner(event,args,2),args[0]);
    return (await remoteEntries(remote,args[1])).filter(entry=>entry.kind==='file').map(entry=>entry.name);
  });
  ipcMain.handle('terminal:upload-choose',async(event,...args:[string,string])=>{
    const id=owner(event,args,2),[pane,cwd]=args,window=BrowserWindow.fromId(id)!;
    host.remote(id,pane);
    const result=await dialog.showOpenDialog(window,{title:'选择要上传的文件',properties:['openFile','openDirectory','multiSelections']});
    if(result.canceled)return [];
    return uploadSelections.select(id,pane,cwd,await prepareUploads(host.remote(id,pane),cwd,result.filePaths));
  });
  ipcMain.handle('terminal:upload-drop',async(event,...args:[string,string,string[]])=>{
    const id=owner(event,args,3),[pane,cwd,files]=args;
    return uploadSelections.select(id,pane,cwd,await prepareUploads(host.remote(id,pane),cwd,files));
  });
  ipcMain.handle('terminal:transfer-start',(event,...args:Parameters<TerminalClient['startFileTransfer']>)=>{
    const id=owner(event,args,4),[pane,cwd,direction,ids]=args,remote=host.remote(id,pane);
    if(direction==='upload'){
      const items=uploadSelections.take(id,pane,cwd,ids);
      return transferJobs.start(id,remote,cwd,direction,items.map(entry=>({...entry,send:(connection,ctl,targetName)=>uploadRemote(connection,cwd,{...entry,targetName},ctl)})));
    }
    if(direction!=='download')throw new Error('无效的传输方向。');
    const items=downloadSelections.take(id,pane,cwd,ids);
    return transferJobs.start(id,remote,cwd,direction,items.map(entry=>({...entry,send:(connection,ctl,targetName)=>downloadFolderItem(connection,cwd,{...entry,targetName},ctl)})),items[0]!.destination);
  });
  ipcMain.handle('terminal:transfer-copy-name',(event,...args:Parameters<TerminalClient['setTransferCopyName']>)=>{
    const id=owner(event,args,3),[scope,item,leaf]=args;
    if('job' in scope)return transferJobs.setCopyName(id,scope.job,item,leaf);
    const selections=scope.direction==='upload'?uploadSelections:downloadSelections;
    return selections.setCopyName(id,scope.pane,scope.cwd,item,leaf,host.remote(id,scope.pane));
  });
  ipcMain.handle('terminal:transfer-retry',(event,...args:[string,string|undefined])=>transferJobs.retry(owner(event,args,2),...args));
  ipcMain.handle('terminal:download-folder-choose',async(event,...args:[string,string,string])=>{
    const id=owner(event,args,3),[pane,cwd,name]=args;
    host.remote(id,pane);
    const picked=await dialog.showOpenDialog(BrowserWindow.fromId(id)!,{title:'选择本机保存目录',properties:['openDirectory','createDirectory']});
    const destination=picked.filePaths[0];
    if(picked.canceled || !destination)return null;
    const entries=await prepareDownloads(host.remote(id,pane),cwd,name,destination);
    return {destination,paths:downloadSelections.select(id,pane,cwd,entries)};
  });
  ipcMain.handle('terminal:download',async(event,...args:[string,string,string])=>{
    const id=owner(event,args,3), [pane,cwd,name]=args;
    const remote=host.remote(id,pane);
    const picked=await dialog.showSaveDialog(BrowserWindow.fromId(id)!,{title:'下载远端文件',defaultPath:path.join(app.getPath('downloads'),path.basename(name))});
    if (picked.canceled || !picked.filePath) return null;
    const destination=picked.filePath;
    return transferJobs.start(id,remote,cwd,'download',[{id:randomUUID(),name,kind:'file',send:(connection,ctl)=>downloadRemote(connection,cwd,name,destination,ctl)}],destination);
  });
  ipcMain.handle('terminal:processes',(event,...args:[number,string|undefined])=>{
    const id=owner(event,args,2), [seconds,pane]=args;
    if (!refreshSeconds.some(value=>value===seconds)) throw new Error('无效的刷新间隔。');
    return host.processes(id,pane,seconds);
  });
  const passwords = new SshPasswords(path.join(userData,'ssh-credentials'));
  ipcMain.handle('terminal:ssh-store-keys',(e,...args:[SshHost])=>
    storeSshKeys(owner(e,args,1),sshHostSchema.parse(args[0])));
  ipcMain.handle('terminal:ssh-save-password',(e,...args:[SshHost,string]) => {
    owner(e,args,2); return passwords.save(...args);
  });
  ipcMain.handle('terminal:ssh-forget-password',(e,...args:[string]) => {
    owner(e,args,1); return passwords.forget(args[0]);
  });
  ipcMain.handle('terminal:ssh-choose-file',async (e,...args) => {
    const window = BrowserWindow.fromId(owner(e,args,1))!;
    const kind=sshFileKind.parse(args[0]);
    const result = await dialog.showOpenDialog(window,{title:'选择'+sshFileLabels[kind],defaultPath:path.join(app.getPath('home'),'.ssh'),
      properties:['openFile','showHiddenFiles','dontAddToRecent']});
    const selected=result.filePaths[0];
    if(result.canceled || !selected)return null;
    await sshFiles.remember({kind,path:selected});
    return selected;
  });
  ipcMain.handle('terminal:ssh',async (e,...args:[string,number,number,SshHost,string|undefined]) => {
    const windowId = owner(e,args,5);
    const [id,cols,rows,profile,cwd] = args;
    const target = sshHostSchema.parse(profile);
    await authorizeSshFiles(windowId,target);
    const password = target.auth?.method === 'password' ? await passwords.load(target,target.auth.credential) : undefined;
    const jumpPassword=target.jump?.auth?.method==='password' ? await passwords.load(target.jump,target.jump.auth.credential) : undefined;
    return host.createSsh(owner(e,args,5),id,cols,rows,target,cwd,password,jumpPassword);
  });
  ipcMain.handle('terminal:create', (e, ...args: [string, number, number, string | undefined, string | undefined]) => host.create(owner(e, args, 5), ...args));
  ipcMain.handle('terminal:get-workspace', (e, ...args) => { owner(e, args, 0); return workspace.get(); });
  ipcMain.handle('terminal:agent-tools',(e,...args:[string,string|undefined])=>host.agentTools(owner(e,args,2),...args));
  ipcMain.handle('terminal:install-agent-tool',(e,...args:Parameters<TerminalClient['installAgentTool']>)=>
    host.installAgentTool(owner(e,args,6),...args));
  ipcMain.handle('terminal:working-directory', (e, ...args: [string]) => {
    const directory = host.workingDirectory(owner(e, args, 1), args[0]);
    if (!directory) throw new Error('无法读取当前窗格的工作目录。');
    return directory;
  });
  ipcMain.handle('terminal:choose-directory', async (e, ...args: [string]) => {
    const windowId = owner(e, args, 1);
    const defaultPath = host.workingDirectory(windowId, args[0]);
    if (!defaultPath) throw new Error('无法读取当前窗格的工作目录。');
    const result = await dialog.showOpenDialog(BrowserWindow.fromId(windowId)!, {
      title: '选择工作目录', defaultPath, properties: ['openDirectory', 'dontAddToRecent'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('terminal:open-diagnostic', (e, ...args: [string, DiagnosticLocation]) => {
    owner(e, args, 2);
    return openTerminalDiagnostic(...args);
  });
  ipcMain.handle('terminal:open-web-link', (e, ...args: [unknown]) => {
    owner(e, args, 1);
    const [value] = args;
    const url = typeof value === 'string' ? URL.parse(value) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('终端仅支持打开 HTTP 和 HTTPS 网址。');
    return shell.openExternal(url.href);
  });
  ipcMain.handle('terminal:completed', (e, ...args: [TerminalCompletionNotice, boolean]) => {
    const id = owner(e, args, 2);
    const window = BrowserWindow.fromId(id)!;
    const [notice, viewing] = args;
    if (!notice || typeof viewing !== 'boolean' || typeof notice.paneId !== 'string' ||
        !Number.isSafeInteger(notice.blockId) || typeof notice.tabTitle !== 'string' ||
        !Number.isSafeInteger(notice.status) || !Number.isFinite(notice.elapsedMs)) throw new Error('终端完成事件无效。');
    if (notice.elapsedMs < longCommandMs) return 'quiet';
    if (app.isActive()) return window.isFocused() && viewing ? 'quiet' : 'workbench';

    const notification = new Notification(completionText(notice));
    terminalNotices.set(notification, id);
    const release = () => { terminalNotices.delete(notification); };
    notification.once('close', release);
    notification.once('failed', release);
    notification.once('click', () => {
      release();
      if (window.isDestroyed() || window.webContents.getURL() !== trustedURL) return;
      if (window.isMinimized()) window.restore();
      window.show();
      app.focus({ steal: true });
      window.focus();
      window.webContents.send('terminal:open-block', { paneId: notice.paneId, blockId: notice.blockId });
    });
    notification.show();
    return 'native';
  });
  ipcMain.handle('terminal:focus-window', (e, ...args) => {
    const window = BrowserWindow.fromId(owner(e, args, 0));
    if (window && !window.isFocused()) {
      app.focus({ steal: true });
      window.focus();
    }
  });
  ipcMain.handle('terminal:set-workspace', (e, ...args) => workspace.set(owner(e, args, 1), args[0]));
  ipcMain.handle('terminal:write', (e, ...args: [string, string]) => host.write(owner(e, args, 2), ...args));
  ipcMain.handle('terminal:write-binary', (e, ...args: [string, string]) => host.write(owner(e, args, 2), ...args, true));
  ipcMain.handle('terminal:resize', (e, ...args: [string, number, number]) => host.resize(owner(e, args, 3), ...args));
  ipcMain.handle('terminal:close', (e, ...args: [string]) => host.close(owner(e, args, 1), ...args));
  ipcMain.handle('terminal:confirm-reload', async (event, ...args: [boolean]) => {
    const id = owner(event, args, 1);
    if (typeof args[0] !== 'boolean') throw new Error('刷新方式无效。');
    await host.stopAll(id);
    const window = BrowserWindow.fromId(id);
    if (window) reloadWindow(window, args[0]);
  });
  ipcMain.handle('terminal:active', (e, ...args: [boolean]) => {
    const id = owner(e, args, 1);
    if (typeof args[0] !== 'boolean') throw new Error('终端状态无效。');
    if (args[0]) terminalActive.add(id);
    else terminalActive.delete(id);
  });
}

let activateUpdate: (() => void) | undefined;
let tray: Tray | undefined;
const quit = new QuitCoordinator({
  owned: async () => {
    const terminalSessions = [...terminals?.summary() ?? [],...transferJobs.summary()];
    if (!servicesHost) return terminalSessions;
    const names = new Map<string, string>();
    const owned = await servicesHost.ownedSummary();
    for (const { projectId } of owned) if (projectId && !names.has(projectId) && core) {
      const project = await core.request('projects.get', { id: projectId });
      names.set(projectId, project.ok && 'name' in project.value ? String(project.value.name) : '未知项目');
    }
    return owned.map(item => ({ projectName: item.projectId ? names.get(item.projectId) ?? '未知项目' : '后台服务', name: item.name, orphan: item.orphan })).concat(terminalSessions);
  },
  confirm: async owned => {
    const focused = BrowserWindow.getFocusedWindow();
    const available = mainWindows();
    const parent = (focused && available.includes(focused) ? focused : undefined) ?? available.find(window => window.isVisible())
      ?? (process.platform === 'darwin' ? available[0] : undefined);
    if (process.platform === 'darwin' && parent && parent.webContents.getURL() === trustedURL && !parent.webContents.isCrashed()) {
      return confirmMacQuit(parent, describeOwned(owned));
    }
    const options = { type: 'warning' as const, message: `仍有 ${owned.length} 个由 ${PRODUCT_NAME} 启动的进程在运行`,
      detail: `${describeOwned(owned)}\n\n退出前会停止这些进程。`, buttons: ['停止并退出', '取消'], defaultId: process.platform === 'darwin' ? 1 : 0, cancelId: 1 };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return response === 0;
  },
  setQuitting: quitting => { servicesHost?.setQuitting(quitting); terminals?.setQuitting(quitting); },
  stopAll: async deadlineMs => {
    if (terminals) await terminalWorkspace?.save(terminals).catch(error => console.error('Saving terminal layout failed:', error));
    await Promise.all([servicesHost?.runner.stopAll(deadlineMs),transferJobs.clear(),terminals?.stopAll()]);
  },
  close: async () => {
    closing = true;
    await projectAgent?.shutdown();
    await database.shutdownAccess();
    await Promise.all(mainWindows().map(window=>database.release(window.id)));
    shelf?.close();
    web?.close();
    pinboard.close();
    await sharedClipboard?.close();
    tray?.destroy();
    dockWindow?.destroy();
    if (notesHost) await notesHost.close();
    if (envHost) await envHost.close();
    servicesHost?.close();
    projectDirectoryHost?.close();
    // GIT-R14: no confirmation, but a running git command gets up to 10 s before the Worker closes.
    gitHost?.close();
    if (gitHost && !await gitHost.runner.drain(QUIT_STOP_DEADLINE_MS)) console.error('Git operations were still running at quit.');
    if (core && !await core.close()) exitCode = 1;
    rssHost?.close();
    return exitCode;
  },
  exit: code => {
    if (activateUpdate && code === 0) {
      try {
        activateUpdate();
        app.relaunch();
      } catch (error) {
        dialog.showErrorBox('离线更新未完成', String(error));
      }
    } else if (activateUpdate) {
      dialog.showErrorBox('离线更新未完成', '应用未能正常关闭，仍保留当前版本。');
    }
    app.exit(code);
  },
});
app.on('before-quit', (event) => {
  event.preventDefault();
  void quit.request();
});

function releaseWindow(window: BrowserWindow): void {
  const id = window.id;
  terminalActive.delete(id);
  void transferJobs.clear(id);
  uploadSelections.clear(id);
  downloadSelections.clear(id);
  for (const [notice, owner] of terminalNotices) {
    if (owner === id) { notice.close(); terminalNotices.delete(notice); }
  }
  database.release(id);
  void terminals?.stopAll(id);
  notesHost?.releaseWindow(id); rssHost?.releaseWindow(id); envHost?.releaseWindow(id); servicesHost?.releaseWindow(id); projectDirectoryHost?.releaseWindow(id); gitHost?.releaseWindow(id);
  windows.delete(window);
}

/** PROJECT-R36: the dock window exists exactly while some active project is pinned; never during smoke runs. */
function syncDockWindow(projectIds: string[]): void {
  if (smokeRun || closing) return;
  if (!projectIds.length) { dockWindow?.destroy(); return; }
  if (dockWindow) return;
  const window = createDockWindow({ preload: path.join(__dirname, '../preload/index.cjs'), trustedURL });
  dockWindow = window;
  windows.set(window, 'dock');
  // Closing the main window quits (PLATFORM-R9); the dock only goes away by unpinning or with the app.
  window.on('close', (event) => { if (!closing) event.preventDefault(); });
  window.on('closed', () => { releaseWindow(window); if (dockWindow === window) dockWindow = undefined; });
  window.webContents.on('render-process-gone', (_event, details) => { console.error('Dock renderer stopped:', details.reason); window.destroy(); });
  void window.loadFile(htmlPath).catch(error => console.error('Dock failed to load:', error));
}

async function createWindow(role: 'driver' | 'observer'): Promise<void> {
  const window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 960, minHeight: 600, title: PRODUCT_NAME,
    show: !smokeRun || (nativeEnvSelection && role === 'driver'), backgroundColor: '#fcfcfc',
    webPreferences: {
      devTools: !windowsRelease,
      preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true,
      additionalArguments: smokeRun ? [`--reipanel-test-run=${smokeRun}`, `--reipanel-test-role=${role}`] : [],
    },
  });
  windows.set(window, role);
  if (terminals) window.webContents.on('before-input-event', (event, input) => {
    if (input.meta && !input.alt && !input.control && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      if (input.type === 'keyDown' && !input.isAutoRepeat) requestWindowReload(window, terminals, input.shift);
      return;
    }
    const terminalShortcut = terminalActive.has(window.id) && input.meta && !input.alt && !input.control
      && ((!input.shift && input.key.toLowerCase() === 'w') || !!terminalFontShortcut(input.key, input.shift));
    window.webContents.setIgnoreMenuShortcuts(terminalShortcut);
  });
  // A renderer reload discards its xterm views. Release their sessions with the outgoing document.
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      terminalActive.delete(window.id);
      database.releaseViews(window.id);
      void terminals?.stopAll(window.id);
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== trustedURL) event.preventDefault(); });
  window.webContents.on('preload-error', (_event, _path, error) => { console.error('Preload failed:', error); exitCode = 1; app.quit(); });
  window.webContents.on('render-process-gone', (_event, details) => { console.error('Renderer stopped:', details.reason); exitCode = 1; app.quit(); });
  window.on('close', (event) => { event.preventDefault(); app.quit(); });
  window.on('closed', () => releaseWindow(window));
  window.on('focus', () => { if (core) void core.request('env.refresh', {}); });
  await window.loadFile(htmlPath);
  if(terminals && role==='driver' && !window.isDestroyed())await database.restoreAccess(window.id);
}

/** Tray, re-launch, Dock click and the edge dock all bring up the same main window, recreating it if needed. */
async function showMainWindow(): Promise<BrowserWindow | undefined> {
  if (!mainWindows().length) await createWindow('driver');
  const window = mainWindows()[0]; if (!window) return undefined;
  if (window.isMinimized()) window.restore();
  window.show(); window.focus();
  return window;
}

function installSmokeHandlers(): void {
  ipcMain.handle(taskSmokeChannels.envAction, async (event, ...args: unknown[]) => {
    if (windows.get(verifySender(event, args, 1)) !== 'driver') throw new Error('Driver only.');
    const action = taskSmokeEnvActionSchema.parse(args[0]);
    if (action === 'write-external') await writeFile(userData + '-env-target', 'EXTERNAL=imported\n');
    else loseNextEnvCommitReply = true;
  });
  const reports = new Map<'driver' | 'observer', TaskSmokeReport>();
  const barriers = new Map(taskSmokePhaseSchema.options.map((phase) => {
    let ready!: () => void;
    const promise = new Promise<void>((resolve) => { ready = resolve; });
    return [phase, { promise, ready }] as const;
  }));
  ipcMain.handle(taskSmokeChannels.observerReady, (event, ...args: unknown[]) => {
    if (windows.get(verifySender(event, args, 1)) !== 'observer') throw new Error('Observer only.');
    barriers.get(taskSmokePhaseSchema.parse(args[0]))!.ready();
  });
  ipcMain.handle(taskSmokeChannels.waitForObserver, (event, ...args: unknown[]) => {
    if (windows.get(verifySender(event, args, 1)) !== 'driver') throw new Error('Driver only.');
    return barriers.get(taskSmokePhaseSchema.parse(args[0]))!.promise;
  });
  ipcMain.handle(taskSmokeChannels.report, async (event, ...args: unknown[]) => {
    const role = windows.get(verifySender(event, args, 1))!;
    if (role === 'dock' || role === 'shelf') throw new Error('Smoke windows only.');
    const report = taskSmokeReportSchema.parse(args[0]);
    if (reports.has(role)) return;
    reports.set(role, report);
    if (report.passed && reports.size !== 2) return;
    const passed = reports.size === 2 && [...reports.values()].every((value) => value.passed);
    await writeFile(path.join(userData, `task-smoke-${smokeRun}.json`), JSON.stringify({
      passed, run: smokeRun, rendererAcknowledged: true, reports: Object.fromEntries(reports),
      core: await core!.info(), environment: { electron: process.versions.electron, node: process.versions.node,
        arch: process.arch, packaged: app.isPackaged, userData },
    }, null, 2));
    exitCode = passed ? 0 : 1;
    setImmediate(() => app.quit());
  });
  setTimeout(() => { console.error('Task smoke test timed out.'); exitCode = 1; app.quit(); }, nativeEnvSelection ? 120_000 : 25_000).unref();
}

if (!app.requestSingleInstanceLock()) {
  app.exit(1);
} else {
  // Both fire only after startup created the first window, and never while quitting or in smoke runs.
  let started = false;
  const reopen = () => { if (started && !closing && !smokeRun) void showMainWindow(); };
  app.on('second-instance', reopen);
  // macOS sends re-launches of a running app (Finder double-click, Dock icon) here rather than starting a second instance.
  app.on('activate', reopen);
  void app.whenReady().then(async () => {
    // A packaged app gets its icon from the bundle; a development run would otherwise show Electron's.
    if (!app.isPackaged && !smokeRun) app.dock?.setIcon(path.join(app.getAppPath(), 'build', 'icon.png'));
    if (terminals) {
      terminalWorkspace = await openTerminalWorkspace(userData);
      registerTerminalIpc(terminals, terminalWorkspace);
      installMacMenu(terminals);
    }
    await mkdir(userData, { recursive: true });
    const navigation = await openNavigationSettings(userData);
    rssHost=registerRss(userData,(event,args,count)=>{
      const window=verifySender(event,args,count);
      if(!mainWindows().includes(window))throw new Error('RSS 仅可在主窗口使用。');
      return window;
    },()=>{for(const window of mainWindows())if(trusted(window))window.webContents.send('rss:changed');},(id)=>!closing && Boolean(findWindow(id)));
    const knowledgeHttp = registerHttpIpc(userData,(event,args,count)=>{
      const window=verifySender(event,args,count);
      if(!mainWindows().includes(window))throw new Error('接口请求仅可在主窗口使用。');
      return window;
    },async id=>{
      if(!core)throw new Error('项目模块尚未就绪。');
      const project=await core.request('projects.get',{id});
      if(project.ok)return;
      if(id===defaultHttpProjectId && project.error.code==='PROJECT_NOT_FOUND'){
        const created=await core.request('projects.create',{id,name:'默认项目',category:'software'});
        if(created.ok || created.error.code==='PROJECT_ALREADY_EXISTS')return;
        throw new Error(created.error.message);
      }
      throw new Error(project.error.message);
    },(id, linksOnly)=>{
      for (const window of mainWindows()) {
        if (!window.isDestroyed() && window.webContents.getURL() === trustedURL) window.webContents.send('http:knowledge-changed:'+id, linksOnly);
      }
    },async (projectId,documentId)=>{
      const result = await core!.request('projectContent.getDocument',{id:documentId,projectId});
      if (!result.ok && result.error.code !== 'DOCUMENT_NOT_FOUND') throw new Error(result.error.message);
      return result.ok;
    });
    const appRoot = app.getAppPath();
    const portable = windowsRelease && process.arch === 'x64' && existsSync(path.join(appRoot, 'portable-base.json'));
    let choosingUpdate = false;
    ipcMain.handle('portable-update:version', (event, ...args: unknown[]) => {
      verifySender(event, args, 0);
      return portable ? portableLayout(appRoot).version : null;
    });
    ipcMain.handle('portable-update:choose', async (event, ...args: unknown[]) => {
      const window = verifySender(event, args, 0);
      if (!portable || windows.get(window) === 'dock') throw new Error('仅支持 Windows x64 便携版。');
      if (choosingUpdate) return success(null);
      choosingUpdate = true;
      try {
        const { filePaths, canceled } = await dialog.showOpenDialog(window, { title: '从文件更新', properties: ['openFile'],
          filters: [{ name: 'Rei 工作台离线升级包', extensions: ['reiupdate'] }] });
        if (canceled || !filePaths[0]) return success(null);
        const update = await preparePortableUpdate(appRoot, filePaths[0]);
        const answer = await dialog.showMessageBox(window, { type: 'question', message: `重启并更新到 ${update.version}？`,
          buttons: ['重启并更新', '取消'], defaultId: 0, cancelId: 1 });
        if (answer.response === 0) {
          activateUpdate = update.activate;
          await quit.request();
        }
        return success(null);
      } catch (error) {
        return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed',
          message: error instanceof Error ? error.message : String(error) } };
      } finally {
        activateUpdate = undefined;
        choosingUpdate = false;
      }
    });
    const smokeSource = path.join(userData, 'smoke-fixtures', 'image.png');
    if (smokeRun === 1) {
      await mkdir(path.dirname(smokeSource), { recursive: true });
      await writeFile(smokeSource, Buffer.from(NOTE_FIXTURE_PNG_BASE64, 'base64'));
    }
    core = new TaskCore({ workerPath: path.join(__dirname, '../core/tasks-worker.cjs'), databasePath: path.join(userData, 'data', 'reipanel.sqlite'), attachmentsRoot: path.join(userData, 'assets'), envDataRoot: userData,
      // Chromium's network stack honours the macOS system proxy; Node's fetch in the worker does not.
      fetch: (input, init) => net.fetch(input as string, init),
      onChanged: (event) => {
        web?.boardChanged();
        for (const window of windows.keys()) {
          if (!window.isDestroyed() && window.webContents.getURL() === trustedURL) window.webContents.send(taskChannels.changed, event);
        }
      }, onOrganizationChanged: (event) => {
        web?.boardChanged();
        const channel = event.type === 'project.changed' ? organizationChannels.projectChanged : organizationChannels.listChanged;
        for (const window of windows.keys()) {
          if (!window.isDestroyed() && window.webContents.getURL() === trustedURL) window.webContents.send(channel, event);
        }
        if(event.type==='project.changed' && (event.reason==='archived' || event.reason==='updated'))
          void projectAgent?.changed(event.projectId,event.reason).catch(error=>console.error('Updating project MCP binding failed:',error));
        // Archiving or restoring a project hides or shows its pin.
        if (event.type === 'project.changed') void dockHost?.refresh().catch(error => console.error('Dock refresh failed:', error));
      }, onResourceChanged: (event) => {
        if (event.type === 'git.changed' || event.type === 'today-ordering.changed') web?.boardChanged();
        const channel = event.type === 'git.changed' ? GIT_CHANGED_CHANNEL : event.type === 'releases.changed' ? RELEASES_CHANGED_CHANNEL : event.type === 'services.changed' ? SERVICES_CHANGED_CHANNEL : event.type === 'env.changed' ? ENV_CHANGED_CHANNEL : event.type === 'holidays.changed' ? holidayChannels.changed
          : event.type === 'today-ordering.changed' ? todayOrderingChannels.changed
          : event.type === 'calendar-event.changed' ? calendarEventsChannels.changed
          : event.type === 'milestone.changed' ? milestoneChannels.changed : projectContentChannels.changed;
        for (const window of windows.keys()) {
          if (!window.isDestroyed() && window.webContents.getURL() === trustedURL) window.webContents.send(channel, event);
        }
      } });
    const findWindow = (id: number) => [...windows.keys()].find((window) => window.id === id && !window.isDestroyed());
    projectDirectoryHost = new ProjectDirectoryHost({
      request: (operation, input) => core!.request(operation, input),
      isWindowAlive: id => !closing && Boolean(findWindow(id)),
      chooseDirectory: async (id, defaultPath) => {
        const window = findWindow(id); if (!window) return null;
        const selected = await dialog.showOpenDialog(window, { title: '选择项目目录', ...(defaultPath ? { defaultPath } : {}),
          properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'] });
        return selected.canceled ? null : selected.filePaths[0] ?? null;
      },
    });
    for (const operation of projectDirectoryOperationNames) {
      ipcMain.handle(projectDirectoryChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return projectDirectoryHost!.request(window.id, operation, args[0]);
      });
    }
    // PROJECT-R32: dialogs opened from a project start at its home directory when it still exists.
    const startAt = (projectId: string | undefined) => projectDirectoryHost!.startingPoint(projectId);
    const groupStore = new FileProjectGroupsStore(path.join(userData, 'project-groups.json'));
    projectAgent = registerProjectAgent(userData,{
      databaseTools:(server,id,name,ids,check)=>database.registerProjectTools(server,()=>{
        const owner=mainWindows()[0];
        if(!owner)throw new Error('请先打开工作台主窗口接收数据库审批。');
        return owner.id;
      },id,name,ids,check),
      restrictDatabase:(id,keep)=>database.restrictProject(id,keep),
      inboundShares: async id => (await groupStore.list()).flatMap(group => (group.apiShares ?? []).filter(
        share => share.consumerProjectId === id && group.projectIds.includes(id) && group.projectIds.includes(share.sourceProjectId))),
      suggestImport: input => classifyImport(aiSettings,input),
      request:(op,input)=>core!.request(op,input), directory:startAt, http:knowledgeHttp,
      verify:(event,args,count)=>{
        const window=verifySender(event,args,count);
        if (!mainWindows().includes(window)) throw new Error('项目 Agent 仅可在主窗口配置。');
        return window;
      },
      databaseDirectory:async id=>terminals ? database.projectAgentDirectory(id)
        : {connections:[]},
    });
    await projectAgent.restore().catch(error=>console.error('Restoring project MCP failed:',error));
    const envApplied = new EnvAppliedStore(path.join(userData, 'env-applied.json'));
    envHost = new EnvHost({
      request: (operation, input) => core!.request(operation, input),
      isWindowAlive: id => !closing && Boolean(findWindow(id)),
      written: async (targetId, written) => {
        const target = resultSchema(envTargetSchema).safeParse(await core!.request('env.getTarget', { targetId }));
        if (!target.success || !target.data.ok || target.data.value.observed.state !== 'present') return;
        await envApplied.record(targetId, { ...written, digest: target.data.value.observed.digest, appliedAt: new Date().toISOString() });
        // The receipt becomes available after the core's file-write event.
        const event = { type: 'env.changed', targetId, revision: target.data.value.revision, reason: 'applied-record' };
        for (const window of windows.keys()) {
          if (!window.isDestroyed() && window.webContents.getURL() === trustedURL) window.webContents.send(ENV_CHANGED_CHANNEL, event);
        }
      },
      chooseTarget: async (id, mode, projectId) => {
        const window = findWindow(id); if (!window) return null;
        if (smokeRun && !nativeEnvSelection) return userData + '-env-target';
        const home = nativeEnvSelection ? undefined : await startAt(projectId);
        if (mode === 'existing') {
          const selected = await dialog.showOpenDialog(window, { title: '选择 env 目标',
            ...(nativeEnvSelection ? { defaultPath: userData + '-env-target' } : home ? { defaultPath: home } : {}),
            properties: ['openFile', 'showHiddenFiles', 'dontAddToRecent'] });
          return selected.canceled ? null : selected.filePaths[0] ?? null;
        }
        const selected = await dialog.showSaveDialog(window, { title: '选择 env 目标位置', defaultPath: home ? path.join(home, '.env') : '.env',
          properties: ['showHiddenFiles', 'dontAddToRecent'] });
        return selected.canceled ? null : selected.filePath ?? null;
      },
    });
    for (const operation of envOperationNames) {
      ipcMain.handle(envChannels[operation], async (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        const result = await envHost!.request(window.id, operation, args[0]);
        if (smokeRun && operation === 'env.commit' && result.ok && loseNextEnvCommitReply) {
          loseNextEnvCommitReply = false;
          throw new Error('Synthetic lost env commit response');
        }
        return result;
      });
    }
    ipcMain.handle(ENV_APPLIED_CHANNEL, async (event, ...args: unknown[]) => {
      verifySender(event, args, 1);
      const input = validate(getEnvAppliedSchema, args[0]); if (!input.ok) return input;
      return success(await envApplied.get(input.value.targetId));
    });
    const announceInbox = () => {
      web?.boardChanged();
      for (const [window, role] of windows) if (trusted(window) || role === 'shelf') window.webContents.send(wallContentChanged, 0);
    };
    shelf = new DragShelf(shelfPath, shelfURL, window => {
      windows.set(window, 'shelf');
      window.once('closed', () => releaseWindow(window));
    });
    const shelfDisabledFile = path.join(userData, 'shelf-disabled');
    let shelfEnabled = !existsSync(shelfDisabledFile);
    const syncShelf = () => shelf?.enable(!smokeRun && shelfEnabled);
    ipcMain.handle('shelf:get-enabled', (event, ...args: unknown[]) => {
      verifySender(event, args, 0);
      return success(shelfEnabled);
    });
    ipcMain.handle('shelf:set-enabled', (event, ...args: unknown[]) => {
      verifySender(event, args, 1);
      const [enabled] = args;
      if (typeof enabled !== 'boolean') throw new Error('无效的暂存区设置');
      if (enabled !== shelfEnabled) {
        if (enabled) rmSync(shelfDisabledFile, { force: true });
        else writeFileSync(shelfDisabledFile, 'disabled');
        shelfEnabled = enabled;
        syncShelf();
        for (const window of mainWindows()) if (trusted(window)) window.webContents.send('shelf:enabled-changed');
      }
      return success(shelfEnabled);
    });
    ipcMain.handle('shelf:gesture', (event, ...args) => {
      const window = verifySender(event, args, 1);
      if (windows.get(window) === 'shelf') shelf?.gesture(window, args[0]);
    });
    ipcMain.handle('shelf:file', async (event, ...args: unknown[]) => {
      const [input, name] = args;
      verifySender(event, args, typeof input === 'string' ? 1 : 2);
      if (typeof input === 'string') {
        const source = shelf?.source(input);
        if (source && pinboard.inInbox(source)) return;
        const handle = await open(input, 'r');
        try {
          const stat = await handle.stat();
          if (!stat.isFile()) throw new Error('请选择文件');
          if (stat.size > ATTACHMENT_MAX_BYTES) pinboard.addInboxReference(input, stat.size);
          else pinboard.addFile(inboxDestination, path.basename(input), await handle.readFile(), null, input);
        } finally { await handle.close(); }
      } else if (input instanceof ArrayBuffer) {
        pinboard.addFile(inboxDestination, name, Buffer.from(input), null);
      } else throw new Error('文件不可用');
      announceInbox();
    });
    ipcMain.handle('shelf:failed', (event, ...args) => {
      const window = verifySender(event, args, 1);
      if (windows.get(window) === 'shelf' && typeof args[0] === 'string') {
        new Notification({ title: '文件暂存失败', body: args[0] }).show();
      }
    });
    ipcMain.handle('shelf:drag', async (event, ...args) => {
      const window = verifySender(event, args, 2);
      const [id, mode] = args;
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效的素材');
      if (mode === 'move') {
        const original = pinboard.inboxOriginal(id);
        if (!original) throw new Error('这条素材仅可复制拖出');
        if (await shelf?.moveOriginal(window, original) && pinboard.inboxOriginal(id) === original) {
          pinboard.discardInbox(id);
          announceInbox();
        }
        return;
      }
      if (mode !== 'copy') throw new Error('请选择复制或移动');
      const reference = pinboard.reference(id, true);
      if (reference) shelf?.dragReference(window, id, reference.path);
      else shelf?.drag(window, id, pinboard.inboxFile(id));
    });
    ipcMain.handle('shelf:image', async (event, ...args) => {
      verifySender(event, args, 1);
      const image = await readDraggedImage(args[0]);
      pinboard.addFile(inboxDestination, image.name, image.bytes, null);
      announceInbox();
    });
    ipcMain.handle('shelf:source', (event, ...args) => {
      verifySender(event, args, 1);
      const id = shelf?.source(args[0]);
      return id && pinboard.inInbox(id) ? id : null;
    });
    ipcMain.handle('navigation:get', (event, ...args: unknown[]) => {
      verifySender(event, args, 0);
      return { ok: true, value: navigation.get() };
    });
    const notifyNavigation = () => {
      for (const window of windows.keys()) if (trusted(window)) window.webContents.send('navigation:changed');
    };
    ipcMain.handle('navigation:layout', (event, ...args: unknown[]) => {
      verifySender(event, args, 0);
      return { ok: true, value: navigation.getLayout() };
    });
    ipcMain.handle('navigation:configure', (event, ...args: unknown[]) => {
      verifySender(event, args, 1);
      return navigation.configure(args[0], notifyNavigation);
    });
    ipcMain.handle('navigation:set', (event, ...args: unknown[]) => {
      verifySender(event, args, 2);
      return navigation.set(args[0], args[1], notifyNavigation);
    });
    const trusted = (window: BrowserWindow) => !window.isDestroyed() && window.webContents.getURL() === trustedURL;
    servicesHost = new ServicesHost({
      notifyFailure: (name, body) => {
        const focused = BrowserWindow.getFocusedWindow();
        if (focused && (windows.get(focused) === 'driver' || windows.get(focused) === 'observer')) return;
        if (Notification.isSupported()) new Notification({ title: '后台服务 · ' + name, body }).show();
      },
      request: (operation, input) => core!.request(operation, input),
      isWindowAlive: id => !closing && Boolean(findWindow(id)),
      anyWindowVisible: () => [...windows.keys()].some(window => windows.get(window) !== 'shelf' && !window.isDestroyed() && window.isVisible() && !window.isMinimized()),
      send: (id, channel, payload) => { const window = findWindow(id); if (window && trusted(window)) window.webContents.send(channel, payload); },
      broadcast: (channel, payload) => { for (const window of windows.keys()) if (trusted(window)) window.webContents.send(channel, payload); },
      sessionId: randomUUID(), shell: () => resolveUserShell(), environment: shell => shellEnvironment(process.env, shell),
      chooseDirectory: async (id, projectId) => {
        const window = findWindow(id); if (!window) return null;
        const home = await startAt(projectId);
        const selected = await dialog.showOpenDialog(window, { title: '选择服务运行目录', ...(home ? { defaultPath: home } : {}),
          properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'] });
        return selected.canceled ? null : selected.filePaths[0] ?? null;
      },
      projectDirectory: startAt,
    });
    let gitEnvironment: Promise<NodeJS.ProcessEnv> | undefined;
    gitHost = new GitHost({
      request: (operation, input) => core!.request(operation, input),
      isWindowAlive: id => !closing && Boolean(findWindow(id)),
      broadcast: (channel, payload) => { for (const window of windows.keys()) if (trusted(window)) window.webContents.send(channel, payload); },
      // KTD2: read once, on first use, so launching never waits on the user's shell startup.
      environment: () => gitEnvironment ??= (() => {
        const userShell = resolveUserShell();
        return userShell ? readLoginEnvironment(userShell, process.env) : Promise.resolve(shellEnvironment(process.env, process.env.SHELL ?? '/bin/sh'));
      })(),
      chooseDirectory: async (id, projectId) => {
        const window = findWindow(id); if (!window) return null;
        const home = await startAt(projectId);
        const selected = await dialog.showOpenDialog(window, { title: '选择 Git 仓库目录', ...(home ? { defaultPath: home } : {}),
          properties: ['openDirectory', 'dontAddToRecent'] });
        return selected.canceled ? null : selected.filePaths[0] ?? null;
      },
      projectDirectory: startAt,
      localIgnoreFile: path.join(userData, 'git-local-ignore.json'),
    });
    for (const operation of gitOperationNames) {
      ipcMain.handle(gitChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return gitHost!.request(window.id, operation, args[0]);
      });
    }
    // Electron's docs pass an event whose preventDefault() delays shutdown; its typings omit the parameter.
    powerMonitor.on('shutdown', ((event?: Electron.Event) => {
      event?.preventDefault(); activateUpdate = undefined; quit.markSystemShutdown(); app.quit();
    }) as () => void);
    // A6: a sleeping Mac may cross midnight; the Worker's minute check would also catch it, this is just sooner.
    powerMonitor.on('resume', () => { if (core && !closing) void core.request('releases.checkDay', {}); });
    if (!smokeRun) tray = createTray({
      show: () => { void showMainWindow(); },
      quit: () => app.quit(),
    });
    // A1: one prompt per launch when an earlier crash left recognizable service processes behind.
    void servicesHost.initialize().then(async () => {
      if (!closing) void servicesHost!.startConfiguredServices().catch(error => console.error('Service startup check failed:', error));
      const orphans = await servicesHost!.orphanSummary();
      if (!orphans.length || smokeRun || closing) return;
      const lines = orphans.map(item => `• ${item.name}（启动于 ${new Date(item.startedAt).toLocaleString()}）`);
      const { response } = await dialog.showMessageBox({ type: 'warning', message: '发现上次运行遗留的服务进程',
        detail: `${PRODUCT_NAME} 上次没有正常退出，以下由它启动的进程仍在运行：\n${lines.join('\n')}`,
        buttons: ['全部停止', '稍后处理'], defaultId: 0, cancelId: 1 });
      if (response === 0) for (const item of orphans) await servicesHost!.runner.stopOrphan(item.serviceId, item.runId);
    }).catch(error => console.error('Orphan check failed:', error));
    for (const operation of servicesOperationNames) {
      ipcMain.handle(servicesChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return servicesHost!.request(window.id, operation, args[0]);
      });
    }
    let smokeExportCount = 0;
    notesHost = new TaskNotesHost({
      request: (operation, input) => core!.request(operation, input),
      isWindowAlive: (id) => !closing && Boolean(findWindow(id)),
      chooseFiles: async (id) => {
        if (smokeRun) return [smokeSource];
        const window = findWindow(id); if (!window) return null;
        const result = await dialog.showOpenDialog(window, { title: '添加附件', properties: ['openFile', 'multiSelections', 'dontAddToRecent'] });
        return result.canceled ? null : result.filePaths;
      },
      chooseExport: async (id, name) => {
        if (smokeRun) {
          const suffix = ['-attachment-export.png', '-project-attachment-export.png', '-calendar-image-export.png', '-recurrence-image-export.png'][smokeExportCount++];
          if (!suffix) throw new Error('Unexpected smoke export.');
          return userData + suffix;
        }
        const window = findWindow(id); if (!window) return null;
        const result = await dialog.showSaveDialog(window, { title: '另存附件副本', defaultPath: name, properties: ['showOverwriteConfirmation', 'dontAddToRecent'] });
        return result.canceled ? null : result.filePath ?? null;
      },
      reveal: (filename) => shell.showItemInFolder(filename), openLink: (url) => shell.openExternal(url),
    }, userData);
    protocol.handle(ATTACHMENT_SCHEME, (request) => {
      if (URL.parse(request.url)?.hostname === 'rss-image') {
        return rssHost ? rssHost.imageResponse(request) : Promise.resolve(new Response(null, { status: 404 }));
      }
      return notesHost!.imageResponse(request);
    });
    for (const operation of taskNotesOperationSchema.options) {
      ipcMain.handle(taskNotesChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return notesHost!.request(window.id, operation, args[0]);
      });
    }
    for (const operation of projectContentOperationSchema.options) {
      ipcMain.handle(projectContentChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return notesHost!.requestContent(window.id, operation, args[0]);
      });
    }
    for (const operation of calendarEventsOperationSchema.options) {
      ipcMain.handle(calendarEventsChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return notesHost!.requestCalendarEvents(window.id, operation, args[0]);
      });
    }
    for (const operation of todayOrderingOperationSchema.options) {
      ipcMain.handle(todayOrderingChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(operation, args[0]) ?? unavailable();
      });
    }
    for (const operation of milestoneOperationSchema.options) {
      ipcMain.handle(milestoneChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(operation, args[0]) ?? unavailable();
      });
    }
    for (const operation of holidayOperationSchema.options) {
      ipcMain.handle(holidayChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(`holidays.${operation}`, args[0]) ?? unavailable();
      });
    }
    // The secret address only flows renderer → core on setSource; replies carry its mask only.
    for (const operation of releasesOperationNames) {
      ipcMain.handle(releasesChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(operation, args[0]) ?? unavailable();
      });
    }
    for (const operation of scheduleOperationSchema.options) {
      ipcMain.handle(scheduleChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(`schedule.${operation}`, args[0]) ?? unavailable();
      });
    }
    for (const operation of taskOperationSchema.options) {
      ipcMain.handle(taskChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(operation, args[0]) ?? unavailable();
      });
    }
    for (const operation of organizationOperationSchema.options) {
      ipcMain.handle(organizationChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return core?.request(operation, args[0]) ?? unavailable();
      });
    }
    ipcMain.handle(taskChannels.info, (event, ...args: unknown[]) => { verifySender(event, args, 0); return core!.info(); });
    dockHost = new DockHost({
      file: path.join(userData, 'project-dock.json'),
      isActiveProject: async (id) => {
        const project = await core!.request('projects.get', { id });
        return project.ok && (project.value as { status?: unknown }).status === 'active';
      },
      broadcast: (channel, payload) => { for (const window of windows.keys()) if (trusted(window)) window.webContents.send(channel, payload); },
      onPinsChanged: syncDockWindow,
      setMouseThrough: (id, through) => {
        const window = findWindow(id);
        if (window && window === dockWindow) window.setIgnoreMouseEvents(through, through ? { forward: true } : undefined);
      },
      directoryOf: async (id, target) => {
        if (target.kind === 'project') return projectDirectoryHost!.startingPoint(target.projectId);
        const services = await servicesHost!.request(id, 'services.list', { projectId: target.projectId });
        const directory = services.ok ? (services.value as ServiceDefinition[]).find(item => item.id === target.serviceId)?.directory : undefined;
        return directory && await isDirectory(directory) ? directory : undefined;
      },
      openPath: directory => shell.openPath(directory),
      showProject: async (projectId) => {
        if (!navigation.get().includes('projects')) return;
        const window = await showMainWindow();
        window?.webContents.send(DOCK_NAVIGATE_CHANNEL, { projectId });
      },
    });
    for (const operation of dockOperationNames) {
      ipcMain.handle(dockChannels[operation], (event, ...args: unknown[]) => {
        const window = verifySender(event, args, 1);
        return dockHost!.request(window.id, windows.get(window) === 'dock', operation, args[0]);
      });
    }
    // Keep smoke/diagnostic runs isolated from the user's system clipboard and LAN.
    if (!smokeRun) {
      try {
        const notify = () => {
          web?.clipboardChanged();
          for (const window of windows.keys()) if (trusted(window)) window.webContents.send(sharedClipboardChanged);
        };
        sharedClipboard = new SharedClipboard(path.join(userData,'shared-clipboard.sqlite'), notify);
        sharedClipboard.start();
      } catch (error) { console.error('Shared clipboard initialization failed:',error); }
      try {
        web = new LanWeb(sharedClipboard, pinboard, path.join(userData, 'web-require-code'), id => {
          for (const [window, role] of windows) if (trusted(window) || role === 'shelf') window.webContents.send(wallContentChanged, id);
        }, (op, input) => {
          switch (op) {
            case 'get': case 'create': case 'setCompleted': case 'schedule.today': case 'projects.list': case 'projects.get':
              return core?.request(op, input) ?? Promise.resolve(unavailable());
            case 'git.list': case 'git.status':
              return gitHost?.request(mainWindows()[0]?.id ?? -1, op, input) ?? Promise.resolve(unavailable());
            case 'localTools.listPorts': return localToolsHost.request(op, input);
            default: throw new Error('无效的墙面板操作');
          }
        });
        web.start();
      } catch (error) { console.error('LAN web initialization failed:',error); }
    }
    const credentialDirectory = app.isPackaged || directoryArgument ? userData : path.join(app.getPath('appData'), 'reiPanel', 'development');
    const reminder = new AgentApprovalReminder();
    app.on('did-resign-active',() => {reminder.notify();syncDatabaseNotices();});
    ipcMain.handle('terminal:approval-visibility',(event,...args:unknown[]) => {
      const owner = verifySender(event,args,3);
      const [ticket,title,viewing] = args;
      if (!mainWindows().includes(owner) || typeof ticket !== 'string' || typeof title !== 'string' || typeof viewing !== 'boolean') throw new Error('无效的授权提醒。');
      reminder.visibility(owner,ticket,title,viewing);
    });
    const aiSettings = new AiSettingsHost(path.join(userData, 'ai-settings.json'), path.join(credentialDirectory, 'ai-credentials.json'),ticket => reminder.end(ticket));
    ipcMain.handle('terminal:approved-pane',(event,...args:[string,string,number,number]) => {
      const owner = verifySender(event,args,4);
      const [ticket,id,cols,rows] = args;
      if (!terminals || !mainWindows().includes(owner) || !reminder.owns(owner,ticket)) throw new Error('当前窗口没有这条命令的授权请求。');
      return aiSettings.startApprovedPane(ticket,(cwd,command,signal,remote) => terminals.createCommand(owner.id,id,cols,rows,cwd,command,signal,remote));
    });
    app.once('will-quit', () => aiSettings.commandOutputs.close());
    ipcMain.handle('ai:settings', async (event, ...args: unknown[]) => {
      const owner = verifySender(event, args, 1);
      if (!mainWindows().includes(owner)) throw new Error('AI 设置仅可在主窗口使用。');
      const action = aiActionSchema.safeParse(args[0]);
      if (!action.success) throw new Error('无效的 AI 设置操作。');
      const sender = event.sender;
      const request = action.data;
      const remoteId = request.kind === 'askBlock' || request.kind === 'repairBlock' ? request.block.remotePane
        : 'remotePane' in request ? request.remotePane : undefined;
      const remote = remoteId ? terminals?.agentConnection(owner.id,remoteId) : undefined;
      if (remoteId && !remote) throw new Error('SSH 会话不可用。');
      const deliver = (delta: import('../contracts/ai').AiDelta) => {
        if (sender.isDestroyed()) return;
        if ('approval' in delta) reminder.begin(owner,delta.approval);
        sender.send('ai:sample-text', delta);
      };
      if (request.kind === 'generateCommitMessage') {
        if (!gitHost) throw new Error('Git 功能暂不可用。');
        const host = gitHost;
        const loadCommitContext = async () => {
          const ctxRes = await host.collectCommitContext(owner.id, request.repositoryId, request.amend);
          if (!ctxRes.ok) throw new Error(ctxRes.error.message);
          return ctxRes.value;
        };
        const cancel = () => {
          void aiSettings.request({ kind: 'cancelGeneration', requestId: request.requestId }, deliver).catch(() => {});
        };
        sender.once('destroyed', cancel);
        sender.once('render-process-gone', cancel);
        sender.once('did-navigate', cancel);
        return aiSettings.request(request, deliver, undefined, undefined, undefined, loadCommitContext).finally(() => {
          sender.off('destroyed', cancel);
          sender.off('render-process-gone', cancel);
          sender.off('did-navigate', cancel);
        });
      }
      if (request.kind === 'askDockerLog' || request.kind==='askPm2Log' || request.kind==='askServiceJournal') {
        if(!terminals) throw new Error('终端不可用。');
        const snapshot=request.kind==='askServiceJournal' ? terminals.serviceJournal(owner.id,request.pane).evidence(request.revision)
          : request.kind==='askPm2Log' ? terminals.pm2(owner.id,request.pane).logEvidence(request.revision) : terminals.dockerLogEvidence(owner.id,request.pane,request.token,request.revision);
        return aiSettings.request(request,deliver,undefined,undefined,snapshot);
      }
      if (request.kind !== 'askBlock' && request.kind !== 'repairBlock' && request.kind !== 'draftCommand' && request.kind !== 'generateSticker') return aiSettings.request(request, deliver,remote);
      const readPane=request.kind==='draftCommand' && request.paneId
        ? terminals?.paneProcessReader(owner.id,request.paneId,remote) : undefined;
      const paneId = request.kind === 'draftCommand' && request.paneId;
      const hostReadings = request.kind==='draftCommand' && request.observeHost && remote?.kind!=='container' && paneId && readPane ? {
        resources:() => { terminals!.paneProcessReader(owner.id,paneId,remote); return terminals!.performance(owner.id,remoteId,2); },
        processes:() => { terminals!.paneProcessReader(owner.id,paneId,remote); return terminals!.processes(owner.id,remoteId,2); },
      } : undefined;
      const historyReaders:import('./ai-runtime-history').RuntimeReaders|undefined=paneId && readPane ? {
        blocks:async(cwd,q,signal)=>{
          terminals!.paneProcessReader(owner.id,paneId,remote);
          const deadline=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
          deadline.throwIfAborted();
          const {port1,port2}=new MessageChannelMain();
          try {
            return await new Promise((resolve,reject)=>{
              const abort=()=>reject(deadline.reason);
              deadline.addEventListener('abort',abort,{once:true});
              port1.once('close',()=>{deadline.removeEventListener('abort',abort);reject(new Error('窗格已关闭'));});
              port1.once('message',({data})=>Array.isArray(data)?resolve(data):reject(new Error('窗格记录不可用')));
              port1.start();
              sender.postMessage('terminal:read-history',[paneId,cwd,q],[port2]);
            });
          } finally { port1.close(); }
        },
        ...(!remote && servicesHost ? {
          services:(cwd:string,q:import('../contracts/runtime-history').HistoryQuery)=>servicesHost!.logHistory(cwd,q),
          state:(cwd:string)=>servicesHost!.observeServices(cwd),
        } : {}),
      } : undefined;
      const paneTools = paneId && readPane ? {readPane, hostReadings, historyReaders, readJobs: async (signal:AbortSignal) => {
        // Recheck the owning pane/SSH connection before querying the interactive shell.
        terminals!.paneProcessReader(owner.id,paneId,remote);
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
        deadline.throwIfAborted();
        const {port1, port2} = new MessageChannelMain();
        try {
          return await new Promise<string>((resolve,reject) => {
            const aborted = () => reject(deadline.reason);
            deadline.addEventListener('abort',aborted,{once:true});
            port1.once('close',() => { deadline.removeEventListener('abort',aborted); reject(new Error('窗格已关闭')); });
            port1.once('message',({data}) => {
              if (typeof data === 'string') resolve(data.slice(0,12100));
              else reject(new Error('当前窗格未处于 zsh 提示符'));
            });
            port1.start();
            sender.postMessage('terminal:read-jobs',paneId,[port2]);
          });
        } finally { port1.close(); }
      }} : undefined;
      const cancel = () => { void aiSettings.request({kind:request.kind === 'generateSticker' ? 'cancelSticker' : 'cancelGeneration', requestId:request.requestId}, deliver).catch(() => {}); };
      sender.once('destroyed', cancel);
      sender.once('render-process-gone', cancel);
      sender.once('did-navigate', cancel);
      return aiSettings.request(request, deliver,remote,paneTools).finally(() => {
        sender.off('destroyed', cancel);
        sender.off('render-process-gone', cancel);
        sender.off('did-navigate', cancel);
      });
    });
    ipcMain.handle(lanWebChannel, (event, ...args: unknown[]) => {
      const [op, enabled] = args;
      verifySender(event, args, op === 'requireCode' ? 2 : 1);
      if (!web) throw new Error('网页服务暂不可用');
      if (op === 'access') return web.access();
      if (op === 'requireCode' && typeof enabled === 'boolean') return web.requireCode(enabled);
      if (op === 'open') {
        const url = web.access().urls[0];
        if (!url) throw new Error('网页服务暂不可用');
        return shell.openExternal(url);
      }
      throw new Error('无效的网页操作');
    });
    ipcMain.handle(sharedClipboardChannel,(event,...args: unknown[]) => {
      const [op, input] = args;
      verifySender(event,args,op === 'list' || op === 'setAuto' || op === 'restore' || op === 'remove' ? 2 : 1);
      if (!sharedClipboard) throw new Error('共享剪贴板暂不可用');
      switch (op) {
        case 'state': return sharedClipboard.state();
        case 'send': return sharedClipboard.send();
        case 'clear': return sharedClipboard.clear();
        case 'list':
          if (validHistoryQuery(input)) return sharedClipboard.list(input);
          if (typeof input === 'number' && Number.isInteger(input) && input >= 1 && input <= 100) return sharedClipboard.list(input);
          break;
        case 'setAuto':
          if (typeof input === 'boolean') return sharedClipboard.setAuto(input);
          break;
        case 'restore': case 'remove':
          if (typeof input === 'number' && Number.isSafeInteger(input) && input > 0) return sharedClipboard[op](input);
      }
      throw new Error('无效的剪贴板操作');
    });
    ipcMain.handle(pinboardChannels.addFile, (event,...args: unknown[]) => {
      verifySender(event,args,4);
      const [wallId,name,bytes,position] = args;
      if (typeof wallId !== 'number' || !(bytes instanceof ArrayBuffer)) throw new Error('文件不可用');
      const pin = pinboard.addFile(wallId,name,Buffer.from(bytes),position);
      web?.boardChanged();
      for (const window of windows.keys()) if (trusted(window) && window.webContents !== event.sender) window.webContents.send(wallContentChanged,wallId);
      return pin;
    });
    ipcMain.handle(pinboardChannels.saveFile, async (event,...args: unknown[]) => {
      const window = verifySender(event,args,1);
      if (typeof args[0] !== 'number') throw new Error('文件不可用');
      const file = pinboard.reference(args[0]) ?? pinboard.fileContent(args[0]);
      const save = await dialog.showSaveDialog(window,{title:'另存原文件',defaultPath:file.name,properties:['showOverwriteConfirmation']});
      if (save.canceled || !save.filePath) return false;
      if ('path' in file) await copyFile(file.path, save.filePath);
      else await writeFile(save.filePath,file.bytes);
      return true;
    });
    ipcMain.handle(pinboardChannels.exportView, (event, ...args: unknown[]) =>
      exportPinboardView(verifySender(event, args, 1), args[0]));
    for (const operation of boardOperations) {
      ipcMain.handle(pinboardChannels[operation], async (event, ...args: unknown[]) => {
        verifySender(event, args, boardArity[operation]);
        const value = await runBoardOperation(pinboard, operation, args);
        if (operation === 'placeInbox' || operation === 'discardInbox' || (operation === 'paste' && args[0] === inboxDestination) ||
            (operation === 'addText' && args[1] === inboxDestination)) announceInbox();
        else if (changesBoard(operation)) web?.boardChanged();
        return value;
      });
    }
    const dashboardHost = new DashboardHost(path.join(userData, 'dashboard.json'));
    for (const operation of dashboardOperationNames) {
      ipcMain.handle(dashboardChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return dashboardHost.request(operation, args[0]);
      });
    }
    const tablesHost = new TablesHost({
      store: new FileTablesStore(path.join(userData, 'tables')),
      grants:database,
      writeClipboard: text => clipboard.writeText(text),
      openExternal: url => shell.openExternal(url),
      onChanged: () => { for (const window of windows.keys()) if (trusted(window)) window.webContents.send(TABLES_CHANGED_CHANNEL); },
    });
    for (const operation of tablesOperationNames) {
      ipcMain.handle(tablesChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return tablesHost.request(operation, args[0]);
      });
    }
    const projectGroupsHost = new ProjectGroupsHost({
      store: groupStore,
      broadcast: (channel, payload) => {
        for (const window of windows.keys()) if (trusted(window)) window.webContents.send(channel, payload);
      },
    });
    for (const operation of projectGroupsOperationNames) {
      ipcMain.handle(projectGroupsChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return projectGroupsHost.request(operation, args[0]);
      });
    }
    // DASH-R8: `docker` usually lives on the login PATH, which a Finder-launched app does not have; read it on first use.
    let boardEnvironment: Promise<NodeJS.ProcessEnv> | undefined;
    const loginEnvironment = () => boardEnvironment ??= (() => {
      const userShell = resolveUserShell();
      return userShell ? readLoginEnvironment(userShell, process.env) : Promise.resolve(shellEnvironment(process.env, process.env.SHELL ?? '/bin/sh'));
    })();
    const dockerHost = new DockerHost({ environment: loginEnvironment });
    database.setDockerEnvironment(loginEnvironment);
    // DASH-R11—R13: port listeners, Homebrew services and the user's own commands.
    const localToolsHost = new LocalToolsHost({ environment: loginEnvironment, shell: () => resolveUserShell(), home: () => app.getPath('home'),
      projectDirectory: projectId => projectDirectoryHost!.startingPoint(projectId) });
    for (const operation of localToolsOperationNames) {
      ipcMain.handle(localToolsChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return localToolsHost.request(operation, args[0]);
      });
    }
    for (const operation of dockerOperationNames) {
      ipcMain.handle(dockerChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return dockerHost.request(operation, args[0]);
      });
    }
    // TODO-R70: Dida credentials stay in main; the renderer only ever sees status, lists and reports.
    const didaImportHost = new DidaImportHost({
      file: path.join(userData, 'dida-import.json'),
      fetch: (input, init) => net.fetch(input as string, init),
      openExternal: url => shell.openExternal(url),
      core: async (operation, input) => core?.request(operation, input) ?? unavailable(),
    });
    for (const operation of didaImportOperationNames) {
      ipcMain.handle(didaImportChannels[operation], (event, ...args: unknown[]) => {
        verifySender(event, args, 1);
        return didaImportHost.request(operation, args[0]);
      });
    }
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(permission === 'local-fonts' && details.isMainFrame && details.requestingUrl === trustedURL && contents.getURL() === trustedURL);
    });
    if (smokeRun) installSmokeHandlers();
    await createWindow('driver');
    started = true;
    syncShelf();
    followPrimaryDisplay(() => dockWindow);
    void dockHost.initialize().catch(error => console.error('Dock initialization failed:', error));
    if (smokeRun) await createWindow('observer');
  }).catch((error) => { console.error(error); exitCode = 1; app.quit(); });
}
