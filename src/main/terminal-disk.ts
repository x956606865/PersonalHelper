import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {DiskMount,DiskMountList,DiskScan,DirectoryUsage} from '../contracts/terminal-disk';
import type {RemoteShell} from './terminal-remote-shell';

const run=promisify(execFile);
const options={env:{LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},maxBuffer:8*1024*1024};
export async function diskMounts(remote?:RemoteShell):Promise<DiskMountList> {
  let output:string,partial=false;
  try {
    output=remote ? await remote.readFileNames('LC_ALL=C exec df -Pk',[]) : (await run('/bin/df',['-Pk'],{...options,timeout:15000})).stdout;
  } catch(reason){
    const error=reason as {code?:number;stdout?:string;stderr?:string};
    if(error.code!==1 || !error.stdout?.trim())throw new Error(error.stderr?.trim().slice(-400) || '读取挂载点失败，请检查当前主机。');
    output=error.stdout;partial=true;
  }
  const mounts:DiskMount[]=[];
  for(const line of output.split('\n')){
    const match=/\s+(\d+)\s+\d+\s+(-?\d+)\s+\d+%\s+(\/.*)$/.exec(line);
    if(match)mounts.push({path:match[3]!,total:Number(match[1])*1024,available:Number(match[2])*1024});
  }
  if(!mounts.length)throw new Error('主机没有返回可识别的挂载点。');
  return {mounts,partial};
}

// Closing this private channel's stdin cancels du on its own host, including over SSH.
const scanScript=`
export LC_ALL=C
cd "$1" || exit 2
du -k -x -d 1 . </dev/null &
worker=$!
exec 3<&0
(read -r stop <&3; kill "$worker" 2>/dev/null) &
watcher=$!
wait "$worker"
status=$?
kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
exit "$status"
`;

function parseUsage(output:string):DirectoryUsage[] {
  const rows:DirectoryUsage[]=[];
  let row:DirectoryUsage|undefined;
  for(const line of output.replace(/\n$/,'').split('\n')){
    const match=/^(\d+)\t\.(?:\/(.*))?$/.exec(line);
    if(match){
      row=match[2]===undefined ? undefined : {name:match[2],bytes:Number(match[1])*1024};
      if(row)rows.push(row);
    }else if(row)row.name+='\n'+line;
  }
  return rows.sort((a,b)=>b.bytes-a.bytes || a.name.localeCompare(b.name));
}

export function startDiskScan(path:string,remote?:RemoteShell) {
  if(typeof path!=='string' || !path.startsWith('/') || path.includes('\0'))throw new Error('请输入绝对目录路径。');
  const command=remote ? run(remote.binary,remote.transferArgs(scanScript,[path]),{...options,env:remote.env})
    : run('/bin/sh',['-c',scanScript,'--',path],options);
  const input=command.child.stdin;
  input?.on('error',()=>{}); // The scan can finish before the cancel click arrives.
  let cancelled=false;
  async function result():Promise<DiskScan|null>{
    try {
      const {stdout}=await command;
      return cancelled?null:{directories:parseUsage(stdout),partial:false};
    }catch(reason){
      if(cancelled)return null;
      const error=reason as {code?:number;stdout?:string;stderr?:string};
      if(error.code===1 && error.stdout?.trim())return {directories:parseUsage(error.stdout),partial:true};
      throw new Error(error.stderr?.trim().slice(-400) || '扫描目录失败。');
    }
  }
  return {result:result(),cancel:()=>{cancelled=true;input?.end();}};
}
