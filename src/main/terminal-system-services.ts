import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {serviceActions,type ServiceAction,type ServiceActionResult,type SystemService} from '../contracts/terminal-system-services';
import type {RemoteShell} from './terminal-remote-shell';

const execute=promisify(execFile);
const inspect=String.raw`
export LC_ALL=C SYSTEMD_COLORS=0
[ "$(uname -s)" = Linux ] || { echo '系统服务仅支持 Linux 主机。' >&2; exit 1; }
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || { echo '当前主机未运行 systemd。' >&2; exit 1; }
if [ "$#" -eq 0 ]; then
  systemctl list-units --type=service --all --plain --full --no-pager --no-legend || exit 1
  printf '\0'
  exec systemctl list-unit-files --type=service --no-pager --no-legend
fi
command -v journalctl >/dev/null || { echo '当前主机缺少 journalctl。' >&2; exit 1; }
systemctl show --property=ActiveState,SubState,Result -- "$1" || exit 1
printf '\0'
exec journalctl -b -n 80 --no-pager --output=short-iso --unit="$1"
`;

async function read(remote:RemoteShell,args:string[]) {
  try {
    if(typeof remote.execPersistent==='function'){
      return await remote.execPersistent(inspect,args,{timeout:15000});
    }
    const {stdout,stderr}=await execute(remote.binary,remote.transferArgs(inspect,args),{env:remote.env,timeout:15000,maxBuffer:4*1024*1024});
    return {stdout,stderr};
  } catch(reason) {
    const error=reason as {stderr?:string};
    throw new Error(error.stderr?.trim().slice(-1000) || '读取系统服务失败，请检查 SSH 连接后重试。');
  }
}

export async function listSystemServices(remote:RemoteShell):Promise<SystemService[]> {
  const {stdout}=await read(remote,[]);
  const [loaded='',installed='']=stdout.split('\0');
  const rows=new Map<string,SystemService>();
  for(const line of loaded.split('\n')){
    const fields=/^\s*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if(fields && fields[2]!=='not-found')rows.set(fields[1]!,{unit:fields[1]!,load:fields[2]!,active:fields[3]!,sub:fields[4]!,description:fields[5]!});
  }
  // Stopping the last process can unload a unit. Keep installed services available to start again.
  for(const line of installed.trim().split('\n')){
    const [unit,state]=line.trim().split(/\s+/);
    if(unit?.endsWith('.service') && !rows.has(unit) && !unit.endsWith('@.service') && state && !['alias','masked','masked-runtime','bad'].includes(state))
      rows.set(unit,{unit,load:'已安装',active:'inactive',sub:'dead',description:''});
  }
  return [...rows.values()].sort((a,b)=>Number(b.active==='failed')-Number(a.active==='failed') || a.unit.localeCompare(b.unit));
}

function validateUnit(unit:string) {
  if(typeof unit!=='string' || unit.length>255 || !/^(?:[A-Za-z0-9:_.@-]|\\x[0-9a-fA-F]{2})+\.service$/.test(unit))throw new Error('服务名称无效。');
}

export class PaneServiceJournal {
  private currentRevision?:string;
  private snapshot?:{revision:string;label:string;id:string;line:number;lines:string[]};
  private trustedUnits=new Set<string>();

  constructor(private remote:RemoteShell) {}

  async read(unit:string) {
    validateUnit(unit);
    const revision=randomUUID();
    this.currentRevision=revision;
    const {stdout,stderr}=await read(this.remote,[unit]);
    const split=stdout.indexOf('\0');
    if(split<0)throw new Error('无法读取服务状态。');
    const status=stdout.slice(0,split).trim().split('\n').join(' · ');
    const messages=stdout.slice(split+1).trimEnd();
    const text=messages==='-- No entries --'?'':messages;
    const lines=text?text.split('\n'):[];
    const label=this.remote.label+' · '+unit;
    if(this.currentRevision===revision)this.snapshot={revision,label:label+' · '+status,id:unit,line:lines.length,lines};
    return {text,notice:stderr.trim(),revision,label,status,trusted:this.trustedUnits.has(unit)};
  }

  private selected(revision:string) {
    const frame=this.snapshot;
    if(!frame || !frame.line || frame.revision!==revision || revision!==this.currentRevision)throw new Error('日志已更新，请重新选择服务。');
    return frame;
  }

  trust(revision:string) {this.trustedUnits.add(this.selected(revision).id);}

  evidence(revision:string) {
    const frame=this.selected(revision);
    if(!this.trustedUnits.has(frame.id))throw new Error('请先信任此系统服务日志。');
    return frame;
  }
}

const change=String.raw`
export LC_ALL=C
action=$1 unit=$2 mode=$3
set -- systemctl --no-ask-password "$action" -- "$unit"
if [ "$mode" = password ]; then exec sudo -S -p '' -- "$@"; fi
if [ "$(id -u)" = 0 ]; then exec "$@"; fi
if diagnostic=$("$@" 2>&1); then exit 0; fi
case "$diagnostic" in
  *"Access denied"*|*"Interactive authentication required"*|*"Permission denied"*)
    if command -v sudo >/dev/null; then exec sudo -n -- "$@"; fi;;
esac
printf '%s\n' "$diagnostic" >&2
exit 1
`;

export async function changeSystemService(remote:RemoteShell,unit:string,action:ServiceAction,password?:string):Promise<ServiceActionResult> {
  validateUnit(unit);
  if(!serviceActions.includes(action))throw new Error('系统服务操作无效。');
  if(password!==undefined && (typeof password!=='string' || /[\r\n\0]/.test(password)))throw new Error('sudo 密码格式无效。');
  const args=remote.transferArgs(change,[action,unit,password===undefined?'batch':'password']);
  const task=execute(remote.binary,args,{env:remote.env,maxBuffer:1024*1024});
  task.child.stdin?.on('error',()=>{}).end(password===undefined?undefined:password+'\n');
  try {await task;return 'done';}
  catch(reason){
    const detail=(reason as {stderr?:string}).stderr?.trim() ?? '';
    if(password===undefined && /sudo: .*password is required/i.test(detail))return 'password';
    if(password!==undefined && /incorrect password|sorry, try again/i.test(detail))return 'retryPassword';
    throw new Error(detail.slice(-1000) || '系统服务操作未获确认，请检查主机状态。');
  }
}
