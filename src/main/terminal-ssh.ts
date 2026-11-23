import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sshHostSchema, sshLabel, type SshHost } from '../contracts/ssh';
import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import type { BlockDirectory } from '../contracts/ai';

const run = promisify(execFile);
const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
export class SshConnection {
  readonly label:string;
  readonly trusted = new Set<string>();
  private readonly dir:string;
  private readonly socket:string;
  private readonly options:string[];
  private readonly readScript:string;
  constructor(private readonly host:SshHost, private readonly hook:string) {
    sshHostSchema.parse(host);
    this.label=sshLabel(host);
    this.readScript=readFileSync(join(dirname(hook),'read-project.zsh'),'utf8');
    this.dir=mkdtempSync('/tmp/reipanel-ssh-');
    this.socket=join(this.dir,'mux');
    this.options=[...(host.config ? ['-F',host.config] : []),...(host.port ? ['-p',String(host.port)] : [])];
  }
  close() { rmSync(this.dir,{force:true,recursive:true}); }
  args(cwd?:string) {
    const script=[
      'set -e', 'command -v zsh >/dev/null || { echo "远端需要安装 zsh" >&2; exit 1; }',
      'd=$(mktemp -d)', 'trap \'rm -rf -- "$d"\' EXIT',
      'printf %s ' + quote(readFileSync(this.hook,'utf8')) + ' > "$d/.zshenv"',
      'if [ "${ZDOTDIR+x}" ]; then export REIPANEL_USER_ZDOTDIR="$ZDOTDIR"; fi',
      ...(cwd ? ['cd ' + quote(cwd) ] : []), 'REIPANEL_SSH_SESSION=1 ZDOTDIR="$d" zsh -il',
    ].join('\n');
    return [...this.options,'-M','-S',this.socket,'-o','ControlPersist=no','-tt','--',this.host.target,'sh -c '+quote(script)];
  }
  private channel(command:string) {
    // A missing master must fail, never reconnect to a different endpoint.
    return ['-F','/dev/null','-S',this.socket,'-o','ProxyCommand=/usr/bin/false','-o','BatchMode=yes','-T','--',this.host.target,command];
  }
  private projectCommand(args:string[]) {
    return this.channel('zsh -fc ' + quote(this.readScript) + ' -- ' + args.map(quote).join(' '));
  }
  private async query(args:string[],signal?:AbortSignal) {
    const {stdout}=await run('/usr/bin/ssh',this.projectCommand(args),
      {signal, timeout:15000,maxBuffer:256*1024}).catch(() => { throw new Error('SSH 会话已断开，或远端路径不可读取。'); });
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
  spawnRerun(cwd:string, command:string) {
    this.requireTrust(cwd);
    const script = 'builtin cd -P -- "$1" && [[ $PWD = "$1" ]] && eval "$2"';
    return spawn('/usr/bin/ssh',this.channel('zsh -lc '+quote(script)+' -- '+quote(cwd)+' '+quote(command)),
      {detached:true,stdio:['ignore','pipe','pipe']});
  }
  async directory(cwd:string):Promise<BlockDirectory> {
    const [canonical,...rules]=(await this.query([cwd,'inspect',''])).split('\0');
    if (!canonical?.startsWith('/')) throw new Error('远端未返回有效目录。');
    return {cwd:canonical,rules:rules.filter(Boolean),trusted:this.trusted.has(canonical),remoteHost:this.label};
  }
  async rules(cwd:string) {
    if (!this.trusted.has(cwd)) throw new Error('请先信任此 SSH 主机和目录。');
    const [canonical,...contents]=(await this.query([cwd,'inspect','','rules'])).split('\0');
    if (canonical!==cwd) throw new Error('SSH 目录已变化。');
    const rules=[];
    for (let i=0; i+1<contents.length; i+=2) rules.push({path:contents[i],text:contents[i+1]});
    return JSON.stringify(rules);
  }
  async projectTool(cwd:string,call:ToolCall,signal:AbortSignal):Promise<ToolResultMessage> {
    const result={role:'toolResult' as const,toolCallId:call.id,toolName:call.name,timestamp:Date.now()};
    try {
      if (!this.trusted.has(cwd) || !['list_directory','read_file'].includes(call.name) || typeof call.arguments.path!=='string') throw new Error('无效的远端只读请求。');
      const text=await this.query([cwd,call.name,call.arguments.path],signal);
      if (text.includes('\0')) throw new Error('需要普通文本文件。');
      return {...result,isError:false,content:[{type:'text',text}]};
    } catch (err) { return {...result,isError:true,content:[{type:'text',text:String(err)}]}; }
  }
}
