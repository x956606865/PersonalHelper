import type { RemoteShell } from './terminal-remote-shell';
import type { CommandOutputs } from './ai-command-output';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { chmod, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { z } from 'zod';
import type { ConfirmTool, OperationStep, RunningCommand } from '../contracts/ai';
import { processGroupAlive, readLoginEnvironment, resolveUserShell, signalProcessGroup, spawnShellCommand } from './service-shell';

export const runCommandTool: Tool = {
  name:'run_command', description:'请求在当前任务的工作目录中运行一条 shell 命令。若命令运行期间需要用户操作（如安装向导、模板选择或输入名称），设置 interactive=true，让用户在新终端窗格操作。用户看到完整命令并同意后执行，返回退出状态和输出。每次调用只请求一个步骤。',
  parameters:{type:'object',properties:{command:{type:'string'},interactive:{type:'boolean'}},required:['command'],additionalProperties:false},
};

export const repairTools: Tool[] = [
  {name:'edit_lines', description:'修改一个已存在的项目文本文件。oldLines 必须是文件中唯一的一段完整连续行，逐行保留缩进；newLines 是替换行。工作台先显示 diff，获准后才写入。',
    parameters:{type:'object',properties:{path:{type:'string'},oldLines:{type:'array',items:{type:'string'}},newLines:{type:'array',items:{type:'string'}}},required:['path','oldLines','newLines'],additionalProperties:false}},
  {name:'rerun_command', description:'请求在原工作目录重新执行当前修复所针对的失败命令，返回实际退出状态与输出。',parameters:{type:'object',properties:{},required:[],additionalProperties:false}},
];

export interface CommandSession {historyReaders?:import('./ai-runtime-history').RuntimeReaders; hostReadings?:import('./ai-host-observation').HostReadings; general?:boolean; readJobs?:(signal:AbortSignal)=>Promise<string>; readPane?:(signal:AbortSignal)=>Promise<ReturnType<typeof import('./terminal-pane-processes').paneProcesses>>; remote?:RemoteShell; outputs:CommandOutputs; originalCommand?:string; confirm:ConfirmTool; report:(step: OperationStep) => void; progress:(run:RunningCommand | null, stop?:() => void) => void; declined?:true | 'pane-stopped'; redirection?:string}
const line = z.string().regex(/^[^\r\n\0]*$/);
const edit = z.object({path:z.string().min(1), oldLines:z.array(line).min(1), newLines:z.array(line)}).strict();

async function openLocalEdit(root:string, requested:string, signal:AbortSignal) {
  const target = path.resolve(root,requested);
  const file = await realpath(target);
  const relative = path.relative(root,file);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('文件超出当前信任目录。');
  const info = await stat(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('只能修改不超过 1 MiB 的普通文本文件。');
  const bytes = await readFile(file);
  const save = async (updated:string) => {
    const temp = path.join(path.dirname(file), '.rei-repair-' + randomUUID());
    try {
      await writeFile(temp,updated,{flag:'wx',mode:0o600});
      await chmod(temp,info.mode & 0o777);
      if (await realpath(target) !== file || !(await readFile(file)).equals(bytes)) throw new Error('文件已变化，请根据最新原文重新提交补丁。');
      signal.throwIfAborted();
      await rename(temp,file);
    } finally { await rm(temp,{force:true}); }
  };
  return {relative,bytes,save};
}

async function editFile(root: string, args: z.infer<typeof edit>, session: CommandSession, signal: AbortSignal) {
  if (path.isAbsolute(args.path)) throw new Error('请使用相对路径。');
  const {relative,bytes,save} = session.remote ? await session.remote.openEdit(root,args.path,signal)
    : await openLocalEdit(root,args.path,signal);
  if (!isUtf8(bytes) || bytes.includes(0)) throw new Error('需要 UTF-8 文本文件。');
  const lines = bytes.toString().match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const withoutEnding = (s: string) => s.replace(/\r?\n$/,'');
  const plain = lines.map(withoutEnding);
  const matches = plain.flatMap((s,i) => s === args.oldLines[0] && args.oldLines.every((v,j) => plain[i+j] === v) ? [i] : []);
  if (matches.length !== 1) throw new Error('原文未唯一匹配，请重新读取文件并补足上下文行。');
  const start = matches[0]!, end = start + args.oldLines.length;
  const ending = lines.slice(start,end).find(s => s.endsWith('\n'))?.match(/\r?\n$/)?.[0] ?? '\n';
  const lastEnding = lines[end-1]!.match(/\r?\n$/)?.[0] ?? '';
  const replacement = args.newLines.map((s,i) => s + (i === args.newLines.length - 1 ? lastEnding : ending));
  const updated = [...lines.slice(0,start), ...replacement, ...lines.slice(end)].join('');
  if (updated === bytes.toString()) throw new Error('补丁没有改动。');
  const contextBefore = plain.slice(Math.max(0,start-2),start), contextAfter = plain.slice(end,end+2);
  const oldCount = contextBefore.length + args.oldLines.length + contextAfter.length;
  const newCount = contextBefore.length + args.newLines.length + contextAfter.length;
  const first = start + 1 - contextBefore.length;
  const diff = [`@@ -${first},${oldCount} +${newCount ? first : first-1},${newCount} @@`, ...contextBefore.map(s => ' ' + s),
    ...args.oldLines.map(s => '-' + s), ...args.newLines.map(s => '+' + s), ...contextAfter.map(s => ' ' + s)].join('\n');
  if (await session.confirm({kind:'patch',cwd:root,remoteHost:session.remote?.label,path:relative,diff},signal) !== 'allow') {
    session.declined = true;
    throw new Error('已拒绝补丁，文件未修改。');
  }
  signal.throwIfAborted();
  await save(updated);
  return '已修改 ' + relative;
}

async function runCommand(root: string, command: string, rerun: boolean, interactive:boolean, session: CommandSession, signal: AbortSignal,logScope?:string) {
  const decision = await session.confirm({kind:'command',cwd:root,remoteHost:session.remote?.label,command,rerun,interactive,logScope},signal);
  if (typeof decision === 'object' && 'inPane' in decision) {
    session.report('已在新窗格启动：' + command);
    const exit = await decision.inPane;
    signal.throwIfAborted();
    const interrupted = exit.code === 130 || exit.interruptKey;
    if (exit.closed || interrupted) session.declined = 'pane-stopped';
    const reason = exit.closed ? '用户关闭了窗格' : interrupted ? '用户中断（Ctrl+C）' : '交互式命令结束';
    const summary = command + ' · ' + reason + ' · 退出 ' + exit.code;
    return {ok:!exit.closed && !interrupted && exit.code === 0,summary,output:'',preview:'请根据退出状态和实际项目文件核对结果。'};
  }
  if (typeof decision === 'object') {
    session.redirection = decision.instruction;
    throw new Error('已拒绝运行 ' + command + '。用户要求换个做法。');
  }
  if (decision === 'deny') {
    session.declined = true;
    throw new Error('已拒绝运行，命令未执行。');
  }
  signal.throwIfAborted();
  const spawnLocal = async () => {
    const shell = resolveUserShell() ?? '/bin/zsh';
    const env = await readLoginEnvironment(shell,process.env);
    signal.throwIfAborted();
    return spawnShellCommand(shell,command,root,env);
  };
  const transcript = session.outputs.start(command,session.remote?.historyId);
  let captureError:Error | undefined;
  const remote=session.remote,job=remote?.prepareJob(root,command,false);
  const child = remote && job ? spawn(remote.binary,job.args,{env:remote.env,detached:true,stdio:['ignore','pipe','pipe']}) : await spawnLocal();
  let stopping:Promise<boolean>|undefined;
  const stop = () => {
    stopping ??= (async()=>{
      const confirmed=job ? await job.stop() : true;
      if(child.pid && child.exitCode===null && child.signalCode===null)signalProcessGroup(child.pid,'SIGKILL');
      return confirmed;
    })();
  };
  signal.addEventListener('abort',stop,{once:true});
  let output = '', truncated = false;
  let userStopped = false;
  const run = {id:randomUUID(), command, cwd:root, startedAt:Date.now()};
  const stopCommand = () => {
    if (!child.pid || !processGroupAlive(child.pid)) return;
    userStopped = true;
    stop();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    timer = undefined;
    session.progress({...run, output}, stopCommand);
  };
  const append = (text: string) => {
    if (!captureError) {
      try { transcript.append(text); }
      catch { captureError = new Error('无法保存本次命令的完整输出。'); }
    }
    output += text;
    if (output.length > 16000) { truncated = true; output = output.slice(-16000); }
    if (!timer) timer = setTimeout(publish,100);
  };
  child.stdout.setEncoding('utf8').on('data',append);
  child.stderr.setEncoding('utf8').on('data',append);
  try {
    publish();
    const status = await new Promise<number | null>((resolve,reject) => {
      child.once('error',reject);
      child.once('close',resolve);
    });
    const confirmed=await stopping;
    signal.throwIfAborted();
    if (captureError) throw captureError;
    if (userStopped) session.declined = 'pane-stopped';
    const reason = userStopped ? (confirmed?'用户已停止':'用户要求停止，远端进程状态未确认') : status === null ? '被信号终止' : '退出 ' + status;
    return {preview:transcript.finish(reason), ok:!userStopped && status === 0, summary:command + ' · ' + reason, output:(truncated ? '（较早输出已截取）\n' : '') + output};
  } catch (error) {
    transcript.discard();
    throw error;
  } finally {
    clearTimeout(timer);
    session.progress(null);
    signal.removeEventListener('abort',stop);
  }
}

export async function runApprovedTool(root: string, session: CommandSession, call: ToolCall, signal: AbortSignal, record: (step: OperationStep) => void,logScope?:string): Promise<ToolResultMessage> {
  const result = {role:'toolResult' as const,toolCallId:call.id,toolName:call.name,timestamp:Date.now()};
  try {
    if (session.declined) throw new Error('用户已拒绝或停止操作，本轮不再修改或执行。');
    if (call.name === 'rerun_command' || call.name === 'run_command') {
      const rerun = call.name === 'rerun_command';
      const command = rerun ? session.originalCommand : call.arguments.command;
      if (typeof command !== 'string' || !command.trim() || command.includes('\0')) throw new Error('需要有效的 shell 命令。');
      const outcome = await runCommand(root,command,rerun,call.arguments.interactive === true,session,signal,logScope);
      record({summary:outcome.summary, output:outcome.output});
      return {...result,isError:!outcome.ok,content:[{type:'text',text:outcome.summary + '\n' + outcome.preview}]};
    }
    const args = edit.safeParse(call.arguments);
    if (!args.success) throw new Error('请提供相对路径及完整的原文行和替换行。');
    const summary = await editFile(root,args.data,session,signal);
    record(summary);
    return {...result,isError:false,content:[{type:'text',text:summary}]};
  } catch (error) {
    signal.throwIfAborted();
    const text = error instanceof Error ? error.message : '操作失败。';
    record(text);
    return {...result,isError:true,content:[{type:'text',text}]};
  }
}
