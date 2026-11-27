import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile,spawn} from 'node:child_process';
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
  async upload(owner:number,pane:string,cwd:string,id:string,send:(path:string)=>Promise<void>) {
    const batch=this.batches.get(owner);
    const path=batch?.files.get(id);
    if(!batch || !path || batch.pane!==pane || batch.cwd!==cwd)throw new Error('请选择要上传到此处的本机文件。');
    batch.files.delete(id);
    // Reserve only during transfer. Restore the same selection on a retriable failure.
    try { await send(path); }
    catch(error){batch.files.set(id,path);throw error;}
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
if [ "$3" = follow ]; then set -- -F; else set --; fi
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

const execute=promisify(execFile);
const textLimit=512*1024;
const textFileScript=String.raw`set -eu
cd "$1"
file=./$2
limit=$3
fail(){ printf '%s\n' "$1" >&2; exit 1; }
conflict(){ printf conflict; exit 0; }
if [ "$#" -eq 3 ]; then
  [ ! -L "$file" ] || fail '请选择符号链接指向的原文件。'
  [ -f "$file" ] && [ -r "$file" ] || fail '请选择当前账号可读的普通文件。'
  exec head -c "$((limit+1))" "$file"
fi
[ -f "$file" ] && [ ! -L "$file" ] || conflict
[ -w "$file" ] || fail '当前 SSH 账号没有文件写入权限。'
hash(){
  if command -v sha256sum >/dev/null; then sha256sum < "$1"
  else shasum -a 256 < "$1"; fi
}
expected=$4
check_revision(){
  [ -f "$file" ] && [ ! -L "$file" ] || conflict
  sum=$(hash "$file")
  [ "${'$'}{sum%% *}" = "$expected" ] || conflict
}
check_revision
umask 077
tmp=$(mktemp -d ./.rei-edit.XXXXXXXX) || fail '当前 SSH 账号不能在此目录保存文件。'
trap 'rm -rf "$tmp"' EXIT
cp -p "$file" "$tmp/new"
cat > "$tmp/new"
sum=$(hash "$tmp/new")
[ "${'$'}{sum%% *}" = "$5" ] || fail '内容传输不完整，请重新保存。'
# Some cp implementations continue if changing owner or group was denied.
metadata(){ LC_ALL=C ls -ldn "$1" | awk '{print $1, $3, $4}'; }
[ "$(metadata "$file")" = "$(metadata "$tmp/new")" ] || fail '无法保留原文件权限或属主，未保存。'
check_revision
mv -f "$tmp/new" "$file"
printf saved`;

async function textChannel(remote:SshConnection|undefined,cwd:string,name:string,extra:string[]=[],input?:string) {
  const args=[directory(cwd),filename(name),String(textLimit),...extra];
  const task=execute(remote?.binary ?? '/bin/sh',remote ? remote.transferArgs(textFileScript,args) : ['-c',textFileScript,'--',...args],{env:remote?.env,timeout:20000,maxBuffer:textLimit+4096,encoding:'buffer'});
  task.child.stdin?.on('error',()=>{}).end(input);
  try{return (await task).stdout;}
  catch(reason){throw new Error((reason as {stderr?:Buffer}).stderr?.toString().trim().slice(-600) || '读取或保存文件失败，请重新核对文件。');}
}

function validateText(text:string) {
  if(Buffer.byteLength(text)>textLimit)throw new Error('编辑器支持最大 512 KiB 的文本文件。');
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw new Error('编辑器仅支持 UTF-8 文本文件。');
  if(/\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?<!\r)\n/.test(text)))throw new Error('文件使用混合或旧式换行符，请下载后编辑。');
}

export async function readHostText(remote:SshConnection|undefined,cwd:string,name:string) {
  const bytes=await textChannel(remote,cwd,name);
  if(bytes.length>textLimit)throw new Error('编辑器支持最大 512 KiB 的文本文件。');
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw new Error('编辑器仅支持 UTF-8 文本文件。');}
  validateText(text);
  return {text,revision:createHash('sha256').update(bytes).digest('hex')};
}

export async function saveHostText(remote:SshConnection|undefined,cwd:string,name:string,revision:string,text:string) {
  if(typeof text!=='string' || typeof revision!=='string' || !/^[0-9a-f]{64}$/.test(revision))throw new Error('无效的文件版本或草稿。');
  validateText(text);
  const digest=createHash('sha256').update(text).digest('hex');
  const result=(await textChannel(remote,cwd,name,[revision,digest],text)).toString();
  if(result==='saved' || result==='conflict')return result;
  throw new Error('未收到保存结果，请重新核对远端文件。');
}
