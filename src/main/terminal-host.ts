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

interface Session {
  docker?:PaneDocker;
  remote?: SshConnection;
  performance?: { endpoint: string; sampler: PerformanceSampler; processes:ProcessSampler };
  owner: number;
  process: TerminalProcess;
  exited: Promise<PaneCommandExit>;
  interruptKey:boolean;
  stopping?: Promise<void>;
}

export class TerminalHost {
  private readonly sessions = new Map<string, Session>();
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

  async createSsh(owner:number,id:string,cols:number,rows:number,host:SshHost,cwd?:string,password?:string) {
    this.validateNew(id,cols,rows);
    if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolute(cwd))) throw new Error('远端目录无效。');
    const {app}=require('electron') as typeof import('electron');
    const hook=join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(),'src/main'),'terminal-zsh','.zshenv');
    const remote = new SshConnection(host,hook);
    try {
      const pty=require('node-pty') as typeof import('node-pty');
      const auth = password === undefined ? {} : await remote.passwordEnvironment(password);
      this.validateNew(id,cols,rows);
      const proc=pty.spawn('/usr/bin/ssh',remote.args(cwd),{cols,rows,name:'xterm-256color',env:{...terminalEnvironment(process.env,'/bin/zsh'),...auth}});
      remote.bindPasswordProcess(proc.pid);
      const session=this.track(owner,id,proc,() => remote.close());
      session.remote=remote;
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

  paneProcessReader(owner:number,id:string,remote?:SshConnection) {
    const session=this.owned(owner,id);
    if (session.remote!==remote) throw new Error('窗格与 AI 目标主机不一致。');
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
  dockerRequest(owner:number,pane:string,token:string,request:DockerRequest) {
    return this.dockerTarget(owner,pane,token).request(request);
  }
  async dockerShell(owner:number,pane:string,token:string,container:string,id:string,cols:number,rows:number) {
    const env=await localToolEnvironment();
    const cmd=this.dockerTarget(owner,pane,token).shell(container);
    this.validateNew(id,cols,rows);
    const pty=require('node-pty') as typeof import('node-pty');
    this.track(owner,id,pty.spawn(cmd.file,cmd.args,{cols,rows,env,cwd:homedir(),name:'xterm-256color'}));
  }

  agentTools(owner:number,pane:string,cwd?:string) {
    const session=this.owned(owner,pane);
    return detectAgentTools(session.remote,session.remote ? cwd : shellDirectory(session.process.pid));
  }

  async installAgentTool(owner:number,pane:string,id:string,tool:AgentToolId,expected:string,cols:number,rows:number) {
    const source=this.owned(owner,pane);
    const item=(await detectAgentTools(source.remote)).find(item=>item.id===tool);
    if (!item?.command || item.command!==expected) throw new Error('工具状态已变化，请重新检测。');
    const env=source.remote && !item.release ? process.env : await localToolEnvironment();
    if (this.owned(owner,pane)!==source) throw new Error('原终端会话已结束。');
    this.validateNew(id,cols,rows);
    const pty=require('node-pty') as typeof import('node-pty');
    const binary=source.remote && !item.release ? '/usr/bin/ssh' : '/bin/sh';
    const args=item.release
      ? astReleaseArgs(item.release,source.remote?.binaryInstallArgs(receiveAstBinary) ?? ['/bin/sh','-c',receiveAstBinary])
      : source.remote ? source.remote.toolInstallArgs(item.command) : ['-c',item.command];
    const child=pty.spawn(binary,args,
      {cwd:homedir(),env:terminalEnvironment(env,'/bin/sh'),cols,rows,name:'xterm-256color'});
    this.track(owner,id,child);
  }

  private validateNew(id:string,cols:number,rows:number) {
    if (this.quitting) throw new Error('应用正在退出。');
    if (typeof id !== 'string' || !id.length || id.length > 128 || this.sessions.has(id)) throw new Error('终端标识无效。');
    validateSize(cols, rows);
  }

  async createCommand(owner:number,id:string,cols:number,rows:number,cwd:string,command:string,signal:AbortSignal,remote?:SshConnection) {
    const shell = userInfo().shell || '/bin/zsh';
    const env = terminalEnvironment(remote ? process.env : await readLoginEnvironment(shell,process.env),shell);
    signal.throwIfAborted();
    this.validateNew(id,cols,rows);
    const pty = require('node-pty') as typeof import('node-pty');
    const origin = remote && [...this.sessions.values()].find(s => s.owner === owner && s.remote === remote && !s.stopping);
    if (remote && !origin) throw new Error('原 SSH 连接已关闭。');
    const child = pty.spawn(remote ? '/usr/bin/ssh' : shell,remote ? remote.commandArgs(cwd,command,true) : ['-c',command],
      {cols,rows,cwd:remote ? homedir() : cwd,env,name:'xterm-256color'});
    const session = this.track(owner,id,child);
    session.remote = remote;
    session.performance = origin?.performance;
    const stop = () => { void this.stop(session); };
    signal.addEventListener('abort',stop,{once:true});
    return {exited:session.exited.finally(() => signal.removeEventListener('abort',stop))};
  }

  private track(owner:number,id:string,terminal:TerminalProcess,onExit?:()=>void):Session {
    let resolveExit!: (result:PaneCommandExit) => void;
    const exited = new Promise<PaneCommandExit>(resolve => { resolveExit = resolve; });
    const session:Session = {owner,process:terminal,exited,interruptKey:false};
    this.sessions.set(id,session);
    const output = terminal.onData(data => this.send(owner, { id, type: 'data', data }));
    const exit = terminal.onExit(({ exitCode, signal }) => {
      onExit?.();
      this.sessions.delete(id);
      output.dispose();
      exit.dispose();
      const code = signal ? 128 + signal : exitCode;
      resolveExit({code,closed:!!session.stopping,interruptKey:session.interruptKey});
      this.send(owner, { id, type: 'exit', code });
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
    if (!session.stopping) session.process.resize(cols, rows);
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
    if (session?.owner !== owner || session.remote) return;
    try { return shellDirectory(session.process.pid); } catch { return undefined; }
  }

  setQuitting(value: boolean): void { this.quitting = value; }

  async stopAll(owner?: number): Promise<void> {
    await Promise.all([...this.sessions.values()].filter(s => owner === undefined || s.owner === owner).map(s => this.stop(s)));
  }

  private stop(session: Session): Promise<void> {
    if (!session.stopping) {
      session.process.kill('SIGHUP');
      const timer = setTimeout(() => session.process.kill('SIGKILL'), 1500);
      session.stopping = session.exited.then(() => clearTimeout(timer));
    }
    return session.stopping;
  }
}
