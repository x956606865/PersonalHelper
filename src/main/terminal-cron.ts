import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cronRequest,nextCronRuns,type CronJob,type CronRequest,type CronTable} from '../contracts/terminal-cron';
import type {RemoteShell} from './terminal-remote-shell';

const execute=promisify(execFile);
const disabledPrefix='# reipanel:disabled ';
const script=String.raw`
set -eu
export LC_ALL=C
unset TZ
[ "$(uname -s)" = Linux ] || { echo '定时任务仅支持 Linux SSH 主机。' >&2; exit 1; }
command -v crontab >/dev/null || { echo '当前主机没有安装 crontab。' >&2; exit 1; }
user=$(id -un)
umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
read_table() {
  if ! crontab -l > "$dir/table" 2>"$dir/error"; then
    error=$(cat "$dir/error")
    case "$error" in
      "no crontab for $user"|"crontab: can't open '$user': No such file or directory") : > "$dir/table";;
      *) cat "$dir/error" >&2; exit 1;;
    esac
  fi
}
if [ "$#" -gt 0 ]; then
  cat > "$dir/new"
  incoming=$(sha256sum "$dir/new")
  [ "${'$'}{incoming%% *}" = "$2" ] || { echo '传输不完整，请重新保存。' >&2; exit 1; }
  read_table
  digest=$(sha256sum "$dir/table")
  [ "${'$'}{digest%% *}" = "$1" ] || { echo '远端 crontab 已更改，请刷新后再操作。' >&2; exit 1; }
  crontab - < "$dir/new"
fi
read_table
localtime=$(readlink -f /etc/localtime || :)
case "$localtime" in
  */zoneinfo/*) zone=${'$'}{localtime#*/zoneinfo/};;
  *) zone=$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value 2>/dev/null || :);;
esac
if [ -z "$zone" ]; then case "$(date +%Z)" in UTC|GMT) zone=UTC;; esac; fi
cronie=no
case "$(crontab -V 2>&1 || :)" in *[Cc]ronie*) cronie=yes;; esac
printf '%s\0' "$user" "$zone" "$(date +%s)" "$cronie"
cat "$dir/table"
`;

async function capture(remote:RemoteShell,revision?:string,content?:string){
  const args=revision && content!==undefined?[revision,createHash('sha256').update(content).digest('hex')]:[];
  let decoded:string;
  if(typeof remote.execPersistent==='function'){
    try {decoded=(await remote.execPersistent(script,args,{timeout:15000,input:content})).stdout;}catch(reason){
      throw new Error((reason as {stderr?:string}).stderr?.trim().slice(-1000) || '无法读取或保存远端 crontab，请检查 SSH 连接。');
    }
  }else{
    const task=execute(remote.binary,remote.transferArgs(script,args),{env:remote.env,timeout:15000,maxBuffer:4*1024*1024,encoding:'buffer'});
    task.child.stdin?.on('error',()=>{}).end(content);
    let output:Buffer;
    try {output=(await task).stdout;}catch(reason){
      throw new Error((reason as {stderr?:Buffer}).stderr?.toString().trim().slice(-1000) || '无法读取或保存远端 crontab，请检查 SSH 连接。');
    }
    decoded=new TextDecoder('utf-8',{fatal:true}).decode(output);
  }
  const [user,zone,seconds,cronie,body,...extra]=decoded.split('\0');
  if(!user || zone===undefined || !Number(seconds) || body===undefined || extra.length)throw new Error('远端 crontab 格式无效。');
  const lines=body.split('\n');
  let currentZone=zone;
  const jobs:CronJob[]=[];
  lines.forEach((raw,line)=>{
    const enabled=!raw.startsWith(disabledPrefix);
    const text=enabled?raw.trimStart():raw.slice(disabledPrefix.length).trimStart();
    if(!text || text.startsWith('#'))return;
    if(/^[A-Za-z_]\w*\s*=/.test(text)){
      const override=/^CRON_TZ\s*=\s*(.*?)\s*$/.exec(text);
      if(enabled && cronie==='yes' && override)currentZone=override[1]!.replace(/^(['"])(.*)\1$/,'$2') || zone;
      return;
    }
    const fields=/^(@\S+|\S+(?:[ \t]+\S+){4})[ \t]+(.+)$/.exec(text);
    if(fields)jobs.push({line,schedule:fields[1]!,command:fields[2]!,enabled,zone:currentZone});
  });
  const table:CronTable={user,zone,appendZone:currentZone,now:Number(seconds)*1000,jobs,revision:createHash('sha256').update(body).digest('hex')};
  return {table,lines};
}
export async function requestCron(remote:RemoteShell,input:CronRequest):Promise<CronTable>{
  const req=cronRequest.parse(input);
  const {table,lines}=await capture(remote);
  if(req.kind==='list')return table;
  if(req.revision!==table.revision)throw new Error('远端 crontab 已更改，请刷新后再操作。');
  const job=table.jobs.find(item=>item.line===req.line);
  if(req.line!==undefined && !job)throw new Error('任务已改变，请刷新后再操作。');
  if(req.kind==='toggle'){
    const raw=lines[req.line]!;
    lines[req.line]=job!.enabled?disabledPrefix+raw:raw.slice(disabledPrefix.length);
  }else{
    const schedule=req.schedule.trim();
    nextCronRuns(schedule,job?.zone ?? table.appendZone,table.now);
    const raw=(job && !job.enabled?disabledPrefix:'')+schedule+' '+req.command;
    if(req.line===undefined){
      if(lines.at(-1)==='')lines.pop();
      lines.push(raw,'');
    }else lines[req.line]=raw;
  }
  const content=lines.join('\n');
  return (await capture(remote,table.revision,content.endsWith('\n')?content:content+'\n')).table;
}
