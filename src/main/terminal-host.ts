import {openRemoteLog} from './terminal-file-transfer';
import type {RemoteLogChunk} from '../contracts/terminal';
import {diskMounts,startDiskScan} from './terminal-disk';
import {listListeningPorts} from './listening-ports';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import type { BackgroundSnapshot, BackgroundTask, BatchTarget } from '../contracts/terminal-background';
import type { RemoteShell } from './terminal-remote-shell';
import {PanePm2} from './terminal-pm2';
import {PaneGit} from './terminal-git';
import {requestCron} from './terminal-cron';
import type {CronRequest} from '../contracts/terminal-cron';
import {changeSystemService,listSystemServices,PaneServiceJournal} from './terminal-system-services';
import {requestFirewall} from './terminal-firewall';
import type {FirewallRequest} from '../contracts/terminal-firewall';
import {PaneNginx} from './terminal-nginx';
import {PaneNginxCertificates} from './terminal-nginx-certificate';
import type {NginxCertificateOperation} from '../contracts/terminal-nginx-certificate';
import type {NginxRequest} from '../contracts/terminal-nginx';
import {parseSoftware,softwareProbe,softwarePath} from './terminal-software';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {environmentToolIds} from '../contracts/terminal';
import { PaneDocker } from './terminal-docker';
import type { DockerRequest } from '../contracts/terminal-docker';
import {localPaneProcesses} from './terminal-pane-processes';
import {ProcessSampler,readMacProcesses} from './terminal-process-list';
import { PerformanceSampler,readMac } from './terminal-performance';
import { sshEndpoint } from '../contracts/ssh';
import { SshConnection } from './terminal-ssh';
import type { SshHost } from '../contracts/ssh';
import { homedir, userInfo } from 'node:os';
import { accessSync, constants, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { IPty } from 'node-pty';
import { astReleaseArgs, receiveAstBinary } from './terminal-ast-release';
import { detectAgentTools, localToolEnvironment } from './terminal-agent-tools';
import type { AgentToolId, TerminalEvent } from '../contracts/terminal';
import type { PaneCommandExit } from '../contracts/ai';
import { readLoginEnvironment, shellEnvironment } from './service-shell';

type TerminalProcess = Pick<IPty, 'pid' | 'onData' | 'onExit' | 'write' | 'resize' | 'kill'>;
export type SpawnTerminal = (cols: number, rows: number, cwd: string) => TerminalProcess;

function shellDirectory(pid: number): string {
  return require(join(__dirname, '../native/terminal-cwd.node'))(pid);
}

export function terminalEnvironment(base: NodeJS.ProcessEnv, shell: string): NodeJS.ProcessEnv {
  const env = shellEnvironment(base, shell);
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'reiPanel';
  delete env.TERM_PROGRAM_VERSION;
  // GUI apps launched from Finder often have no locale. Preserve the user's selected language if set.
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
  // Oh My Zsh's synchronous "ls -G ." probe can scan home through an existing ls alias before the first prompt.
  if (basename(shell) === 'zsh') env.DISABLE_LS_COLORS ??= 'true';
  return env;
}

function startShell(cols: number, rows: number, cwd: string): TerminalProcess {
  // Load the native binding only when the desktop terminal is first used.
  const pty = require('node-pty') as typeof import('node-pty');
  const shell = userInfo().shell || '/bin/zsh';
  const env = terminalEnvironment(process.env, shell);
  if (basename(shell) === 'zsh') {
    const { app } = require('electron') as typeof import('electron');
    if (env.ZDOTDIR !== undefined) env.REIPANEL_USER_ZDOTDIR = env.ZDOTDIR;
    else delete env.REIPANEL_USER_ZDOTDIR;
    env.ZDOTDIR = app.isPackaged ? join(process.resourcesPath, 'terminal-zsh') : join(app.getAppPath(), 'src/main/terminal-zsh');
  }
  // A terminal is interactive by virtue of its PTY. Login mode loads the user's usual environment.
  return pty.spawn(shell, ['-l'], { cwd, env, cols, rows, name: 'xterm-256color' });
}

function validateSize(cols: number, rows: number): void {
  if (![cols, rows].every(value => Number.isInteger(value) && value > 0 && value <= 65535)) {
    throw new Error('终端尺寸无效。');
  }
}

export function integrationHook() {
  const {app}=require('electron') as typeof import('electron');
  return join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(),'src/main'),'terminal-zsh','.zshenv');
}

interface Session {
  id:string;
  background?:boolean;
  stopRemoteJob?:()=>Promise<boolean>;
  remoteStopConfirmed?:boolean;
  fileLog?:ReturnType<typeof openRemoteLog>;
  diskScan?:ReturnType<typeof startDiskScan>;
  docker?:PaneDocker;
  pm2?:PanePm2;
  git?:PaneGit;
  nginx?:PaneNginx;
  journal?:PaneServiceJournal;
  containerShell?:{target:PaneDocker;id:string};
  agentTarget?: RemoteShell;
  remote?: SshConnection;
  performance?: { endpoint: string; sampler: PerformanceSampler; processes:ProcessSampler };
  owner: number;
  process: TerminalProcess;
  exited: Promise<PaneCommandExit>;
  interruptKey:boolean;
  stopping?: Promise<void>;
}

interface BackgroundEntry {
  owner:number; pane:string; task:BackgroundTask; output:string; truncated:boolean;
}

function validateBackground(cwd:string,command:string) {
  if(typeof command!=='string' || !command.trim() || command.includes('\0') || command.length>65536) throw new Error('后台命令无效。');
  if(typeof cwd!=='string' || !isAbsolute(cwd) || cwd.includes('\0')) throw new Error('工作目录无效。');
}

export class TerminalHost {
  private readonly sessions = new Map<string, Session>();
  private readonly backgroundTasks=new Map<string,BackgroundEntry>();
  private quitting = false;
  private readonly macPerformance=new PerformanceSampler();
  private readonly macProcesses=new ProcessSampler();

  constructor(private readonly send: (owner: number, event: TerminalEvent) => void,
    private readonly spawn: SpawnTerminal = startShell) {}

  create(owner: number, id: string, cols: number, rows: number, directoryFrom?: string, restoredCwd?: string): void {
    this.validateNew(id,cols,rows);
    let cwd = homedir();
    if (directoryFrom !== undefined) {
      const source = this.owned(owner, directoryFrom);
      cwd = shellDirectory(source.process.pid);
    } else if (restoredCwd !== undefined) {
      if (typeof restoredCwd !== 'string' || !isAbsolute(restoredCwd)) throw new Error('恢复目录无效。');
      try {
        accessSync(restoredCwd, constants.X_OK);
        if (statSync(restoredCwd).isDirectory()) cwd = restoredCwd;
      } catch { /* A moved or unavailable directory reopens at home. */ }
    }
    this.track(owner,id,this.spawn(cols,rows,cwd));
  }

  async createSsh(owner:number,id:string,cols:number,rows:number,host:SshHost,cwd?:string,password?:string,jumpPassword?:string) {
    this.validateNew(id,cols,rows);
    if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolute(cwd))) throw new Error('远端目录无效。');
    const hook=integrationHook();
    const remote = new SshConnection(host,hook);
    try {
      const pty=require('node-pty') as typeof import('node-pty');
      await remote.prepareJump(jumpPassword);
      const auth = password === undefined ? {} : await remote.passwordEnvironment(password);
      this.validateNew(id,cols,rows);
      const proc=pty.spawn('/usr/bin/ssh',remote.args(cwd),{cols,rows,name:'xterm-256color',env:{...terminalEnvironment(process.env,'/bin/zsh'),...auth}});
      remote.bindPasswordProcess(proc.pid);
      const session=this.track(owner,id,proc,() => remote.close());
      session.remote=remote;
      session.agentTarget=remote;
      const endpoint=JSON.stringify([sshEndpoint(host),host.auth]);
      session.performance=[...this.sessions.values()].find(other=>other.performance?.endpoint===endpoint)?.performance
        ?? {endpoint,sampler:new PerformanceSampler(),processes:new ProcessSampler()};
    } catch (error) { remote.close(); throw error; }
  }
  remote(owner:number,id:string) {
    const connection=this.owned(owner,id).remote;
    if (!connection) throw new Error('这不是远端 SSH 会话。');
    return connection;
  }

  async reconnectedTransfer(owner:number,previous:SshConnection) {
    for(const session of this.sessions.values()){
      const connection=session.remote;
      if(session.owner===owner && !session.stopping && connection && connection!==previous
        && connection.transferEndpoint===previous.transferEndpoint && await connection.transportAvailable())return connection;
    }
  }

  agentConnection(owner:number,id:string) {
    const target=this.owned(owner,id).agentTarget;
    if(!target) throw new Error('此执行环境已不可用。');
    return target;
  }

  paneProcessReader(owner:number,id:string,remote?:RemoteShell) {
    const session=this.owned(owner,id);
    if (session.agentTarget!==remote) throw new Error('窗格与 AI 目标主机不一致。');
    return async (signal:AbortSignal)=>{
      if (this.owned(owner,id)!==session) throw new Error('原终端会话已结束。');
      return remote ? remote.paneProcesses(signal) : localPaneProcesses(session.process.pid,signal);
    };
  }
  processes(owner:number,id:string|undefined,seconds:number) {
    if (id===undefined) return this.macProcesses.sample(seconds,readMacProcesses);
    const session=this.owned(owner,id), remote=session.remote;
    if (!remote || !session.performance) throw new Error('远端会话不可用。');
    return session.performance.processes.sample(seconds,()=>remote.processReading());
  }
  performance(owner:number,id:string|undefined,seconds:number) {
    if (id===undefined) return this.macPerformance.sample(seconds,readMac);
    const session=this.owned(owner,id);
    const remote=session.remote;
    if (!remote || !session.performance) throw new Error('远端会话不可用。');
    return session.performance.sampler.sample(seconds,()=>remote.systemReading());
  }

  backgroundSnapshot(owner:number,id?:string):BackgroundSnapshot {
    const entries=[...this.backgroundTasks.values()].filter(entry=>entry.owner===owner);
    const entry=id && this.backgroundTasks.get(id);
    return {tasks:entries.map(e=>e.task).reverse(),log:entry && entry.owner===owner
      ? {id:entry.task.id,output:stripVTControlCharacters(entry.output).replaceAll('\r\n','\n'),truncated:entry.truncated} : undefined};
  }

  async startBackground(owner:number,pane:string,cwd:string,command:string) {
    validateBackground(cwd,command);
    const source=this.owned(owner,pane);
    const entry=this.backgroundEntry(source,cwd,command);
    await this.launchBackground(source,entry);
    return entry.task.id;
  }

  private backgroundEntry(source:Session,cwd:string,command:string):BackgroundEntry {
    return {owner:source.owner,pane:source.id,output:'',truncated:false,
      task:{id:randomUUID(),host:source.agentTarget?.label ?? '本机 Mac',cwd,command,started:Date.now(),status:'running'}};
  }

  async startBackgroundBatch(owner:number,name:string,targets:BatchTarget[],command:string) {
    if(typeof name!=='string' || !name.trim() || !Array.isArray(targets) || !targets.length) throw new Error('请选择 SSH 主机。');
    const id=randomUUID();
    const seen=new Set<SshConnection>();
    const jobs=targets.map(({pane,cwd})=>{
      validateBackground(cwd,command);
      const source=this.owned(owner,pane);
      if(!source.remote || source.remote!==source.agentTarget || seen.has(source.remote)) throw new Error('请选择独立的 SSH 主机。');
      seen.add(source.remote);
      const entry=this.backgroundEntry(source,cwd,command);
      entry.task.batch={id,name,attempt:1};
      return {source,entry};
    });
    await Promise.all(jobs.map(({source,entry})=>this.launchBatchTarget(source,entry)));
    return jobs[0]!.entry.task.id;
  }

  async retryBackground(owner:number,id:string) {
    const entry=this.backgroundTasks.get(id);
    if(!entry || entry.owner!==owner || !entry.task.batch || entry.task.status!=='failed') throw new Error('只能重试本窗口中已失败的主机。');
    const source=this.owned(owner,entry.pane);
    if(!source.remote || source.remote!==source.agentTarget || source.remote.label!==entry.task.host) throw new Error('原 SSH 连接已关闭。');
    entry.task.batch.attempt++;
    entry.task.status='running';
    entry.task.started=Date.now();
    delete entry.task.code;
    entry.output='';entry.truncated=false;
    await this.launchBatchTarget(source,entry);
  }

  private async launchBatchTarget(source:Session,entry:BackgroundEntry) {
    try {await this.launchBackground(source,entry);}
    catch(error) {
      entry.task.status='failed';
      entry.output=error instanceof Error ? error.message : String(error);
      this.backgroundTasks.set(entry.task.id,entry);
      this.trimBackground(entry.owner);
    }
  }

  private trimBackground(owner:number) {
    const finished=[...this.backgroundTasks.values()].filter(e=>e.owner===owner && !['running','stopping'].includes(e.task.status));
    for(const old of finished.slice(0,Math.max(0,finished.length-50))) this.backgroundTasks.delete(old.task.id);
  }

  private async launchBackground(source:Session,entry:BackgroundEntry) {
    const {owner,pane,task}=entry;
    const {id,cwd,command}=task;
    const remote=source.agentTarget;
    const shell=userInfo().shell || '/bin/sh';
    const env=terminalEnvironment(remote?.env ?? await localToolEnvironment(),shell);
    if(this.owned(owner,pane)!==source || source.stopping) throw new Error('来源窗格已关闭。');
    this.validateNew(id,100,30);
    const pty=require('node-pty') as typeof import('node-pty');
    const job=remote?.prepareJob(cwd,command,true);
    const args=job?.args ?? ['-lc',command];
    const child=pty.spawn(remote?.binary ?? shell,args,{env,cwd:remote ? homedir() : cwd,cols:100,rows:30,name:'xterm-256color'});
    const release=remote?.retainTransport?.();
    this.backgroundTasks.set(id,entry);
    const session=this.track(owner,id,child,undefined,data=>{
      entry.output+=data;
      if(entry.output.length>65536) {entry.output=entry.output.slice(-65536);entry.truncated=true;}
    });
    session.background=true;
    session.stopRemoteJob=job?.stop;
    void session.exited.then(async({code,closed})=>{
      await session.stopping;
      release?.();
      if(!closed || !job)task.code=code;
      task.status=closed ? session.remoteStopConfirmed===false?'unconfirmed':'stopped' : code===0 ? 'succeeded' : 'failed';
      this.trimBackground(owner);
    });
  }

  async stopBackground(owner:number,id:string) {
    const entry=this.backgroundTasks.get(id);
    if(!entry || entry.owner!==owner) throw new Error('找不到此窗口的任务。');
    const session=this.sessions.get(id);
    if(session) {entry.task.status='stopping';await this.stop(session);}
  }

  async openDocker(owner:number,pane:string,cwd?:string,context?:string) {
    const session=this.owned(owner,pane);
    const docker=new PaneDocker(session.remote,session.remote ? cwd : this.workingDirectory(owner,pane));
    session.docker=docker;
    return docker.open(context);
  }
  private dockerTarget(owner:number,pane:string,token:string) {
    const docker=this.owned(owner,pane).docker;
    if (!docker || docker.token!==token) throw new Error('容器工作区已关闭，请重新打开。');
    return docker;
  }
  dockerLogEvidence(owner:number,pane:string,token:string,revision:string) {
    return this.dockerTarget(owner,pane,token).logEvidence(revision);
  }
  dockerRequest(owner:number,pane:string,token:string,request:DockerRequest) {
    return this.dockerTarget(owner,pane,token).request(request);
  }
  async dockerShell(owner:number,pane:string,token:string,container:string,id:string,cols:number,rows:number,cwd?:string) {
    const env=await localToolEnvironment();
    const parent=this.owned(owner,pane).containerShell;
    const target=parent ? parent.target : this.dockerTarget(owner,pane,token);
    if(parent && (target.token!==token || parent.id!==container)) throw new Error('容器会话与目标不一致。');
    const connection=target.connection(container,integrationHook(),env);
    const cmd=connection.shell(cwd);
    this.validateNew(id,cols,rows);
    const pty=require('node-pty') as typeof import('node-pty');
    const child=pty.spawn(cmd.file,cmd.args,{cols,rows,env,cwd:homedir(),name:'xterm-256color'});
    const session=this.track(owner,id,child,connection.retainTransport());
    session.containerShell={target,id:container};
    session.agentTarget=connection;
  }

  pm2(owner:number,pane:string) {
    const source=this.owned(owner,pane);
    return source.pm2 ??= new PanePm2(source.agentTarget);
  }
  git(owner:number,pane:string) {
    const source=this.owned(owner,pane);
    return source.git ??= new PaneGit(source.agentTarget, () => {
      try { return shellDirectory(source.process.pid); } catch { return undefined; }
    });
  }
  private sshTarget(owner:number,pane:string) {
    const source=this.owned(owner,pane);
    if(!source.remote || source.containerShell)throw new Error('请选择已连接的 SSH 窗格。');
    return source.remote;
  }
  cron(owner:number,pane:string,request:CronRequest) {return requestCron(this.sshTarget(owner,pane),request);}
  systemServices(owner:number,pane:string) {return listSystemServices(this.sshTarget(owner,pane));}
  changeService(owner:number,pane:string,unit:string,action:import('../contracts/terminal-system-services').ServiceAction,password?:string) {
    return changeSystemService(this.sshTarget(owner,pane),unit,action,password);
  }
  serviceJournal(owner:number,pane:string) {
    const source=this.owned(owner,pane);
    return source.journal ??= new PaneServiceJournal(this.sshTarget(owner,pane));
  }
  firewall(owner:number,pane:string,request:FirewallRequest,password?:string) {
    return requestFirewall(this.sshTarget(owner,pane),request,password);
  }
  async readRemoteLog(owner:number,pane:string,cwd:string,name:string,token:string,follow:boolean,send:(chunk:RemoteLogChunk)=>void) {
    const session=this.owned(owner,pane);
    if(typeof token!=='string' || typeof follow!=='boolean')throw new Error('日志请求无效。');
    session.fileLog?.stop();
    const log=openRemoteLog(this.sshTarget(owner,pane),cwd,name,token,follow,send);
    session.fileLog=log;
    try {await log.closed;} finally {if(session.fileLog===log)session.fileLog=undefined;}
  }
  stopRemoteLog(owner:number,pane:string,token:string) {
    const log=this.owned(owner,pane).fileLog;
    if(log?.token===token)log?.stop();
  }
  diskMounts(owner:number,pane:string) {
    return diskMounts(this.machinePane(owner,pane).remote);
  }
  async scanDisk(owner:number,pane:string,path:string) {
    const session=this.machinePane(owner,pane);
    if(session.diskScan)throw new Error('当前窗格已有目录扫描正在运行。');
    const scan=startDiskScan(path,session.remote);
    session.diskScan=scan;
    try {return await scan.result;} finally {session.diskScan=undefined;}
  }
  cancelDisk(owner:number,pane:string) {
    this.machinePane(owner,pane).diskScan?.cancel();
  }
  listeningPorts(owner:number,pane:string) {
    return listListeningPorts(this.machinePane(owner,pane).remote);
  }
  private machinePane(owner:number,pane:string) {
    const source=this.owned(owner,pane);
    if(source.containerShell)throw new Error('请选择本机或 SSH 窗格。');
    return source;
  }
  nginx(owner:number,pane:string) {
    const source=this.machinePane(owner,pane);
    return source.nginx ??= new PaneNginx(source.remote);
  }
  nginxCertificates(owner:number,pane:string) {
    return new PaneNginxCertificates(this.machinePane(owner,pane).remote);
  }
  nginxCertificateRun(owner:number,pane:string,id:string,request:NginxCertificateOperation,cols:number,rows:number) {
    return this.nginxTerminal(owner,pane,id,this.nginxCertificates(owner,pane).operation(request),cols,rows);
  }
  nginxApply(owner:number,pane:string,id:string,request:Extract<NginxRequest,{kind:'apply'}>,cols:number,rows:number) {
    return this.nginxTerminal(owner,pane,id,this.nginx(owner,pane).elevatedApply(request),cols,rows);
  }
  private async nginxTerminal(owner:number,pane:string,id:string,launch:ReturnType<PaneNginx['elevatedApply']>,cols:number,rows:number) {
    const source=this.owned(owner,pane);
    const cmd=await launch;
    if(this.owned(owner,pane)!==source)throw new Error('原终端会话已结束。');
    this.validateNew(id,cols,rows);
    const pty=require('node-pty') as typeof import('node-pty');
    this.track(owner,id,pty.spawn(cmd.file,cmd.args,{cols,rows,env:cmd.env,cwd:homedir(),name:'xterm-256color'}));
  }
  async agentTools(owner:number,pane:string,cwd?:string) {
    const session=this.owned(owner,pane);
    const [tools,software]=await Promise.all([
      detectAgentTools(session.remote,session.remote ? cwd : shellDirectory(session.process.pid)),
      session.remote ? session.remote.readFileNames(softwareProbe,[]) :
        promisify(execFile)('/bin/sh',['-c',softwareProbe],{env:await localToolEnvironment(),timeout:15000}).then(result=>result.stdout)
    ]);
    return [...tools,...parseSoftware(software)];
  }

  async installAgentTool(owner:number,pane:string,id:string,tool:AgentToolId|'nginx',expected:string,cols:number,rows:number) {
    const source=this.owned(owner,pane);
    let item:{command?:string;release?:string}|undefined;
    if(tool==='nginx'){
      const status=await this.nginx(owner,pane).request({kind:'status'});
      if(status.kind==='status' && !status.installed)item={command:status.installCommand};
    }else{
      item=(await this.agentTools(owner,pane)).find(item=>item.id===tool);
    }
    if (!item?.command || item.command!==expected) throw new Error('工具状态已变化，请重新检测。');
    const env=source.remote && !item.release ? process.env : await localToolEnvironment();
    if (this.owned(owner,pane)!==source) throw new Error('原终端会话已结束。');
    this.validateNew(id,cols,rows);
    const pty=require('node-pty') as typeof import('node-pty');
    const binary=source.remote && !item.release ? '/usr/bin/ssh' : '/bin/sh';
    const command=environmentToolIds.some(id=>id===tool) ? softwarePath+item.command : item.command;
    const args=item.release
      ? astReleaseArgs(item.release,source.remote?.binaryInstallArgs(receiveAstBinary) ?? ['/bin/sh','-c',receiveAstBinary])
      : source.remote ? source.remote.toolInstallArgs(command) : ['-c',command];
    const child=pty.spawn(binary,args,
      {cwd:homedir(),env:terminalEnvironment(env,'/bin/sh'),cols,rows,name:'xterm-256color'});
    this.track(owner,id,child);
  }

  private validateNew(id:string,cols:number,rows:number) {
    if (this.quitting) throw new Error('应用正在退出。');
    if (typeof id !== 'string' || !id.length || id.length > 128 || this.sessions.has(id)) throw new Error('终端标识无效。');
    validateSize(cols, rows);
  }

  async createCommand(owner:number,id:string,cols:number,rows:number,cwd:string,command:string,signal:AbortSignal,remote?:RemoteShell) {
    const shell = userInfo().shell || '/bin/zsh';
    const env = terminalEnvironment(remote ? process.env : await readLoginEnvironment(shell,process.env),shell);
    signal.throwIfAborted();
    this.validateNew(id,cols,rows);
    const pty = require('node-pty') as typeof import('node-pty');
    const origin = remote && [...this.sessions.values()].find(s => s.owner === owner && s.agentTarget === remote && !s.stopping);
    if (remote && !origin) throw new Error('来源终端会话已关闭。');
    const child = pty.spawn(remote?.binary ?? shell,remote ? remote.commandArgs(cwd,command,true) : ['-c',command],
      {cols,rows,cwd:remote ? homedir() : cwd,env:remote?.env ?? env,name:'xterm-256color'});
    const session = this.track(owner,id,child,remote?.retainTransport?.());
    session.agentTarget = remote;
    session.remote = origin?.remote;
    session.containerShell = origin?.containerShell;
    session.performance = origin?.performance;
    const stop = () => { void this.stop(session); };
    signal.addEventListener('abort',stop,{once:true});
    return {exited:session.exited.finally(() => signal.removeEventListener('abort',stop))};
  }

  private track(owner:number,id:string,terminal:TerminalProcess,onExit?:()=>void,onData?:(data:string)=>void):Session {
    let resolveExit!: (result:PaneCommandExit) => void;
    const exited = new Promise<PaneCommandExit>(resolve => { resolveExit = resolve; });
    const session:Session = {id,owner,process:terminal,exited,interruptKey:false};
    this.sessions.set(id,session);
    const output = terminal.onData(onData ?? (data => this.send(owner, { id, type: 'data', data })));
    const exit = terminal.onExit(({ exitCode, signal }) => {
      session.fileLog?.stop();
      session.diskScan?.cancel();
      session.pm2?.dispose();
      const routeError=exitCode===255 ? session.remote?.jumpFailure() : undefined;
      onExit?.();
      this.sessions.delete(id);
      if (
        session.containerShell &&
        session.agentTarget &&
        ![...this.sessions.values()].some(other => other.agentTarget === session.agentTarget)
      ) {
        session.agentTarget.closePersistent();
      }
      output.dispose();
      exit.dispose();
      const code = signal ? 128 + signal : exitCode;
      resolveExit({code,closed:!!session.stopping,interruptKey:session.interruptKey});
      this.send(owner, { id, type: 'exit', code,...(routeError?{routeError}:{}) });
    });
    return session;
  }

  write(owner: number, id: string, data: string, binary = false): void {
    if (typeof data !== 'string') throw new Error('终端输入无效。');
    const session = this.owned(owner, id);
    // xterm's legacy mouse protocol encodes coordinates as one byte per JS character.
    if (!binary && data) session.interruptKey = data === '\x03';
    if (!session.stopping) session.process.write(binary ? Buffer.from(data, 'latin1') : data);
  }

  resize(owner: number, id: string, cols: number, rows: number): void {
    validateSize(cols, rows);
    const session = this.owned(owner, id);
    if (session.stopping) return;
    try { session.process.resize(cols, rows); }
    catch (error) {
      // node-pty can close the FD before it delivers onExit.
      if (!(error instanceof Error && error.message === 'ioctl(2) failed, EBADF')) throw error;
    }
  }

  close(owner: number, id: string): Promise<void> {
    const session = this.owned(owner, id);
    return this.stop(session);
  }

  private owned(owner: number, id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) throw new Error('终端已关闭或不属于当前窗口。');
    return session;
  }

  summary() {
    return Array.from(this.sessions.values(), session => ({
      projectName: '终端', name: 'Shell · ' + session.process.pid, orphan: false,
    }));
  }

  countForWindow(owner: number): number {
    return [...this.sessions.values()].filter(session => session.owner === owner).length;
  }

  workingDirectory(owner: number, id: string): string | undefined {
    const session = this.sessions.get(id);
    if (session?.owner !== owner || session.remote || session.containerShell) return;
    try { return shellDirectory(session.process.pid); } catch { return undefined; }
  }

  setQuitting(value: boolean): void { this.quitting = value; }

  async stopAll(owner?: number): Promise<void> {
    const sessions=()=>[...this.sessions.values()].filter(s => owner === undefined || s.owner === owner);
    // Remote stop requests use the SSH master owned by the source pane.
    await Promise.all(sessions().filter(s=>s.stopRemoteJob).map(s=>this.stop(s)));
    await Promise.all(sessions().map(s=>this.stop(s)));
    for (const [id,entry] of this.backgroundTasks) {
      if(owner===undefined || entry.owner===owner) this.backgroundTasks.delete(id);
    }
  }

  private stop(session: Session): Promise<void> {
    if(session.stopRemoteJob){
      session.stopping ??= session.stopRemoteJob().then(async confirmed=>{
        session.remoteStopConfirmed=confirmed;
        if(!confirmed && this.sessions.get(session.id)===session){
          session.process.write('\x03');
          await Promise.race([session.exited,new Promise(resolve=>setTimeout(resolve,800))]);
        }
        if(this.sessions.get(session.id)===session)session.process.kill('SIGKILL');
        await session.exited;
      });
      return session.stopping;
    }
    if (!session.stopping) {
      // Deliver Ctrl+C to the foreground process group, including across an SSH PTY.
      const hangup=session.background ? setTimeout(()=>session.process.kill('SIGHUP'),800) : undefined;
      if(session.background) session.process.write('\x03');
      else session.process.kill('SIGHUP');
      const timer = setTimeout(() => session.process.kill('SIGKILL'), 1500);
      session.stopping = session.exited.then(() => {clearTimeout(timer);clearTimeout(hangup);});
    }
    return session.stopping;
  }
}
