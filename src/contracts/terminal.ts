import type { TerminalWorkspace } from './terminal-workspace';

export type TerminalEvent =
  | { id: string; type: 'data'; data: string }
  | { id: string; type: 'exit'; code: number; routeError?:string };

export interface TerminalReloadRequest { count: number; force: boolean }

export interface TerminalBlockTarget { paneId: string; blockId: number }
export interface TerminalCompletionNotice extends TerminalBlockTarget {
  tabTitle: string; elapsedMs: number; status: number;
}
export const longCommandMs = 30_000;
export function completionText(notice: TerminalCompletionNotice) {
  const title = notice.tabTitle + (notice.status === 0 ? ' · 命令成功' : ' · 命令失败');
  const seconds = Math.floor(notice.elapsedMs / 1000);
  const body = '耗时 ' + seconds + ' 秒' + (notice.status === 0 ? '' : ' · 退出码 ' + notice.status);
  return { title, body };
}

export interface DiagnosticLocation { file: string; line: number; column: number }

export type ApprovalReminderEvent = {kind:'open';ticket:string} | {kind:'workbench';ticket:string;text:string};

export const agentToolIds = ['rg','git','jq','lsof','yq','shellcheck','ast-grep','fd'] as const;
export const environmentToolIds = ['pm2','nvm','uv'] as const;
export type AgentToolId = typeof agentToolIds[number] | typeof environmentToolIds[number];
export interface AgentToolStatus { id:AgentToolId; release?:string; recommended?:boolean; location?:string; version?:string; command?:string; reason?:string }

export const remoteLogLimit=256 * 1024;
export interface RemoteLogChunk {token:string;text:string;truncated:boolean}
export interface RemoteFileEntry {name:string;kind:'directory'|'file'}
export interface TransferSelection {id:string;name:string;kind:'file'|'directory';conflict?:string;targetName?:string}

export type TransferScope={job:string}|{pane:string;cwd:string;direction:'upload'|'download'};
export const localNameConflict='本机已有同名项',remoteNameConflict='远端已有同名项';
export function canKeepBoth(item:Omit<TransferSelection,'id'>){
  return item.kind==='file' && Boolean(item.targetName || item.conflict===localNameConflict || item.conflict===remoteNameConflict);
}

export interface TerminalClient {
  onReadHistory(pane:string,read:(cwd:string,q:import('./runtime-history').HistoryQuery)=>import('./runtime-history').HistoryRow[]):()=>void;
  onReadJobs(pane:string, read:()=>Promise<string | null>):()=>void;
  backgroundSnapshot(id?:string):Promise<import('./terminal-background').BackgroundSnapshot>;
  startBackground(pane:string,cwd:string,command:string):Promise<string>;
  startBackgroundBatch(name:string,targets:import('./terminal-background').BatchTarget[],command:string):Promise<string>;
  retryBackground(id:string):Promise<void>;
  stopBackground(id:string):Promise<void>;
  sshTunnels(pane:string,request:import('./ssh-tunnel').TunnelRequest):Promise<import('./ssh-tunnel').SshTunnel[]>;
  readRemoteLog(pane:string,cwd:string,name:string,token:string,follow:boolean):Promise<void>;
  stopRemoteLog(pane:string,token:string):Promise<void>;
  onRemoteLog(token:string,listener:(chunk:RemoteLogChunk)=>void):()=>void;
  readRemoteText(pane:string,cwd:string,name:string):Promise<{text:string;revision:string}>;
  saveRemoteText(pane:string,cwd:string,name:string,revision:string,text:string):Promise<'saved'|'conflict'>;
  listRemoteEntries(pane:string,cwd:string):Promise<RemoteFileEntry[]>;
  listRemoteFiles(pane:string,cwd:string):Promise<string[]>;
  chooseUploadFiles(pane:string,cwd:string):Promise<TransferSelection[]>;
  selectDroppedUploads(pane:string,cwd:string,files:File[]):Promise<TransferSelection[]>;
  startFileTransfer(pane:string,cwd:string,direction:'upload'|'download',selections:string[]):Promise<string>;
  setTransferCopyName(scope:TransferScope,item:string,leaf:string|null):Promise<TransferSelection>;
  retryFileTransfer(id:string,selection?:string):Promise<void>;
  chooseDownloadDirectory(pane:string,cwd:string,name:string):Promise<{destination:string;paths:TransferSelection[]}|null>;
  downloadFile(pane:string,cwd:string,name:string):Promise<string|null>;
  processSample(seconds:number, remotePane?:string):Promise<import('./terminal-performance').ProcessSample>;
  performanceSample(seconds:number, remotePane?:string):Promise<import('./terminal-performance').SystemSample>;
  pm2Request(pane:string,request:import('./terminal-pm2').Pm2Request):Promise<import('./terminal-pm2').Pm2View>;
  gitRequest(pane:string,request:import('./terminal-git').TerminalGitRequest):Promise<import('./terminal-git').TerminalGitView>;
  cronRequest(pane:string,request:import('./terminal-cron').CronRequest):Promise<import('./terminal-cron').CronTable>;
  diskMounts(pane:string):Promise<import('./terminal-disk').DiskMountList>;
  scanDisk(pane:string,path:string):Promise<import('./terminal-disk').DiskScan|null>;
  cancelDisk(pane:string):Promise<void>;
  listListeningPorts(pane:string):Promise<import('./listening-port').ListeningPort[]>;
  changeSystemService(pane:string,unit:string,action:import('./terminal-system-services').ServiceAction,password?:string):Promise<import('./terminal-system-services').ServiceActionResult>;
  listSystemServices(pane:string):Promise<import('./terminal-system-services').SystemService[]>;
  readServiceJournal(pane:string,unit:string):Promise<{text:string;notice:string;revision:string;label:string;status:string;trusted:boolean}>;
  trustServiceJournal(pane:string,revision:string):Promise<void>;
  firewallRequest(pane:string,request:import('./terminal-firewall').FirewallRequest,password?:string):Promise<import('./terminal-firewall').FirewallSnapshot|'password'|'retryPassword'>;
  nginxRequest(pane:string,request:import('./terminal-nginx').NginxRequest,password?:string):Promise<import('./terminal-nginx').NginxView>;
  nginxCertificate(pane:string,domain:string):Promise<import('./terminal-nginx-certificate').NginxCertificateStatus>;
  nginxCertificateInTerminal(pane:string,session:string,request:import('./terminal-nginx-certificate').NginxCertificateOperation,cols:number,rows:number):Promise<void>;
  nginxApplyInTerminal(pane:string,session:string,request:Extract<import('./terminal-nginx').NginxRequest,{kind:'apply'}>,cols:number,rows:number):Promise<void>;
  openDocker(pane:string,cwd?:string,context?:string):Promise<import('./terminal-docker').DockerTarget>;
  dockerRequest(pane:string,token:string,request:import('./terminal-docker').DockerRequest):Promise<import('./terminal-docker').DockerView|null>;
  dockerShell(pane:string,token:string,container:string,id:string,cols:number,rows:number,cwd:string|undefined):Promise<void>;
  agentTools(pane:string,cwd?:string):Promise<AgentToolStatus[]>;
  installAgentTool(pane:string,session:string,tool:AgentToolId|'nginx',expectedCommand:string,cols:number,rows:number):Promise<void>;
  approvalVisibility(ticket:string,tabTitle:string,viewing:boolean):Promise<void>;
  onApprovalReminder(listener:(event:ApprovalReminderEvent) => void):() => void;
  workingDirectory(id: string): Promise<string>;
  chooseDirectory(id: string): Promise<string | null>;
  openDiagnostic(cwd: string, location: DiagnosticLocation): Promise<void>;
  reportCompletion(notice: TerminalCompletionNotice, viewing: boolean): Promise<'workbench' | 'native' | 'quiet'>;
  onOpenBlock(listener: (target: TerminalBlockTarget) => void): () => void;
  pathForFile(file: File): string;
  focusWindow(): Promise<void>;
  openWebLink(url: string): Promise<void>;
  storeSshKeys(host:import('./ssh').SshHost):Promise<import('./ssh').SshHost>;
  saveSshPassword(host:import('./ssh').SshHost,password:string):Promise<string>;
  forgetSshPassword(id:string):Promise<void>;
  chooseSshFile(kind:import('./ssh').SshFileKind):Promise<string|null>;
  createSsh(id:string,cols:number,rows:number,host:import('./ssh').SshHost,cwd?:string):Promise<void>;
  createForApproval(ticket:string,id:string,cols:number,rows:number):Promise<void>;
  create(id: string, cols: number, rows: number, directoryFrom?: string, cwd?: string): Promise<void>;
  getWorkspace(): Promise<TerminalWorkspace | null>;
  setWorkspace(workspace: TerminalWorkspace | null): Promise<void>;
  write(id: string, data: string): Promise<void>;
  writeBinary(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  setActive(active: boolean): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
  onReloadRequested(listener: (request: TerminalReloadRequest) => void): () => void;
  confirmReload(force: boolean): Promise<void>;
}

// Shared with Electron so its View menu yields the same keys that the terminal handles.
export function terminalFontShortcut(key: string, shift: boolean): 'larger' | 'smaller' | 'reset' | undefined {
  if (key === '+' || key === '=') return 'larger';
  if (!shift && key === '-') return 'smaller';
  if (!shift && key === '0') return 'reset';
}
