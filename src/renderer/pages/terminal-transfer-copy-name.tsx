import {useState} from 'react';
import {Dialog} from '../components/ui';
import {api} from '../lib/bridge';
import type {TransferScope,TransferSelection} from '../../contracts/terminal';

export function TransferCopyName({file,scope,destination,onSave,close}:{
  file:TransferSelection;scope:TransferScope;destination:string;onSave:(updated:TransferSelection)=>void;close:()=>void;
}){
  const basename=file.name.split('/').at(-1)!;
  const dot=basename.lastIndexOf('.');
  const suggested=dot>0?basename.slice(0,dot)+' (2)'+basename.slice(dot):basename+' (2)';
  const [leaf,setLeaf]=useState(file.targetName?.split('/').at(-1) ?? suggested);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const parent=file.name.slice(0,file.name.lastIndexOf('/')+1);
  async function apply(value:string|null){
    setBusy(true);setError('');
    try{onSave(await api.terminal!.setTransferCopyName(scope,file.id,value));}
    catch(reason){setError(String(reason).replace(/^(?:Error: )?Error invoking remote method .*?: Error: /,''));setBusy(false);}
  }
  return <Dialog title="保留两份" closeLabel="关闭" onClose={()=>{if(!busy)close();}}
    footer={<>{file.targetName && <button className="btn btn-ghost ssh-browse-back" disabled={busy} onClick={()=>void apply(null)}>恢复跳过</button>}
      <button className="btn btn-ghost" disabled={busy} onClick={close}>取消</button>
      <button className="btn btn-primary" form="ssh-copy-name-form" disabled={!leaf.trim()||busy}>使用此名称</button></>}>
    <form id="ssh-copy-name-form" className="ssh-copy-name" onSubmit={e=>{e.preventDefault();if(!busy)void apply(leaf);}}>
      <small>{destination}{parent && ' / '+parent.slice(0,-1)}</small>
      <div>原文件 <code>{basename}</code></div>
      <label>新文件名<input className="input" value={leaf} onChange={e=>{setLeaf(e.target.value);setError('');}} disabled={busy}/></label>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  </Dialog>;
}
