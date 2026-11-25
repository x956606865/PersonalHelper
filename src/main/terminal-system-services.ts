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
exec journalctl -b -n 80 --no-pager --output=short-iso --unit="$1"
`;

async function read(remote:RemoteShell,args:string[]) {
  try {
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

export async function readServiceJournal(remote:RemoteShell,unit:string) {
  validateUnit(unit);
  const {stdout,stderr}=await read(remote,[unit]);
  const messages=stdout.trimEnd();
  return {text:messages==='-- No entries --'?'':messages,notice:stderr.trim()};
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
