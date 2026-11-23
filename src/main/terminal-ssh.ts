import { tunnelRequestSchema, type SshTunnel, type TunnelRequest } from '../contracts/ssh-tunnel';
import {processProbe} from './terminal-process-list';
import { systemProbe, parseRemoteReading } from './terminal-performance-ssh';
import {paneProcesses} from './terminal-pane-processes';
import { createHash,randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sshHostSchema, sshLabel, type SshHost } from '../contracts/ssh';
import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { readFile } from 'node:fs/promises';
import { probeTools } from './terminal-agent-tools';
import { discoverGlobalRules } from './ai-block-context';
import type { BlockDirectory, SshRuleSource } from '../contracts/ai';

const run = promisify(execFile);
const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
export class SshConnection {
  readonly label:string;
  readonly trusted = new Set<string>();
  private readonly dir:string;
  readonly historyId=randomUUID();
  private readonly integrationDir='/tmp/reipanel-zsh-'+this.historyId;
  private readonly socket:string;
  private readonly options:string[];
  private readonly tunnels=new Map<number,SshTunnel>();
  private readonly changingPorts=new Set<number>();
  private passwordServer?:Server;
  private readonly readScript:string;
  constructor(private readonly host:SshHost, private readonly hook:string) {
    sshHostSchema.parse(host);
    this.label=sshLabel(host);
    this.readScript=readFileSync(join(dirname(hook),'read-project.zsh'),'utf8');
    this.dir=mkdtempSync('/tmp/reipanel-ssh-');
    this.socket=join(this.dir,'mux');
    this.options=[...(host.config ? ['-F',host.config] : []),...(host.port ? ['-p',String(host.port)] : [])];
    if (host.auth?.method === 'key') {
      this.options.push('-o','PreferredAuthentications=publickey','-o','IdentitiesOnly=yes','-i',host.auth.identity);
      if (host.auth.certificate) this.options.push('-o','CertificateFile="'+host.auth.certificate.replace(/["\\]/g,'\\$&')+'"');
    } else if (host.auth?.method === 'password') {
      this.options.push('-o','PreferredAuthentications=password','-o','PasswordAuthentication=yes','-o','NumberOfPasswordPrompts=1','-o','BatchMode=no');
    }
  }
  async passwordEnvironment(secret:string) {
    const server = createServer(socket => {
      socket.on('error',() => {});
      socket.end(secret+'\n');
      secret = '';
      server.close();
    });
    this.passwordServer = server;
    server.listen(join(this.dir,'password'));
    await once(server,'listening');
    return {SSH_ASKPASS:join(dirname(this.hook),'ssh-askpass'),SSH_ASKPASS_REQUIRE:'force',REIPANEL_SSH_AUTH_DIR:this.dir};
  }
  bindPasswordProcess(pid:number) {
    if (this.passwordServer) writeFileSync(join(this.dir,'pid'),String(pid),{mode:0o600});
  }
  close() { if (this.passwordServer?.listening) this.passwordServer.close(); rmSync(this.dir,{force:true,recursive:true}); }
  args(cwd?:string) {
    const script=[
      'set -e',
      ...(cwd ? ['cd ' + quote(cwd) + ' || { cd "$HOME"; echo "原目录不可用，已回到主目录。" >&2; }'] : []),
      readFileSync(join(dirname(this.hook),'ssh-bootstrap.sh'),'utf8'),
      'd='+quote(this.integrationDir), '(umask 077 && mkdir "$d")', 'trap \'rm -rf -- "$d"\' EXIT',
      'echo "$$" > "$d/session.pid"',
      'printf %s ' + quote(readFileSync(this.hook,'utf8')) + ' > "$d/.zshenv"',
      'if [ "${ZDOTDIR+x}" ]; then export REIPANEL_USER_ZDOTDIR="$ZDOTDIR"; fi',
      'REIPANEL_SSH_SESSION=1 ZDOTDIR="$d" zsh -il',
    ].join('\n');
    return [...this.options,'-M','-S',this.socket,'-o','ControlPersist=no','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-tt','--',this.host.target,'sh -c '+quote(script)];
  }
  async tunnelRequest(input:TunnelRequest):Promise<SshTunnel[]> {
    const parsed=tunnelRequestSchema.safeParse(input);
    if(!parsed.success) throw new Error('请输入有效的目标主机和 1 到 65535 之间的端口。');
    const request=parsed.data;
    const list=()=>[...this.tunnels.values()].sort((a,b)=>a.localPort-b.localPort);
    if(request.action==='list') return list();
    const port=request.action==='start' ? request.rule.localPort : request.localPort;
    const existing=this.tunnels.get(port);
    if(this.changingPorts.has(port)) throw new Error('此端口的操作正在进行。');
    if(request.action==='remove') {
      if(existing?.running) throw new Error('请先停止隧道。');
      this.tunnels.delete(port);
      return list();
    }
    const starting=request.action==='start';
    const rule=starting ? request.rule : existing;
    if(!rule || (!starting && !existing?.running)) return list();
    if(starting && existing?.running) throw new Error('该端口已有转发。');
    const host=rule.host.includes(':') ? '['+rule.host+']' : rule.host;
    const spec='127.0.0.1:'+port+':'+host+':'+rule.remotePort;
    this.changingPorts.add(port);
    try {
      await run('/usr/bin/ssh',['-F','/dev/null','-S',this.socket,'-O',starting?'forward':'cancel','-L',spec,'--',this.host.target],{timeout:10000});
      this.tunnels.set(port,{...rule,running:starting});
    } catch (error) {
      const diagnostic=(error as {stderr?:string}).stderr?.trim();
      throw new Error((starting?'启动转发失败':'停止转发失败')+(diagnostic?' · '+diagnostic:'，请检查 SSH 连接。'));
    } finally { this.changingPorts.delete(port); }
    return list();
  }
  private channel(command:string,tty=false) {
    // A missing master must fail, never reconnect to a different endpoint.
    return ['-F','/dev/null','-S',this.socket,'-o','ProxyCommand=/usr/bin/false','-o','BatchMode=yes',tty ? '-tt' : '-T','--',this.host.target,command];
  }
  private toolChannel(script:string,tty=false) {
    const body=quote(script);
    return this.channel('if command -v zsh >/dev/null; then exec zsh -fc '+body+'; else exec sh -c '+body+'; fi',tty);
  }
  transferArgs(script:string,args:string[],tty=false) {
    return this.channel('sh -c '+quote(script)+' -- '+args.map(quote).join(' '),tty);
  }
  async readFileNames(script:string,args:string[]) {
    return (await run('/usr/bin/ssh',this.transferArgs(script,args),{timeout:15000,maxBuffer:4*1024*1024})).stdout;
  }
  async paneProcesses(signal:AbortSignal) {
    const script='cat "$1/session.pid" || exit 1; case "$(uname -s)" in Darwin) exec /bin/ps -A -o pid=,ppid=,ucomm=;; Linux) ps -e -o pid,ppid,comm 2>/dev/null || ps -o pid,ppid,comm;; *) exit 1;; esac';
    const {stdout}=await run('/usr/bin/ssh',this.transferArgs(script,[this.integrationDir]),{signal,timeout:8000,maxBuffer:4*1024*1024});
    const end=stdout.indexOf('\n');
    return paneProcesses(Number(stdout.slice(0,end)),stdout.slice(end+1));
  }
  async processReading() {
    return (await run('/usr/bin/ssh',this.channel('sh -c '+quote(processProbe)),{timeout:8000,maxBuffer:4*1024*1024})).stdout;
  }
  async systemReading() {
    const {stdout} = await run('/usr/bin/ssh', this.channel('sh -c '+quote(systemProbe)), {timeout:8000,maxBuffer:65536});
    return parseRemoteReading(stdout);
  }
  async probeTools(cwd?:string) {
    return (await run('/usr/bin/ssh',this.toolChannel('set -- '+quote(cwd ?? '')+'\n'+probeTools),{timeout:10000,maxBuffer:32768})).stdout;
  }
  runUtility(cwd:string,script:string,args:string[],signal:AbortSignal,login=false) {
    this.requireTrust(cwd);
    const command=(login?'zsh -lc ':'zsh -fc ')+quote(script)+' -- '+args.map(quote).join(' ');
    return run('/usr/bin/ssh',this.channel(command),{signal,timeout:15000,maxBuffer:256*1024});
  }
  binaryInstallArgs(script:string) {
    return ['/usr/bin/ssh',...this.channel('sh -c '+quote(script))];
  }
  toolInstallArgs(command:string) {
    return this.toolChannel(command,true);
  }
  private projectCommand(args:string[]) {
    return this.channel('zsh -fc ' + quote(this.readScript) + ' -- ' + args.map(quote).join(' '));
  }
  private async query(args:string[],signal?:AbortSignal) {
    const {stdout}=await run('/usr/bin/ssh',this.projectCommand(args),
      {signal, timeout:15000,maxBuffer:256*1024}).catch((error) => {
        if (error.code === 6) throw new Error('远端未找到 rg 或 git，无法搜索。可用 list_directory 和 read_file 查看项目。');
        if (error.code === 5) throw new Error('远端搜索未完成，请检查表达式和目录读取权限。');
        if ([2,3,4].includes(error.code)) throw new Error('远端路径不存在、不可读或超出工作目录。请用 list_directory 查看相对路径。');
        throw new Error('SSH 未能完成远端查询，请检查连接。');
      });
    return stdout;
  }
  private requireTrust(cwd:string) {
    if (!this.trusted.has(cwd)) throw new Error('请先信任此 SSH 主机和目录。');
  }
  async openEdit(cwd:string, path:string, signal:AbortSignal) {
    this.requireTrust(cwd);
    const {stdout} = await run('/usr/bin/ssh',this.projectCommand([cwd,'snapshot',path]), {
      encoding:'buffer',signal,timeout:15000,maxBuffer:1024*1024+8192,
    }).catch(() => { throw new Error('无法读取远端文件。请选择信任目录内不超过 1 MiB 的普通文件。'); });
    const separator = stdout.indexOf(0);
    if (separator < 1) throw new Error('远端未返回有效文件路径。');
    const relative = stdout.subarray(0,separator).toString();
    const bytes = stdout.subarray(separator+1);
    const hash = (data:Buffer) => createHash('sha256').update(data).digest('hex');
    const save = async (updated:string) => {
      this.requireTrust(cwd);
      const next = Buffer.from(updated);
      const args = this.projectCommand([cwd,'apply',path,relative,hash(bytes),hash(next)]);
      const operation = run('/usr/bin/ssh',args,{signal,timeout:30000});
      // SSH's exit status reports early channel closure as well as remote validation failures.
      operation.child.stdin?.on('error',() => {}).end(next);
      await operation.catch(() => { throw new Error('远端补丁未获确认，请检查连接并重新读取原文。'); });
    };
    return {relative,bytes,save};
  }
  commandArgs(cwd:string, command:string, tty:boolean) {
    this.requireTrust(cwd);
    const script = 'builtin cd -P -- "$1" && [[ $PWD = "$1" ]] && eval "$2"';
    return this.channel('zsh -lc '+quote(script)+' -- '+quote(cwd)+' '+quote(command),tty);
  }
  spawnRerun(cwd:string, command:string) {
    return spawn('/usr/bin/ssh',this.commandArgs(cwd,command,false),
      {detached:true,stdio:['ignore','pipe','pipe']});
  }
  async directory(cwd:string,source:SshRuleSource='remote'):Promise<BlockDirectory> {
    const [canonical,...rules]=(await this.query([cwd,'inspect','','',source])).split('\0');
    if (!canonical?.startsWith('/')) throw new Error('远端未返回有效目录。');
    return {cwd:canonical,rules:rules.filter(Boolean),localRules:source==='mac' ? await discoverGlobalRules() : undefined,trusted:this.trusted.has(canonical),remoteHost:this.label};
  }
  async rules(directory:BlockDirectory,source:SshRuleSource='remote') {
    const {cwd} = directory;
    if (!this.trusted.has(cwd)) throw new Error('请先信任此 SSH 主机和目录。');
    const [canonical,...contents]=(await this.query([cwd,'inspect','','rules',source])).split('\0');
    if (canonical!==cwd) throw new Error('SSH 目录已变化。');
    const rules=await Promise.all((directory.localRules ?? []).map(async path => ({source:'mac',path,text:await readFile(path,'utf8')})));
    for (let i=0; i+1<contents.length; i+=2) rules.push({source:'remote',path:contents[i]!,text:contents[i+1]!});
    return JSON.stringify(rules);
  }
  async projectTool(cwd:string,call:ToolCall,signal:AbortSignal):Promise<ToolResultMessage> {
    const result={role:'toolResult' as const,toolCallId:call.id,toolName:call.name,timestamp:Date.now()};
    try {
      this.requireTrust(cwd);
      if (!['list_directory','read_file','search_text'].includes(call.name) || typeof call.arguments.path!=='string') throw new Error('无效的远端只读请求。');
      // Models may echo the absolute workspace path from the prompt. The remote
      // helper checks the resolved target, including symlinks, within this cwd.
      const prefix = cwd.endsWith('/') ? cwd : cwd + '/';
      const input = call.arguments.path;
      const relative = input === cwd || input === prefix ? '.' : input.startsWith(prefix) ? input.slice(prefix.length) : input;
      const args = [cwd,call.name,relative];
      if (call.name === 'search_text') {
        const pattern = call.arguments.pattern;
        if (typeof pattern !== 'string' || !pattern.trim() || pattern.includes('\0')) throw new Error('需要搜索表达式。');
        args.push(pattern);
      }
      if (call.name === 'read_file' && call.arguments.line !== undefined) {
        const line = call.arguments.line;
        if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) throw new Error('源码行号须为正整数。');
        args.push(String(line));
      }
      const text=await this.query(args,signal);
      if (text.includes('\0')) throw new Error('需要普通文本文件。');
      return {...result,isError:false,content:[{type:'text',text}]};
    } catch (err) { return {...result,isError:true,content:[{type:'text',text:String(err)}]}; }
  }
}
