import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {SystemService} from '../contracts/terminal-system-services';
import type {RemoteShell} from './terminal-remote-shell';

const execute=promisify(execFile);
const inspect=String.raw`
export LC_ALL=C SYSTEMD_COLORS=0
[ "$(uname -s)" = Linux ] || { echo '系统服务仅支持 Linux 主机。' >&2; exit 1; }
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || { echo '当前主机未运行 systemd。' >&2; exit 1; }
if [ "$#" -eq 0 ]; then
  exec systemctl list-units --type=service --all --plain --full --no-pager --no-legend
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
  const rows:SystemService[]=[];
  for(const line of stdout.split('\n')){
    const fields=/^\s*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if(fields && fields[2]!=='not-found')rows.push({unit:fields[1]!,load:fields[2]!,active:fields[3]!,sub:fields[4]!,description:fields[5]!});
  }
  return rows.sort((a,b)=>Number(b.active==='failed')-Number(a.active==='failed') || a.unit.localeCompare(b.unit));
}

export async function readServiceJournal(remote:RemoteShell,unit:string) {
  if(typeof unit!=='string' || unit.length>255 || !/^(?:[A-Za-z0-9:_.@-]|\\x[0-9a-fA-F]{2})+\.service$/.test(unit))throw new Error('服务名称无效。');
  const {stdout,stderr}=await read(remote,[unit]);
  const messages=stdout.trimEnd();
  return {text:messages==='-- No entries --'?'':messages,notice:stderr.trim()};
}
