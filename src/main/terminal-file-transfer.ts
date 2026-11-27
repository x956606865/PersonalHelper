import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile,spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {link,lstat,mkdir,mkdtemp,open,readdir,rename,rm} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {canKeepBoth,localNameConflict,remoteNameConflict,remoteLogLimit,type RemoteLogChunk} from '../contracts/terminal';
import type {RemoteFileEntry,TransferSelection} from '../contracts/terminal';
import type {SshConnection} from './terminal-ssh';

function directory(cwd:string) {
  if (typeof cwd!=='string' || !isAbsolute(cwd) || cwd.includes('\0')) throw new Error('无效的远端目录。');
  return cwd;
}
function filename(name:string) {
  if (typeof name!=='string' || !name || name==='.' || name==='..' || name!==basename(name) || name.includes('\0')) throw new Error('无效的文件名。');
  return name;
}
type TransferEntry=Omit<TransferSelection,'id'>;
export type UploadEntry=TransferEntry & {source:string};
export type DownloadEntry=TransferEntry & {destination:string};

// Both inspection and transfer walk the same relative path. Only transfer creates parents.
const inspectPath=`inspect_path() {
  status=ready
  rest=$1
  parent=.
  while [ "$rest" != "\${rest#*/}" ]; do
    parent="$parent/\${rest%%/*}"
    rest=\${rest#*/}
    if [ -L "$parent" ] || { [ -e "$parent" ] && [ ! -d "$parent" ]; }; then status=parent; return; fi
    if [ "$3" = create ] && [ ! -d "$parent" ]; then mkdir -p "$parent" || exit 1; fi
  done
  dest="$parent/$rest"
  if [ -L "$dest" ] || [ -e "$dest" ]; then
    if [ "$2" != directory ] || [ ! -d "$dest" ] || [ -L "$dest" ]; then status=exists; fi
  fi
}`;
const inspectUploads=`set -eu
cd "$1"
shift
${inspectPath}
while [ "$#" -gt 0 ]; do inspect_path "$1" "$2" check; printf '%s\\n' "$status"; shift 2; done`;
async function uploadMetadata(remote:SshConnection,script:string,args:string[]) {
  try{return await remote.readFileNames(script,args);}
  catch(reason){throw new Error((reason as {stderr?:string}).stderr?.trim() || '无法访问远端上传目录。');}
}
export async function prepareUploads(remote:SshConnection,cwd:string,paths:string[]) {
  directory(cwd);
  const entries:UploadEntry[]=[];
  async function visit(source:string,name:string) {
    const info=await lstat(source);
    if(info.isFile()){entries.push({source,name,kind:'file'});return;}
    if(!info.isDirectory())throw new Error('请选择普通文件或文件夹，无法上传：'+name);
    const children=(await readdir(source)).sort();
    if(!children.length)entries.push({source,name,kind:'directory'});
    for(const child of children)await visit(join(source,child),name+'/'+child);
  }
  for(const source of paths){
    if(!isAbsolute(source) || source.includes('\0'))throw new Error('请选择本机文件或文件夹。');
    await visit(source,filename(basename(source)));
  }
  for(let i=0;i<entries.length;i+=24){
    const batch=entries.slice(i,i+24);
    const result=await uploadMetadata(remote,inspectUploads,[cwd,...batch.flatMap(item=>[item.name,item.kind])]);
    const statuses=result.trimEnd().split('\n');
    if(statuses.length!==batch.length)throw new Error('未能核对远端文件，请重新选择。');
    batch.forEach((item,index)=>{
      switch(statuses[index]){
        case 'ready':break;
        case 'exists':item.conflict=remoteNameConflict;break;
        case 'parent':item.conflict='远端上级路径不是普通目录';break;
        default:throw new Error('未能核对远端文件，请重新选择。');
      }
    });
  }
  return entries;
}

export async function setCopyName(entries:Map<string,TransferEntry>,id:string,leaf:string|null,remote:SshConnection,cwd:string,destination?:string):Promise<TransferSelection>{
  const entry=entries.get(id);
  if(!entry || !canKeepBoth(entry))throw new Error('请选择存在同名冲突的普通文件。');
  let targetName:string|undefined;
  if(leaf!==null){
    if(!filename(leaf).trim() || leaf===basename(entry.name))throw new Error('请输入其他文件名。');
    targetName=join(dirname(entry.name),leaf);
    for(const [otherId,other] of entries){
      const otherPath=other.targetName ?? other.name;
      if(otherId!==id && (otherPath===targetName || otherPath.startsWith(targetName+'/')))throw new Error('清单中已有这个目标名称。');
    }
    const conflict=destination===undefined
      ? (await uploadMetadata(remote,inspectUploads,[cwd,targetName,'file'])).trim()!=='ready'
      : await localTarget({destination,name:targetName,kind:'file'},false);
    if(conflict)throw new Error('这个目标名称不可用，请换一个文件名。');
  }
  entry.targetName=targetName;
  entry.conflict=targetName?undefined:destination===undefined?remoteNameConflict:localNameConflict;
  return {id,name:entry.name,kind:entry.kind,targetName,conflict:entry.conflict};
}

// The native picker and the preload's File bridge are the only issuers. Each window
// has one transfer dialog. A fresh choice replaces its previous selection.
export class TransferSelections<T extends TransferEntry> {
  private batches=new Map<number,{pane:string;cwd:string;files:Map<string,T>}>();
  select(owner:number,pane:string,cwd:string,entries:T[]):TransferSelection[] {
    const files=new Map<string,T>(entries.map(entry=>[randomUUID(),entry]));
    this.batches.set(owner,{pane,cwd,files});
    return [...files].map(([id,{name,kind,conflict}])=>({id,name,kind,conflict}));
  }
  setCopyName(owner:number,pane:string,cwd:string,id:string,leaf:string|null,remote:SshConnection){
    const batch=this.batches.get(owner);
    if(!batch || batch.pane!==pane || batch.cwd!==cwd)throw new Error('请重新选择此窗格要传输的文件。');
    const entry=batch.files.get(id);
    const destination=entry && 'destination' in entry && typeof entry.destination==='string'?entry.destination:undefined;
    return setCopyName(batch.files,id,leaf,remote,cwd,destination);
  }
  take(owner:number,pane:string,cwd:string,ids:string[]) {
    const batch=this.batches.get(owner);
    if(!batch || batch.pane!==pane || batch.cwd!==cwd || !Array.isArray(ids) || !ids.length ||
      new Set(ids).size!==ids.length || !ids.every(id=>batch.files.has(id)))throw new Error('请重新选择此窗格要传输的文件。');
    const items=ids.map(id=>({id,...batch.files.get(id)!}));
    for(const id of ids)batch.files.delete(id);
    return items;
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

function channel(remote:SshConnection,script:string,args:string[],signal?:AbortSignal) {
  signal?.throwIfAborted();
  const child=spawn(remote.binary,remote.transferArgs(script,args),{stdio:'pipe',env:remote.env,signal});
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
${inspectPath}
inspect_path "$2" "$3" create
case "$status" in
  exists) echo '远端已有同名项' >&2; exit 1;;
  parent) echo '远端上级路径不是普通目录' >&2; exit 1;;
esac
if [ "$3" = directory ]; then mkdir -p "$dest"; exit; fi
tmp=$(mktemp "$parent/.rei-upload.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
[ "$(wc -c < "$tmp" | tr -d ' ')" = "$4" ] || { echo '文件长度不符' >&2; exit 1; }
ln "$tmp" "$dest"`;
export interface TransferControl {signal:AbortSignal;progress:(bytes:number)=>void}
export async function uploadRemote(remote:SshConnection,cwd:string,{source,name,kind,targetName}:UploadEntry,control:TransferControl) {
  directory(cwd);
  if (!isAbsolute(source)) throw new Error('请选择本机文件。');
  if(kind==='directory'){await uploadMetadata(remote,uploadScript,[cwd,name,kind]);return;}
  const file=await open(source,'r');
  try {
    const stat=await file.stat();
    if (!stat.isFile()) throw new Error('请选择普通文件。');
    const {child,closed}=channel(remote,uploadScript,[cwd,targetName ?? name,kind,String(stat.size)],control.signal);
    child.stdout.resume();
    const input=file.createReadStream();
    input.on('data',chunk=>control.progress(chunk.length));
    const sent=pipeline(input,child.stdin,{signal:control.signal});
    await Promise.all([closed,sent]).catch(async error=>{child.kill();await Promise.allSettled([closed,sent]);throw error;});
  } finally {await file.close();}
}

export async function downloadRemote(remote:SshConnection,cwd:string,name:string,destination:string,control:TransferControl) {
  directory(cwd);filename(name);
  await receiveFile(remote,'cd "$1" && [ -f "./$2" ] && exec cat "./$2"',[cwd,name],destination,true,control);
}

async function receiveFile(remote:SshConnection,script:string,args:string[],destination:string,replace:boolean,control:TransferControl) {
  const tmp=await mkdtemp(join(dirname(destination),'.rei-download-'));
  const staged=join(tmp,'file');
  try {
    const {child,closed}=channel(remote,script,args,control.signal);
    child.stdin.end();
    child.stdout.on('data',chunk=>control.progress(chunk.length));
    const written=pipeline(child.stdout,createWriteStream(staged,{flags:'wx',mode:0o600}),{signal:control.signal});
    await Promise.all([closed,written]).catch(async error=>{child.kill();await Promise.allSettled([closed,written]);throw error;});
    control.signal.throwIfAborted();
    if(replace)await rename(staged,destination);
    else await link(staged,destination).catch((reason:NodeJS.ErrnoException)=>{
      if(reason.code==='EEXIST')throw new Error(localNameConflict);
      throw reason;
    });
  } finally {await rm(tmp,{recursive:true,force:true});}
}

const folderListing=`set -eu
cd "$1"
[ ! -L "./$2" ] && [ -d "./$2" ] || { echo '请选择普通文件夹。' >&2; exit 1; }
find "./$2" -exec sh -c 'for p do
  if [ -L "$p" ]; then type=x
  elif [ -d "$p" ]; then type=d
  elif [ -f "$p" ]; then type=f
  else type=x; fi
  printf "%s%s\\0" "$type" "$p"
done' sh {} +`;

async function localTarget({destination,name,kind}:DownloadEntry,create:boolean) {
  const parts=name.split('/');
  let target=destination;
  for(const [i,part] of parts.entries()){
    target=join(target,part);
    const directoryNeeded=i<parts.length-1 || kind==='directory';
    const info=await lstat(target).catch((error:NodeJS.ErrnoException)=>{
      if(error.code!=='ENOENT')throw error;
      return undefined;
    });
    if(info && (!directoryNeeded || !info.isDirectory())){
      return i<parts.length-1?'本机上级路径不是普通目录':localNameConflict;
    }
    if(!info && directoryNeeded && create)await mkdir(target);
  }
}

export async function prepareDownloads(remote:SshConnection,cwd:string,folder:string,destination:string) {
  let listing:string;
  directory(cwd);filename(folder);directory(destination);
  try{listing=await remote.readFileNames(folderListing,[cwd,folder]);}
  catch(reason){throw new Error((reason as {stderr?:string}).stderr?.trim() || '读取远端文件夹失败。');}
  const directoriesWithChildren=new Set<string>();
  const entries=listing.split('\0').filter(Boolean).map(record=>{
    const name=record.slice(3);
    if(record.slice(1,3)!=='./' || (name!==folder && !name.startsWith(folder+'/')))throw new Error('无效的远端文件路径。');
    name.split('/').forEach(filename);
    if(record[0]!=='f' && record[0]!=='d')throw new Error('文件夹中包含符号链接或特殊文件：'+name);
    directoriesWithChildren.add(dirname(name));
    const entry:DownloadEntry={destination,name,kind:record[0]==='d'?'directory':'file'};
    return entry;
  });
  const leaves=entries.filter(item=>!directoriesWithChildren.has(item.name)).sort((a,b)=>a.name.localeCompare(b.name));
  if(!leaves.length)throw new Error('未取得远端文件清单。');
  for(const entry of leaves)entry.conflict=await localTarget(entry,false);
  return leaves;
}

const readFolderItem=`set -eu
cd "$1"
${inspectPath}
inspect_path "$2" "$3" check
[ "$status" != parent ] && [ ! -L "$dest" ] || { echo '远端路径已改变。' >&2; exit 1; }
if [ "$3" = directory ]; then [ -d "$dest" ] || { echo '远端目录已改变。' >&2; exit 1; }
else [ -f "$dest" ] || { echo '远端文件已改变。' >&2; exit 1; }; exec cat "$dest"; fi`;
export async function downloadFolderItem(remote:SshConnection,cwd:string,entry:DownloadEntry,control:TransferControl) {
  const args=[directory(cwd),entry.name,entry.kind];
  if(entry.kind==='directory'){
    try{await remote.readFileNames(readFolderItem,args);}
    catch(reason){throw new Error((reason as {stderr?:string}).stderr?.trim() || '读取远端目录失败。');}
  }
  control.signal.throwIfAborted();
  const name=entry.targetName ?? entry.name;
  const conflict=await localTarget({...entry,name},true);
  if(conflict)throw new Error(conflict);
  if(entry.kind==='file'){
    await receiveFile(remote,readFolderItem,args,join(entry.destination,name),false,control);
  }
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
