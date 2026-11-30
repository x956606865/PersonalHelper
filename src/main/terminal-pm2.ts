import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {posix} from 'node:path';
import {promisify,stripVTControlCharacters} from 'node:util';
import {z} from 'zod';
import {pm2Channels,pm2RequestSchema,type Pm2Channel,type Pm2LogTarget,type Pm2Request,type Pm2View} from '../contracts/terminal-pm2';
import {localToolEnvironment} from './terminal-agent-tools';
import type {RemoteShell} from './terminal-remote-shell';
import {softwarePath} from './terminal-software';

const run=promisify(execFile);
const script=`
cached_dirs=$1
shift
if [ -n "$cached_dirs" ]; then export PATH="$cached_dirs:$PATH"; fi
if ! command -v pm2 >/dev/null || ! command -v node >/dev/null; then
${softwarePath}
fi
if [ -n "$1" ]; then export PM2_HOME="$1"; else export PM2_HOME="\${PM2_HOME:-$HOME/.pm2}"; fi
printf '%s\\0' "$PM2_HOME"
shift
pm2_bin=$(command -v pm2) || { printf 'missing'; exit; }
node_bin=$(command -v node 2>/dev/null) || node_bin=''
bin_dirs=$(dirname "$pm2_bin")
if [ -n "$node_bin" ]; then bin_dirs="$bin_dirs:$(dirname "$node_bin")"; fi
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
  case "$pid" in ''|*[!0-9]*) printf 'inactive\\0%s' "$bin_dirs"; exit;; esac
  if [ ! -S "$PM2_HOME/rpc.sock" ] || ! kill -0 "$pid" 2>/dev/null; then printf 'inactive\\0%s' "$bin_dirs"; exit; fi
fi
printf 'ok\\0%s\\0' "$bin_dirs"
if [ "$1" = list_with_logs ]; then
  shift
  log_id=$1
  shift
  list_json=$("$pm2_bin" jlist)
  printf '%s\\0' "$list_json"
  "$pm2_bin" logs "$log_id" --nostream --lines 100 "$@" || :
  exit
fi
exec "$pm2_bin" "$@"`;
const entry=z.object({pm_id:z.number().int(),name:z.string(),pm2_env:z.object({status:z.string(),restart_time:z.number()}),
  monit:z.object({cpu:z.number(),memory:z.number()})});

function cleanLogOutput(raw:string) {
  return stripVTControlCharacters(raw).replace(/^\[TAILING\][^\n]*\n/,'').trimEnd().slice(-65536);
}

interface Frame {revision:string;label:string;id:string;output:string}
export class PanePm2 {
  private frames:Frame[]=[];
  private selection?:{revision:string;label:string;id:string;line:number;lines:string[]};
  private trusted=new Set<string>();
  private cachedDirs?:string;
  constructor(private remote?:RemoteShell) {}
  logEvidence(revision:string) {
    const selection=this.selection;
    if(selection?.revision!==revision || !this.trusted.has(selection.id)) throw new Error('请先信任选中的 PM2 日志。');
    return selection;
  }
  private recordFrame(home:string,id:number,name:string,channel:Pm2Channel,raw:string) {
    const output=cleanLogOutput(raw);
    const revision=randomUUID(),frameId=JSON.stringify([home,id,name,channel]);
    const label=[this.remote?.label ?? '本机 Mac',home,name+' #'+id,pm2Channels[channel]].join(' · ');
    this.frames=[...this.frames.slice(-1),{id:frameId,revision,output,label}];
    return {revision,output};
  }
  private async cli(home:string|undefined,args:string[]) {
    const argv=[this.cachedDirs ?? '',home ?? '',...args];
    let stdout:string;
    try {
      ({stdout}=await run(this.remote?.binary ?? '/bin/sh',this.remote ? this.remote.transferArgs(script,argv) : ['-c',script,'--',...argv],
        {env:this.remote?.env ?? await localToolEnvironment(),timeout:30000,maxBuffer:8*1024*1024}));
    } catch(e) {
      this.cachedDirs=undefined;
      // jlist includes the service environment, so keep stdout out of IPC errors.
      const reason=(e as {stderr?:string}).stderr?.trim().slice(0,300);
      const op=args[0]==='list_with_logs' ? 'jlist' : args[0];
      throw new Error('PM2 '+op+' 失败。'+(reason || '请刷新进程列表并检查连接和路径。'));
    }
    const split=stdout.indexOf('\0'),resolved=stdout.slice(0,split),body=stdout.slice(split+1);
    if(split<1 || !resolved.startsWith('/')) throw new Error('PM2_HOME 无效。');
    if(body==='missing') {this.cachedDirs=undefined;return {kind:'missing',home:resolved} as const;}
    if(body.startsWith('inactive\0') || body==='inactive') {
      const dirs=body.startsWith('inactive\0') ? body.slice(9) : '';
      if(dirs) this.cachedDirs=dirs;
      return {kind:'inactive',home:resolved} as const;
    }
    if(!body.startsWith('ok\0')) throw new Error('无法识别 PM2 响应。');
    const rest=body.slice(3),dirEnd=rest.indexOf('\0');
    if(dirEnd<0) throw new Error('无法识别 PM2 响应。');
    const dirs=rest.slice(0,dirEnd);
    if(dirs) this.cachedDirs=dirs;
    return {kind:'ok',home:resolved,output:rest.slice(dirEnd+1)} as const;
  }
  private async list(home?:string,logTarget?:Pm2LogTarget) {
    const args=logTarget
      ? ['list_with_logs',String(logTarget.id),...(logTarget.channel==='all'?[]:['--'+logTarget.channel])]
      : ['jlist'];
    const result=await this.cli(home,args);
    if(result.kind!=='ok') return result;
    const sep=logTarget ? result.output.indexOf('\0') : -1;
    const listText=logTarget ? (sep<0 ? result.output : result.output.slice(0,sep)) : result.output;
    let processes;
    try {
      processes=z.array(entry).parse(JSON.parse(listText)).map(row=>({id:row.pm_id,name:row.name,status:row.pm2_env.status,
        restarts:row.pm2_env.restart_time,cpu:row.monit.cpu,memory:row.monit.memory}));
    } catch {throw new Error('无法解析 PM2 进程列表。');}
    const matched=logTarget && sep>=0 && processes.some(p=>p.id===logTarget.id && p.name===logTarget.name);
    const logs=matched ? this.recordFrame(result.home,logTarget.id,logTarget.name,logTarget.channel,result.output.slice(sep+1)) : undefined;
    return {kind:'list',home:result.home,processes,...(logs?{logs}:{})} as const;
  }
  async request(input:Pm2Request):Promise<Pm2View> {
    const req=pm2RequestSchema.parse(input);
    if(req.kind==='list') return this.list(req.home,req.logs);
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
      const {revision,output}=this.recordFrame(req.home,req.id,req.name,req.channel,result.output);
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
