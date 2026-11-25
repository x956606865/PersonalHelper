import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdtemp,open,rename,rm} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {remoteLogLimit,type RemoteLogChunk} from '../contracts/terminal';
import type {RemoteFileEntry} from '../contracts/terminal';
import type {SshConnection} from './terminal-ssh';

function directory(cwd:string) {
  if (typeof cwd!=='string' || !isAbsolute(cwd) || cwd.includes('\0')) throw new Error('无效的远端目录。');
  return cwd;
}
function filename(name:string) {
  if (!name || name==='.' || name==='..' || name!==basename(name) || name.includes('\0')) throw new Error('无效的文件名。');
  return name;
}
// The native picker and the preload's File bridge are the only issuers. Each window
// has one transfer dialog. A fresh choice replaces its previous selection.
export class UploadSelections {
  private batches=new Map<number,{pane:string;cwd:string;files:Map<string,string>}>();
  select(owner:number,pane:string,cwd:string,paths:string[]) {
    directory(cwd);
    const files=new Map<string,string>();
    for(const path of paths) {
      if(!isAbsolute(path) || path.includes('\0'))throw new Error('请选择本机文件。');
      files.set(randomUUID(),path);
    }
    this.batches.set(owner,{pane,cwd,files});
    return [...files].map(([id,path])=>({id,name:basename(path)}));
  }
  take(owner:number,pane:string,cwd:string,id:string) {
    const batch=this.batches.get(owner);
    const path=batch?.files.get(id);
    if(!batch || !path || batch.pane!==pane || batch.cwd!==cwd)throw new Error('请选择要上传到此处的本机文件。');
    batch.files.delete(id);
    if(!batch.files.size)this.clear(owner);
    return path;
  }
  clear(owner:number){this.batches.delete(owner);}
}

const listScript=`cd "$1" || exit 1
[ -r . ] && [ -x . ] || { echo '没有读取此目录的权限。' >&2; exit 1; }
for file in ./* ./.[!.]* ./..?*; do
  if [ -d "$file" ]; then kind=d
  elif [ -f "$file" ]; then kind=f
  else continue
  fi
  printf '%s%s\\0' "$kind" "\${file#./}"
done`;
export async function remoteEntries(remote:SshConnection,cwd:string):Promise<RemoteFileEntry[]> {
  const args=[directory(cwd)];
  let list:string;
  try { list=await remote.readFileNames(listScript,args); }
  catch(reason){throw new Error((reason as {stderr?:string}).stderr?.trim() || '读取远端目录失败。');}
  const entries=list.split('\0').filter(Boolean).map((item):RemoteFileEntry=>({
    kind:item[0]==='d'?'directory':'file',name:item.slice(1),
  }));
  return entries.sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory') || a.name.localeCompare(b.name));
}

function channel(remote:SshConnection,script:string,args:string[]) {
  const child=spawn('/usr/bin/ssh',remote.transferArgs(script,args),{stdio:'pipe'});
  let error='';
  child.stderr.on('data',data=>{error=(error+data).slice(-2000);});
  const closed=new Promise<void>((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>code===0 ? resolve() : reject(new Error(error.trim() || 'SSH 文件传输中断。')));
  });
  return {child,closed};
}
// Follow owns a separate SSH channel. EOF on its stdin stops the remote tail even for an idle file.
const logScript=`cd "$1" || exit 1
file="./$2"
[ -f "$file" ] && [ -r "$file" ] || { echo '请选择当前账号可读的普通文件。' >&2; exit 1; }
if [ "$3" = follow ]; then set -- -f; else set --; fi
tail -n 200 "$@" "$file" </dev/null &
worker=$!
exec 3<&0
(read -r stop <&3; kill "$worker" 2>/dev/null) &
watcher=$!
wait "$worker"
status=$?
kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
exit "$status"`;

export function openRemoteLog(remote:SshConnection,cwd:string,name:string,token:string,follow:boolean,send:(chunk:RemoteLogChunk)=>void) {
  const {child,closed}=channel(remote,logScript,[directory(cwd),filename(name),follow?'follow':'preview']);
  let stopped=false,pending='',truncated=false,timer:ReturnType<typeof setTimeout>|undefined;
  function flush(){
    clearTimeout(timer);timer=undefined;
    if(!stopped && pending)send({token,text:pending,truncated});
    pending='';truncated=false;
  }
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',(text:string)=>{
    if(stopped)return;
    pending+=text;
    if(pending.length>remoteLogLimit){pending=pending.slice(-remoteLogLimit);truncated=true;}
    timer??=setTimeout(flush,100);
  });
  child.stdin.on('error',()=>{});
  return {token,closed:closed.catch(error=>{if(!stopped)throw error;}).finally(flush),
    stop:()=>{stopped=true;child.stdin.end();}};
}

const uploadScript=`set -eu
cd "$1"
dest=./$2
if [ -e "$dest" ] || [ -L "$dest" ]; then echo '目标已有同名文件或目录' >&2; exit 1; fi
tmp=$(mktemp .rei-upload.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
[ "$(wc -c < "$tmp" | tr -d ' ')" = "$3" ] || { echo '文件长度不符' >&2; exit 1; }
ln "$tmp" "$dest"`;
export async function uploadRemote(remote:SshConnection,cwd:string,source:string) {
  directory(cwd);
  if (!isAbsolute(source)) throw new Error('请选择本机文件。');
  const file=await open(source,'r');
  try {
    const stat=await file.stat();
    if (!stat.isFile()) throw new Error('请选择普通文件。');
    const {child,closed}=channel(remote,uploadScript,[cwd,filename(basename(source)),String(stat.size)]);
    child.stdout.resume();
    const sent=pipeline(file.createReadStream(),child.stdin);
    await Promise.all([closed,sent]).catch(async error=>{child.kill();await Promise.allSettled([closed,sent]);throw error;});
  } finally {await file.close();}
}

export async function downloadRemote(remote:SshConnection,cwd:string,name:string,destination:string) {
  directory(cwd);filename(name);
  const tmp=await mkdtemp(join(dirname(destination),'.rei-download-'));
  const staged=join(tmp,'file');
  try {
    const {child,closed}=channel(remote,'cd "$1" && [ -f "./$2" ] && exec cat "./$2"',[cwd,name]);
    child.stdin.end();
    const written=pipeline(child.stdout,createWriteStream(staged,{flags:'wx',mode:0o600}));
    await Promise.all([closed,written]).catch(async error=>{child.kill();await Promise.allSettled([closed,written]);throw error;});
    await rename(staged,destination);
  } finally {await rm(tmp,{recursive:true,force:true});}
}
