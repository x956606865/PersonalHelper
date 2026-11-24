import {useEffect,useRef,useState} from 'react';
import {Dialog,useToast} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';

import type {UploadSelection} from '../../contracts/terminal';

export interface TransferTarget {pane:string; host:string; cwd:string; paths:UploadSelection[]}
export function TerminalFiles({target,close}:{target:TransferTarget;close:()=>void}) {
  const {pane,host,cwd}=target,client=api.terminal!;
  const toast=useToast();
  const [paths,setPaths]=useState(target.paths);
  const [mode,setMode]=useState<'download'|'upload'>(target.paths.length?'upload':'download');
  const [files,setFiles]=useState<string[]>([]);
  const selectedMode=useRef<HTMLButtonElement>(null);
  useEffect(()=>{selectedMode.current?.focus();},[]);
  const [loading,setLoading]=useState(true);
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    if (mode!=='download') return;
    let current=true;
    setLoading(true);setName('');
    void client.listRemoteFiles(pane,cwd).then(names=>{
      if(current){setFiles(names);setName(names[0] ?? '');}
    },e=>{if(current){setFiles([]);setError(String(e));}}).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[mode,pane,cwd,client]);
  const choose=async()=>{
    try {
      const picked=await client.chooseUploadFiles(pane,cwd);
      if(picked.length) {setPaths(picked);setError('');}
    } catch(e){setError(String(e));}
  };
  const transfer=async()=>{
    setBusy(true);setError('');
    try {
      if(mode==='download'){
        if(!await client.downloadFile(pane,cwd,name)) return;
        toast('success','已下载 '+name);
      } else {
        for(const file of paths){
          setPaths(rest=>rest.filter(path=>path.id!==file.id));
          await client.uploadFile(pane,cwd,file.id);
        }
        toast('success','已上传到 '+host+' · '+cwd);
      }
      close();
    } catch(e){setError(String(e));} finally {setBusy(false);}
  };
  return <Dialog title="SSH 文件传输" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-ghost" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || (mode==='upload'?!paths.length:loading || !name)} onClick={transfer}>
      {busy?'传输中…':mode==='upload'?'上传':'下载到…'}</button>
  </>}>
    <div className="ssh-file-location"><Icon name="server"/><strong>{host}</strong><code>{cwd}</code></div>
    <div className="ssh-file-modes">{(['download','upload'] as const).map(m=><button key={m} ref={m===mode?selectedMode:undefined} disabled={busy} aria-pressed={mode===m}
      className={'btn btn-sm '+(mode===m?'btn-secondary':'btn-ghost')} onClick={()=>{setMode(m);setError('');}}>{m==='upload'?'上传到此处':'下载文件'}</button>)}</div>
    {mode==='download' ? loading ? <p>正在读取文件…</p> : files.length ? <select className="ssh-file-list" aria-label="远端文件" size={Math.min(7,Math.max(2,files.length))}
      disabled={busy} value={name} onChange={e=>setName(e.target.value)}>{files.map(f=><option key={f}>{f}</option>)}</select> : !error && <p>目录中没有普通文件</p>
      : <div className="ssh-upload-files">{paths.map(file=><div key={file.id} title={file.name}><Icon name="file"/>{file.name}</div>)}
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={choose}>选择本机文件…</button></div>}
    {error && <div role="alert" className="error">{error}</div>}
  </Dialog>;
}
