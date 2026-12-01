import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { discoverGlobalRules } from './ai-block-context';
import type { BlockDirectory, SshRuleSource } from '../contracts/ai';
import { probeTools } from './terminal-agent-tools';
import { processProbe } from './terminal-process-list';
import { systemProbe, parseRemoteReading } from './terminal-performance-ssh';
import { paneProcesses } from './terminal-pane-processes';
import { launchRemoteJob, publishRemoteGroup, stopRemoteJob } from './remote-job';

const run = promisify(execFile);
const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
const persistentFramePrefix = '\x02REI_SH\t';
const persistentShellDaemon = [
  'work=$(mktemp -d "${TMPDIR:-/tmp}/reipanel-sh.XXXXXXXX") || exit 1',
  'trap \'rm -rf "$work"\' EXIT HUP INT TERM',
  'b64d() { base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D; }',
  'b64e() { base64 | tr -d "\\r\\n"; }',
  'while IFS=" " read -r req_id has_in script_b64 rest; do',
  '  [ -n "$req_id" ] || continue',
  '  printf "%s" "$script_b64" | b64d > "$work/run.sh"',
  '  if [ "$has_in" = 1 ]; then',
  '    in_tok=${rest%% *}',
  '    if [ "$in_tok" = "$rest" ]; then rest=""; else rest=${rest#* }; fi',
  '    in_b64=${in_tok#@}',
  '    if [ -n "$in_b64" ]; then printf "%s" "$in_b64" | b64d > "$work/in"; else : > "$work/in"; fi',
  '  else',
  '    : > "$work/in"',
  '  fi',
  '  set --',
  '  for tok in $rest; do',
  '    b64=${tok#@}',
  '    if [ -n "$b64" ]; then',
  '      val=$(printf "%s" "$b64" | b64d; printf x)',
  '      val=${val%x}',
  '    else',
  '      val=""',
  '    fi',
  '    set -- "$@" "$val"',
  '  done',
  '  rc=0',
  '  ( /bin/sh "$work/run.sh" "$@" ) < "$work/in" > "$work/out" 2> "$work/err" || rc=$?',
  '  out_b64=$(b64e < "$work/out")',
  '  err_b64=$(b64e < "$work/err")',
  '  printf "\\002REI_SH\\t%s\\t%d\\t%s\\t%s\\n" "$req_id" "$rc" "$out_b64" "$err_b64"',
  'done',
].join('\n');

interface PendingShellCall {
  id: string;
  resolve: (value: { stdout: string; stderr: string }) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface QueuedShellCall {
  id: string;
  line: string;
  timeoutMs: number;
  resolve: (value: { stdout: string; stderr: string }) => void;
  reject: (reason: Error) => void;
}

export abstract class RemoteShell {
  readonly trusted = new Set<string>();
  readonly historyId = randomUUID();
  protected readonly integrationDir = '/tmp/reipanel-zsh-' + this.historyId;
  get sessionDir() { return this.integrationDir; }
  private readonly readScript: string;
  private persistentProc?: ChildProcessWithoutNullStreams;
  private persistentBuffer = '';
  private persistentStderr = '';
  private persistentSeq = 0;
  private persistentInflight?: PendingShellCall;
  private readonly persistentQueue: QueuedShellCall[] = [];
  protected constructor(readonly label:string, protected readonly hook:string, readonly binary:string, readonly env:NodeJS.ProcessEnv, readonly kind:'ssh'|'container') {
    this.readScript = readFileSync(join(dirname(hook),'read-project.zsh'),'utf8');
  }
  retainTransport?(): (()=>void) | undefined;
  protected abstract channel(command:string,tty?:boolean): string[];
  protected integration(cwd?:string) {
    return [
      'set -e',
      ...(cwd ? ['cd ' + quote(cwd) + ' || { cd "$HOME"; echo "原目录不可用，已回到主目录。" >&2; }'] : []),
      ...(this.kind === 'container' ? ['rei_container=1'] : []),
      'd='+quote(this.integrationDir), '(umask 077 && mkdir -p "$d")', 'echo "$$" > "$d/session.pid"',
      readFileSync(join(dirname(this.hook),'ssh-bootstrap.sh'),'utf8'),
      'trap \'rm -rf -- "$d"\' EXIT',
      'printf %s ' + quote(readFileSync(this.hook,'utf8')) + ' > "$d/.zshenv"',
      'if [ "${ZDOTDIR+x}" ]; then export REIPANEL_USER_ZDOTDIR="$ZDOTDIR"; fi',
      'REIPANEL_SSH_SESSION=1 ZDOTDIR="$d" zsh -il',
    ].join('\n');
  }
  protected toolChannel(script:string,tty=false) {
    const body=quote(script);
    return this.channel('if command -v zsh >/dev/null; then exec zsh -fc '+body+'; else exec sh -c '+body+'; fi',tty);
  }
  transferArgs(script:string,args:string[],tty=false) {
    return this.channel('sh -c '+quote(script)+' -- '+args.map(quote).join(' '),tty);
  }
  spawnPersistentChannel(command: string) {
    return spawn(this.binary, this.channel(command, false), {
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }
  private ensurePersistentShell(): ChildProcessWithoutNullStreams {
    if (this.persistentProc && !this.persistentProc.killed && this.persistentProc.exitCode === null) {
      return this.persistentProc;
    }
    const proc = this.spawnPersistentChannel('exec /bin/sh -c ' + quote(persistentShellDaemon));
    this.persistentProc = proc;
    this.persistentBuffer = '';
    this.persistentStderr = '';
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.persistentBuffer += chunk;
      let idx: number;
      while ((idx = this.persistentBuffer.indexOf('\n')) >= 0) {
        const line = this.persistentBuffer.slice(0, idx).replace(/\r$/, '');
        this.persistentBuffer = this.persistentBuffer.slice(idx + 1);
        if (!line.startsWith(persistentFramePrefix)) continue;
        const [, id, codeRaw, outB64, errB64] = line.split('\t');
        const entry = this.persistentInflight && this.persistentInflight.id === id ? this.persistentInflight : undefined;
        if (!entry) continue;
        this.persistentInflight = undefined;
        clearTimeout(entry.timer);
        const stdout = outB64 ? Buffer.from(outB64, 'base64').toString('utf8') : '';
        const stderr = errB64 ? Buffer.from(errB64, 'base64').toString('utf8') : '';
        const code = Number(codeRaw);
        if (code === 0) {
          entry.resolve({ stdout, stderr });
        } else {
          const err = Object.assign(new Error(stderr.trim() || `Remote command exited with code ${code}`), {
            code,
            stdout,
            stderr,
          });
          entry.reject(err);
        }
        this.pumpPersistentQueue();
      }
    });
    proc.stderr.on('data', (chunk: string) => {
      this.persistentStderr = (this.persistentStderr + chunk).slice(-2400);
    });
    const failAll = () => {
      if (this.persistentProc !== proc) return;
      this.persistentProc = undefined;
      const reason = this.persistentStderr.trim() || '远端持久化通道已断开，请重试。';
      const inflight = this.persistentInflight;
      if (inflight) {
        this.persistentInflight = undefined;
        clearTimeout(inflight.timer);
        inflight.reject(Object.assign(new Error(reason), { stderr: reason }));
      }
      while (this.persistentQueue.length > 0) {
        const queued = this.persistentQueue.shift()!;
        queued.reject(Object.assign(new Error(reason), { stderr: reason }));
      }
    };
    proc.on('error', failAll);
    proc.on('close', failAll);
    return proc;
  }
  private resetPersistentProcess() {
    const proc = this.persistentProc;
    this.persistentProc = undefined;
    if (proc) {
      try { proc.stdin.end(); } catch { /* Ignore closed stdin. */ }
      try { proc.kill(); } catch { /* Ignore exited process. */ }
    }
  }
  closePersistent() {
    this.resetPersistentProcess();
    const inflight = this.persistentInflight;
    if (inflight) {
      this.persistentInflight = undefined;
      clearTimeout(inflight.timer);
      inflight.reject(new Error('远端会话已关闭。'));
    }
    while (this.persistentQueue.length > 0) {
      const queued = this.persistentQueue.shift()!;
      queued.reject(new Error('远端会话已关闭。'));
    }
  }
  private pumpPersistentQueue() {
    if (this.persistentInflight || this.persistentQueue.length === 0) return;
    const next = this.persistentQueue.shift()!;
    const proc = this.ensurePersistentShell();
    const timer = setTimeout(() => {
      if (this.persistentInflight?.id !== next.id) return;
      this.persistentInflight = undefined;
      // Reset only the wedged shell process; any queued calls proceed on a fresh channel.
      this.resetPersistentProcess();
      next.reject(Object.assign(new Error('远端操作超时，请检查主机连接。'), { signal: 'SIGTERM' }));
      this.pumpPersistentQueue();
    }, next.timeoutMs);
    this.persistentInflight = { id: next.id, resolve: next.resolve, reject: next.reject, timer };
    proc.stdin.write(next.line, err => {
      if (err && this.persistentInflight?.id === next.id) {
        this.persistentInflight = undefined;
        clearTimeout(timer);
        this.resetPersistentProcess();
        next.reject(err);
        this.pumpPersistentQueue();
      }
    });
  }
  execPersistent(
    script: string,
    args: string[],
    options?: { timeout?: number; input?: string }
  ): Promise<{ stdout: string; stderr: string }> {
    const id = String(++this.persistentSeq);
    const timeoutMs = options?.timeout ?? 20000;
    const encode = (value: string) => Buffer.from(value, 'utf8').toString('base64');
    const hasInput = options?.input !== undefined;
    const tokens = [
      id,
      hasInput ? '1' : '0',
      encode(script),
      ...(hasInput ? ['@' + encode(options!.input!)] : []),
      ...args.map(arg => '@' + encode(arg)),
    ];
    const line = tokens.join(' ') + '\n';
    return new Promise((resolve, reject) => {
      this.persistentQueue.push({ id, line, timeoutMs, resolve, reject });
      this.pumpPersistentQueue();
    });
  }
  async readFileNames(script:string,args:string[]) {
    return (await this.execPersistent(script,args,{timeout:15000})).stdout;
  }
  async paneProcesses(signal:AbortSignal) {
    const script='cat "$1/session.pid" || exit 1; case "$(uname -s)" in Darwin) exec /bin/ps -A -o pid=,ppid=,ucomm=;; Linux) ps -e -o pid,ppid,comm 2>/dev/null || ps -o pid,ppid,comm;; *) exit 1;; esac';
    const {stdout}=await run(this.binary,this.transferArgs(script,[this.integrationDir]),{env:this.env,signal,timeout:8000,maxBuffer:4*1024*1024});
    const end=stdout.indexOf('\n');
    return paneProcesses(Number(stdout.slice(0,end)),stdout.slice(end+1));
  }
  async processReading() {
    return (await this.execPersistent(processProbe,[],{timeout:8000})).stdout;
  }
  async systemReading() {
    const {stdout} = await this.execPersistent(systemProbe,[],{timeout:8000});
    return parseRemoteReading(stdout);
  }
  async probeTools(cwd?:string) {
    return (await run(this.binary,this.toolChannel('set -- '+quote(cwd ?? '')+'\n'+probeTools),{env:this.env,timeout:10000,maxBuffer:32768})).stdout;
  }
  runUtility(cwd:string,script:string,args:string[],signal:AbortSignal,login=false) {
    this.requireTrust(cwd);
    const command=(login?'zsh -lc ':'zsh -fc ')+quote(script)+' -- '+args.map(quote).join(' ');
    return run(this.binary,this.channel(command),{env:this.env,signal,timeout:15000,maxBuffer:256*1024});
  }
  binaryInstallArgs(script:string) {
    return [this.binary,...this.channel('sh -c '+quote(script))];
  }
  toolInstallArgs(command:string) {
    return this.toolChannel(command,true);
  }
  private projectCommand(args:string[]) {
    return this.channel('zsh -fc ' + quote(this.readScript) + ' -- ' + args.map(quote).join(' '));
  }
  private async query(args:string[],signal?:AbortSignal) {
    const {stdout}=await run(this.binary,this.projectCommand(args),
      {env:this.env,signal, timeout:15000,maxBuffer:256*1024}).catch((error) => {
        if (error.code === 6) throw new Error('远端未找到 rg 或 git，无法搜索。可用 list_directory 和 read_file 查看项目。');
        if (error.code === 5) throw new Error('远端搜索未完成，请检查表达式和目录读取权限。');
        if ([2,3,4].includes(error.code)) throw new Error('远端路径不存在、不可读或超出工作目录。请用 list_directory 查看相对路径。');
        throw new Error('未能完成远端查询，请检查连接。');
      });
    return stdout;
  }
  private requireTrust(cwd:string) {
    if (!this.trusted.has(cwd)) throw new Error(this.kind === 'container' ? '请先信任此容器和目录。' : '请先信任此 SSH 主机和目录。');
  }
  async openEdit(cwd:string, path:string, signal:AbortSignal) {
    this.requireTrust(cwd);
    const {stdout} = await run(this.binary,this.projectCommand([cwd,'snapshot',path]), {
      env:this.env,encoding:'buffer',signal,timeout:15000,maxBuffer:1024*1024+8192,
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
      const operation = run(this.binary,args,{env:this.env,signal,timeout:30000});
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
  prepareJob(cwd:string, command:string, background:boolean) {
    if(!background)this.requireTrust(cwd);
    const directory='/tmp/reipanel-job-'+randomUUID();
    const shell=background && this.kind==='ssh'
      ? ['sh','-c','cd "$1" && exec "${SHELL:-/bin/sh}" -lc "$2"']
      : ['zsh','-lc',background?'builtin cd -- "$1" && eval "$2"':'builtin cd -P -- "$1" && [[ $PWD = "$1" ]] && eval "$2"'];
    const args=this.transferArgs(launchRemoteJob,[directory,publishRemoteGroup,...shell,'--',cwd,command],background);
    const stop=async()=>{
      try {
        await run(this.binary,this.transferArgs(stopRemoteJob,[directory]),{env:this.env,timeout:8000});
        return true;
      }catch{return false;}
    };
    return {args,stop};
  }
  async directory(cwd:string,source:SshRuleSource='remote'):Promise<BlockDirectory> {
    const [canonical,...rules]=(await this.query([cwd,'inspect','','',source])).split('\0');
    if (!canonical?.startsWith('/')) throw new Error('远端未返回有效目录。');
    return {cwd:canonical,rules:rules.filter(Boolean),localRules:source==='mac' ? await discoverGlobalRules() : undefined,trusted:this.trusted.has(canonical),remoteHost:this.label, remoteKind:this.kind};
  }
  async rules(directory:BlockDirectory,source:SshRuleSource='remote') {
    const {cwd} = directory;
    this.requireTrust(cwd);
    const [canonical,...contents]=(await this.query([cwd,'inspect','','rules',source])).split('\0');
    if (canonical!==cwd) throw new Error('执行目录已变化。');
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
