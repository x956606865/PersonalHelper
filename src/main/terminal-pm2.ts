import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {posix} from 'node:path';
import {promisify,stripVTControlCharacters} from 'node:util';
import {z} from 'zod';
import {pm2Channels,pm2RequestSchema,type Pm2View,type Pm2Request} from '../contracts/terminal-pm2';
import {localToolEnvironment} from './terminal-agent-tools';
import type {RemoteShell} from './terminal-remote-shell';
import {softwarePath} from './terminal-software';

const run=promisify(execFile);
const script=softwarePath+`
if [ -n "$1" ]; then export PM2_HOME="$1"; else export PM2_HOME="\${PM2_HOME:-$HOME/.pm2}"; fi
printf '%s\\0' "$PM2_HOME"
shift
command -v pm2 >/dev/null || { printf missing; exit; }
export NO_COLOR=1
if [ "$1" = start ]; then
  # PM2 treats an entry containing spaces as a shell command. Pass the file as an argument instead.
  shift
  cwd=$1; entry=$2; name=$3; runtime=$4
  [ -d "$cwd" ] && [ -f "$entry" ] && [ -r "$entry" ] || { echo '工作目录或入口文件不可读。' >&2; exit 1; }
  if [ "$runtime" = exec ]; then
    [ -x "$entry" ] || { echo '入口文件没有执行权限。' >&2; exit 1; }
    set -- "$entry"
  else
    command -v "$runtime" >/dev/null || { echo "找不到运行环境 $runtime。" >&2; exit 1; }
    set -- "$runtime" "$entry"
  fi
  set -- start /usr/bin/env --interpreter none --cwd "$cwd" --name "$name" -- "$@"
else
  pid=$(cat "$PM2_HOME/pm2.pid" 2>/dev/null) || pid=''
  case "$pid" in ''|*[!0-9]*) printf inactive; exit;; esac
  if [ ! -S "$PM2_HOME/rpc.sock" ] || ! kill -0 "$pid" 2>/dev/null; then printf inactive; exit; fi
fi
printf 'ok\\0'
exec pm2 "$@"`;
const entry=z.object({pm_id:z.number().int(),name:z.string(),pm2_env:z.object({status:z.string(),restart_time:z.number()}),
  monit:z.object({cpu:z.number(),memory:z.number()})});

interface Frame {revision:string;label:string;id:string;output:string}
export class PanePm2 {
  private frames:Frame[]=[];
  private selection?:{revision:string;label:string;id:string;line:number;lines:string[]};
  private trusted=new Set<string>();
  constructor(private remote?:RemoteShell) {}
  logEvidence(revision:string) {
    const selection=this.selection;
    if(selection?.revision!==revision || !this.trusted.has(selection.id)) throw new Error('请先信任选中的 PM2 日志。');
    return selection;
  }
  private async cli(home:string|undefined,args:string[]) {
    const argv=[home ?? '',...args];
    let stdout:string;
    try {
      ({stdout}=await run(this.remote?.binary ?? '/bin/sh',this.remote ? this.remote.transferArgs(script,argv) : ['-c',script,'--',...argv],
        {env:this.remote?.env ?? await localToolEnvironment(),timeout:30000,maxBuffer:8*1024*1024}));
    } catch(e) {
      // jlist includes the service environment, so keep stdout out of IPC errors.
      const reason=(e as {stderr?:string}).stderr?.trim().slice(0,300);
      throw new Error('PM2 '+args[0]+' 失败。'+(reason || '请刷新进程列表并检查连接和路径。'));
    }
    const split=stdout.indexOf('\0'),resolved=stdout.slice(0,split),body=stdout.slice(split+1);
    if(split<1 || !resolved.startsWith('/')) throw new Error('PM2_HOME 无效。');
    if(body==='missing'||body==='inactive') return {kind:body,home:resolved} as const;
    if(!body.startsWith('ok\0')) throw new Error('无法识别 PM2 响应。');
    return {kind:'ok',home:resolved,output:body.slice(3)} as const;
  }
  private async list(home?:string) {
    const result=await this.cli(home,['jlist']);
    if(result.kind!=='ok') return result;
    try {
      const processes=z.array(entry).parse(JSON.parse(result.output)).map(row=>({id:row.pm_id,name:row.name,status:row.pm2_env.status,
        restarts:row.pm2_env.restart_time,cpu:row.monit.cpu,memory:row.monit.memory}));
      return {kind:'list',home:result.home,processes} as const;
    } catch {throw new Error('无法解析 PM2 进程列表。');}
  }
  async request(input:Pm2Request):Promise<Pm2View> {
    const req=pm2RequestSchema.parse(input);
    if(req.kind==='list') return this.list(req.home);
    if(req.kind==='selectLog') {
      const frame=this.frames.find(f=>f.revision===req.revision);
      if(!frame) throw new Error('日志已刷新，请重新选择。');
      const lines=frame.output.split('\n');
      if(!frame.output || req.line>lines.length) throw new Error('日志行不存在。');
      this.selection={revision:frame.revision,label:frame.label,id:frame.id,line:req.line,lines};
      return {kind:'logSelection',label:frame.label,trusted:this.trusted.has(frame.id)};
    }
    if(req.kind==='trustLog') {
      if(this.selection?.revision!==req.revision) throw new Error('请选择要分析的日志。');
      this.trusted.add(this.selection.id);
      return {kind:'logSelection',label:this.selection.label,trusted:true};
    }
    if(req.kind==='start') {
      const list=await this.list(req.home);
      if(list.kind==='list' && list.processes.some(process=>process.name===req.name)) throw new Error('同一 PM2_HOME 中已有这个进程名，请选择已有进程或换一个名称。');
      const result=await this.cli(req.home,['start',req.cwd,posix.resolve(req.cwd,req.script),req.name,req.runtime]);
      if(result.kind!=='ok') throw new Error('当前环境未安装 PM2。');
    } else if(req.kind==='logs') {
      const args=['logs',String(req.id),'--nostream','--lines','100',...(req.channel==='all'?[]:['--'+req.channel])];
      const result=await this.cli(req.home,args);
      if(result.kind!=='ok') return result;
      const output=stripVTControlCharacters(result.output).replace(/^\[TAILING\][^\n]*\n/,'').trimEnd().slice(-65536);
      const revision=randomUUID(),id=JSON.stringify([req.home,req.id,req.name,req.channel]);
      const label=[this.remote?.label ?? '本机 Mac',req.home,req.name+' #'+req.id,pm2Channels[req.channel]].join(' · ');
      this.frames=[...this.frames.slice(-1),{id,revision,output,label}];
      return {kind:'logs',revision,output};
    } else {
      const current=await this.list(req.home);
      if(current.kind!=='list' || !current.processes.some(p=>p.id===req.id && p.name===req.name)) throw new Error('目标进程已变化，请刷新后再试。');
      const result=await this.cli(req.home,[req.kind,String(req.id)]);
      if(result.kind!=='ok') throw new Error('PM2 守护进程已停止。');
    }
    return {kind:'changed'};
  }
}
