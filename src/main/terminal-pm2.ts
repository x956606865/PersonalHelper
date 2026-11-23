import {execFile} from 'node:child_process';
import {promisify,stripVTControlCharacters} from 'node:util';
import {z} from 'zod';
import type {Pm2View} from '../contracts/terminal-pm2';
import {localToolEnvironment} from './terminal-agent-tools';
import type {RemoteShell} from './terminal-remote-shell';
import {softwarePath} from './terminal-software';

const run=promisify(execFile);
const query=softwarePath+`
command -v pm2 >/dev/null || { printf 'missing\\n'; exit; }
if [ -n "$1" ]; then export PM2_HOME="$1"; fi
dir=\${PM2_HOME:-$HOME/.pm2}
pid=$(cat "$dir/pm2.pid" 2>/dev/null) || pid=''
case "$pid" in ''|*[!0-9]*) printf 'inactive\\n'; exit;; esac
if [ ! -S "$dir/rpc.sock" ] || ! kill -0 "$pid" 2>/dev/null; then printf 'inactive\\n'; exit; fi
export NO_COLOR=1
if [ -n "$2" ]; then printf 'logs\\n'; exec pm2 logs "$2" --nostream --lines 100; fi
printf 'list\\n'
exec pm2 jlist`;

const entry=z.object({pm_id:z.number().int(),name:z.string(),pm2_env:z.object({status:z.string(),restart_time:z.number()}),
  monit:z.object({cpu:z.number(),memory:z.number()})});

export async function readPm2(remote:RemoteShell|undefined,home:unknown,id:unknown):Promise<Pm2View> {
  const dir=z.string().startsWith('/').max(4096).refine(s=>!s.includes('\0')).optional().parse(home);
  const processId=z.number().int().nonnegative().optional().parse(id);
  const args=[dir ?? '',processId===undefined ? '' : String(processId)];
  let stdout:string;
  try {
    ({stdout}=await run(remote?.binary ?? '/bin/sh',remote ? remote.transferArgs(query,args) : ['-c',query,'--',...args],
      {env:remote?.env ?? await localToolEnvironment(),timeout:15000,maxBuffer:8*1024*1024}));
  } catch(e) {
    // jlist contains application environment variables. Never include its stdout in an IPC error.
    throw new Error('读取 PM2 失败。'+((e as {stderr?:string}).stderr?.trim().slice(0,300) || '请检查连接后重试。'));
  }
  const first=stdout.indexOf('\n'),kind=stdout.slice(0,first),body=stdout.slice(first+1);
  if(kind==='missing'||kind==='inactive') return {kind};
  if(kind==='logs') return {kind,output:stripVTControlCharacters(body).replace(/^\[TAILING\][^\n]*\n/,'').trimEnd()};
  if(kind!=='list') throw new Error('PM2 返回了无法识别的数据。');
  try {
    const rows=z.array(entry).parse(JSON.parse(body));
    return {kind,processes:rows.map(row=>({id:row.pm_id,name:row.name,status:row.pm2_env.status,restarts:row.pm2_env.restart_time,
      cpu:row.monit.cpu,memory:row.monit.memory}))};
  } catch { throw new Error('无法解析 PM2 进程列表。'); }
}
