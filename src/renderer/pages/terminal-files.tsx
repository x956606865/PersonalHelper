import {useEffect,useRef,useState} from 'react';
import {TransferCopyName} from './terminal-transfer-copy-name';
import {TransferProgress} from './terminal-transfer-progress';
import type {BackgroundTask} from '../../contracts/terminal-background';
import {TerminalFileEditor} from './terminal-file-editor';
import {TerminalFileLog} from './terminal-file-log';
import {Dialog,useToast} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {canKeepBoth,type RemoteFileEntry,type TransferSelection} from '../../contracts/terminal';

export interface TransferTarget {pane:string; host:string; cwd:string; paths:TransferSelection[]}
const message=(error:unknown)=>String(error instanceof Error?error.message:error).replace(/^Error invoking remote method .*?: Error: /,'');

function DirectoryPath({cwd,open,disabled}:{cwd:string;open:(dir:string)=>void;disabled:boolean}) {
  const parts=['',...cwd.split('/').filter(Boolean)];
  return <nav className="ssh-directory-path" aria-label="远端路径" title={cwd}>
    {parts.map((part,index)=>{
      const dir=parts.slice(0,index+1).join('/') || '/';
      const current=index===parts.length-1;
      return <span key={dir}>{index>0 && <Icon name="chevronRight" size={12}/>}
        {current?<strong aria-current="location">{part || '/'}</strong>:
          <button type="button" aria-label={'前往 '+dir} disabled={disabled} onClick={()=>open(dir)}>{part || '/'}</button>}
      </span>;
    })}
  </nav>;
}

export function TerminalFiles({target,close}:{target:TransferTarget;close:()=>void}) {
  const {pane,host}=target,client=api.terminal!;
  const toast=useToast();
  const [cwd,setCwd]=useState(target.cwd);
  const [copyFile,setCopyFile]=useState<TransferSelection>();
  const [paths,setPaths]=useState(target.paths);
  const [download,setDownload]=useState<{folder:string;destination:string}>();
  const verb=download?'下载':'上传';
  const [job,setJob]=useState<string>();
  const [progress,setProgress]=useState<BackgroundTask>();
  const [attempt,setAttempt]=useState(0);
  const finish=useRef(close);finish.current=close;
  const [retry,setRetry]=useState(false);
  const [review,setReview]=useState(target.paths.length>0);
  const [entries,setEntries]=useState<RemoteFileEntry[]>();
  const [name,setName]=useState('');
  const [editing,setEditing]=useState<string>();
  const [log,setLog]=useState<string>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const list=useRef<HTMLDivElement>(null);
  const focusListing=useRef(false);
  const conflicts=paths.filter(item=>item.conflict).length;
  const selected=entries?.find(entry=>entry.name===name);
  useEffect(()=>{
    if(review)return;
    let current=true;
    setEntries(undefined);setName('');setError('');
    client.listRemoteEntries(pane,cwd).then(items=>{
      if(current){setEntries(items);setName(items[0]?.name ?? '');}
    },reason=>{if(current){setError(message(reason));setEntries([]);}});
    return ()=>{current=false;};
  },[pane,cwd,client,review,revision]);
  useEffect(()=>{
    if(entries && focusListing.current){
      focusListing.current=false;
      (list.current?.querySelector<HTMLButtonElement>('button') ?? list.current)?.focus();
    }
  },[entries]);

  function browse(dir:string){
    setEntries(undefined);setName('');setError('');
    focusListing.current=true;setCwd(dir);
  }
  function enter(entry:RemoteFileEntry){
    browse((cwd.endsWith('/')?cwd:cwd+'/')+entry.name);
  }
  async function choose(){
    setBusy(true);setError('');
    try {
      const picked=await client.chooseUploadFiles(pane,cwd);
      if(picked.length){setJob(undefined);setProgress(undefined);setDownload(undefined);setPaths(picked);setRetry(false);setReview(true);}
    }catch(reason){setError(message(reason));}finally{setBusy(false);}
  }
  async function chooseDownload(folder:string){
    setBusy(true);setError('');
    try{
      const picked=await client.chooseDownloadDirectory(pane,cwd,folder);
      if(picked){
        setJob(undefined);setProgress(undefined);setDownload({folder,destination:picked.destination});setPaths(picked.paths);setRetry(false);setReview(true);
      }
    }catch(reason){setError(message(reason));}finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!job)return;
    let active=true,timer:number;
    async function refresh(){
      try{
        const snapshot=await client.backgroundSnapshot(job);
        if(!active)return;
        const task=snapshot.tasks.find(t=>t.id===job);
        if(!task)throw new Error('找不到这次传输。');
        setProgress(task);
        if(task.status==='running'||task.status==='stopping'){timer=window.setTimeout(refresh,350);return;}
        setBusy(false);
        if(task.status==='succeeded'){toast('success',task.command+'完成');finish.current();return;}
        setPaths(snapshot.pending??[]);setReview(true);setRetry(true);
        setError(task.transfer?.disconnected?'SSH 已断开。重新连接此主机后，可在后台任务中心继续未完成项。':task.status==='stopped'?'传输已停止。':'请处理下列未'+verb+'项后重试。');
      }catch(reason){if(active){setBusy(false);setError(message(reason));}}
    }
    void refresh();
    return ()=>{active=false;window.clearTimeout(timer);};
  },[job,attempt,client,verb,toast]);

  async function transfer(item?:string){
    if(!review && selected?.kind==='directory'){enter(selected);return;}
    setBusy(true);setError('');
    try{
      if(job){
        await client.retryFileTransfer(job,item);
        setProgress(undefined);setAttempt(n=>n+1);
      }else if(review){
        setJob(await client.startFileTransfer(pane,cwd,download?'download':'upload',paths.map(file=>file.id)));
      }else if(selected){
        const id=await client.downloadFile(pane,cwd,selected.name);
        if(!id){setBusy(false);return;}
        setDownload({folder:selected.name,destination:''});setReview(true);setJob(id);
      }
    }catch(reason){setBusy(false);setError(message(reason));}
  }

  function focusSelected(){requestAnimationFrame(()=>list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus());}
  if(copyFile)return <TransferCopyName file={copyFile} scope={job?{job}:{pane,cwd,direction:download?'download':'upload'}}
    destination={download?'本机 · '+download.destination:host+' · '+cwd} close={()=>setCopyFile(undefined)}
    onSave={updated=>{setPaths(rest=>rest.map(item=>item.id===updated.id?updated:item));setCopyFile(undefined);}}/>;
  if(editing)return <TerminalFileEditor pane={pane} cwd={cwd} name={editing} host={host} back={()=>{setEditing(undefined);focusSelected();}}/>;
  if(log)return <TerminalFileLog pane={pane} cwd={cwd} name={log} host={host} close={close}
    back={()=>{setLog(undefined);focusSelected();}}/>;

  if(job && busy)return <Dialog wide title="SSH 文件传输" closeLabel="收起" onClose={close} footer={<>
    <button className="btn btn-secondary" disabled={progress?.status==='stopping'} onClick={()=>void client.stopBackground(job).catch(e=>setError(message(e)))}>停止传输</button>
    <button className="btn btn-primary" onClick={close}>收起到后台</button></>}>
    <div className="ssh-file-browser"><header><Icon name="server"/><strong>{host}</strong></header><code>{cwd}</code>
      {progress?<TransferProgress task={progress}/>:<span>正在传输…</span>}{error && <p role="alert">{error}</p>}</div>
  </Dialog>;
  return <Dialog wide title="SSH 文件传输" closeLabel="关闭" onClose={()=>{if(!busy)close();}} footer={<>
    {review?<button className="btn btn-ghost ssh-browse-back" disabled={busy} onClick={()=>{setJob(undefined);setProgress(undefined);setReview(false);setDownload(undefined);setPaths([]);}}>返回目录</button>:
      <button className="btn btn-secondary ssh-browse-back" disabled={busy} onClick={()=>void choose()}>上传到此处</button>}
    {!review && selected?.kind==='directory' && <button className="btn btn-secondary" disabled={busy} onClick={()=>void chooseDownload(selected.name)}>下载到…</button>}
    {!review && selected?.kind==='file' && <button className="btn btn-secondary" disabled={busy} onClick={()=>setEditing(selected.name)}>编辑文本</button>}
    {!review && selected?.kind==='file' && <button className="btn btn-secondary" disabled={busy} onClick={()=>setLog(selected.name)}>查看日志</button>}
    <button className="btn btn-ghost" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || (review?!paths.length:!selected)} onClick={()=>void transfer()}>
      {busy?'处理中…':review?(progress?.transfer?.disconnected?'继续未完成项':retry?'重试未'+verb+'项':verb):selected?.kind==='directory'?'打开文件夹':'下载到…'}</button>
  </>}>
    <div className="ssh-file-browser">
      <header><Icon name="server"/><strong>{host}</strong>
        {!review && <button className="btn btn-ghost btn-icon btn-sm" title="刷新目录" aria-label="刷新目录" disabled={busy || !entries}
          onClick={()=>{setEntries(undefined);setRevision(i=>i+1);}}><Icon name="refresh" size={14}/></button>}
      </header>
      {review?<>{download?<dl className="ssh-download-locations">
        <dt>{download.destination?'远端目录':'远端文件'}</dt><dd>{[cwd.replace(/\/$/,''),download.folder].join('/')}</dd>
        <dt>保存到本机</dt><dd>{download.destination || progress?.transfer?.destination}</dd>
      </dl>:<code className="ssh-upload-destination">{cwd}</code>}
        <div className="ssh-upload-summary"><strong>{retry?'待重试':'待'+verb} · {paths.length} 项{!retry && conflicts>0 && '（将跳过 '+conflicts+' 项冲突）'}</strong>
          {(!download || download.destination) && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void (download?chooseDownload(download.folder):choose())}>重新选择…</button>}
        </div>
        <div className="ssh-upload-files" aria-label={verb+'清单'}>{paths.map(file=><div key={file.id}>
          <Icon name={file.kind==='directory'?'folder':'file'} size={16}/>
          <span>{file.name}{file.kind==='directory' && '/'}{file.targetName && <em>另存为 {file.targetName.split('/').at(-1)}</em>}</span>
          {file.conflict && <small>{file.conflict}</small>}
          {canKeepBoth(file) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setCopyFile(file)}>{file.targetName?'改名':'保留两份'}</button>}
          {retry && paths.length>1 && <button className="btn btn-secondary btn-sm" disabled={busy}
            aria-label={'重试 '+file.name} onClick={()=>void transfer(file.id)}>重试</button>}
        </div>)}</div></>:<>
        <DirectoryPath cwd={cwd} open={browse} disabled={busy}/>
        <div className="ssh-directory-list" ref={list} role="group" aria-label="远端文件" tabIndex={-1}>
          {!entries?<p role="status">正在读取目录…</p>:entries.length?entries.map(entry=>
            <button type="button" key={entry.name} disabled={busy} aria-pressed={name===entry.name} aria-label={entry.name}
              aria-description={entry.kind==='directory'?'文件夹':'文件'} tabIndex={name===entry.name?0:-1}
              onFocus={()=>setName(entry.name)} onClick={()=>setName(entry.name)}
              onDoubleClick={()=>{if(entry.kind==='directory')enter(entry);}}
              onKeyDown={event=>{
                if(event.key==='Enter' && entry.kind==='directory'){event.preventDefault();enter(entry);return;}
                const row=event.currentTarget;
                const next=event.key==='ArrowDown'?row.nextElementSibling:event.key==='ArrowUp'?row.previousElementSibling:
                  event.key==='Home'?list.current?.firstElementChild:event.key==='End'?list.current?.lastElementChild:undefined;
                if(next instanceof HTMLButtonElement){event.preventDefault();next.focus();}
              }}>
              <Icon name={entry.kind==='directory'?'folder':'file'} size={16}/><span>{entry.name}</span>
              {entry.kind==='directory' && <Icon name="chevronRight" size={12}/>}
            </button>):!error && <p>目录为空</p>}
        </div>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  </Dialog>;
}
