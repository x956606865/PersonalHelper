import {useEffect,useMemo,useState} from 'react';
import {structuredPatch} from 'diff';
import {Dialog,useToast} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';

const editable=(text:string)=>text.replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
const diagnostic=(error:unknown)=>String(error instanceof Error?error.message:error).replace(/^Error invoking remote method .*?: Error: /,'');

function FileDiff({before,after}:{before:string;after:string}) {
  const patch=useMemo(()=>structuredPatch('','',before,after,undefined,undefined,{context:3,timeout:300}),[before,after]);
  if(!patch)return <div className="ssh-text-comparison"><label>远端原文<pre>{before}</pre></label><label>待保存草稿<pre>{after}</pre></label></div>;
  return <pre className="ssh-text-diff" aria-label="文件差异" tabIndex={0}>{patch.hunks.map(hunk=>{
    const groups:{kind:string;lines:string[]}[]=[];
    for(const line of hunk.lines){
      const kind=line[0] ?? ' ';
      if(groups.at(-1)?.kind!==kind)groups.push({kind,lines:[]});
      groups.at(-1)!.lines.push(line);
    }
    return <span key={hunk.oldStart+'-'+hunk.newStart}><span className="ssh-diff-range">{'@@ -'+hunk.oldStart+','+hunk.oldLines+' +'+hunk.newStart+','+hunk.newLines+' @@\n'}</span>
      {groups.map((g,i)=><span key={i} data-change={g.kind}>{g.lines.join('\n')+'\n'}</span>)}</span>;
  })}</pre>;
}

export function TerminalFileEditor({pane,host,cwd,name,back}:{pane:string;host:string;cwd:string;name:string;back:()=>void}) {
  const client=api.terminal!,toast=useToast();
  const [base,setBase]=useState<{text:string;revision:string}>();
  const [draft,setDraft]=useState(''),[review,setReview]=useState(false);
  const [busy,setBusy]=useState(false),[conflict,setConflict]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    client.readRemoteText(pane,cwd,name).then(snapshot=>{
      if(current){setBase(snapshot);setDraft(editable(snapshot.text));}
    },reason=>{if(current)setError(diagnostic(reason));});
    return ()=>{current=false;};
  },[client,pane,cwd,name]);
  const before=base?editable(base.text):'';
  async function compareLatest(){
    setBusy(true);setError('');
    try{
      const latest=await client.readRemoteText(pane,cwd,name);
      setBase(latest);setConflict(false);setReview(true);
      if(editable(latest.text)===draft)setError('远端内容与草稿一致。');
    }catch(reason){setError(diagnostic(reason));}
    finally{setBusy(false);}
  }
  async function save(){
    if(!base || conflict || busy || draft===before)return;
    setBusy(true);setError('');
    const text=(base.text.startsWith('\uFEFF')?'\uFEFF':'')+(base.text.includes('\r\n')?draft.replaceAll('\n','\r\n'):draft);
    try{
      const result=await client.saveRemoteText(pane,cwd,name,base.revision,text);
      if(result==='conflict'){setConflict(true);setReview(false);return;}
      toast('success','已保存 '+name);back();
    }catch(reason){setError(diagnostic(reason));}
    finally{setBusy(false);}
  }
  return <Dialog wide title={review?'确认文件更改':'编辑远端文件'} closeLabel="关闭" onClose={()=>{if(!busy){if(review)setReview(false);else back();}}} footer={<>
    <button className="btn btn-ghost ssh-browse-back" disabled={busy} onClick={back}>取消</button>
    {review && <button className="btn btn-secondary" disabled={busy} onClick={()=>setReview(false)}>继续编辑</button>}
    {conflict?<button className="btn btn-primary" disabled={busy} onClick={()=>void compareLatest()}>与远端重新比较</button>:
      <button className="btn btn-primary" disabled={!base || draft===before || busy} onClick={()=>{if(review)void save();else setReview(true);}}>
        {busy?'保存中…':review?'确认保存':'查看更改'}</button>}
  </>}>
    <div className="ssh-file-log ssh-text-editor">
      <header><Icon name="server" size={16}/><strong>{host}</strong></header>
      <code className="ssh-log-path">{cwd.endsWith('/')?cwd:cwd+'/'}{name}</code>
      {conflict && <p role="alert">远端文件已更改，草稿已保留。请与最新内容重新比较。</p>}
      {error && <p role="alert">{error}</p>}
      {base?(review?<FileDiff before={before} after={draft}/>:<textarea className="input" aria-label="文件内容" autoFocus spellCheck={false}
        value={draft} onChange={e=>{setDraft(e.target.value);setError('');}}/>):!error && <p role="status">正在读取…</p>}
    </div>
  </Dialog>;
}
