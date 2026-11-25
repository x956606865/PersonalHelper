import {useEffect,useRef,useState} from 'react';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {parameterOptions,prepareAction,validActionValue,validatePromptFields} from './terminal-action-command';
import type {SavedCommand} from './terminal-saved-commands';

export function TerminalActionDialog({entry,host,pane,remote,cwd,close,run}:{
  entry:SavedCommand;host:string;pane:string;remote:boolean;cwd?:string;close:()=>void;run:(cwd:string,command:string,replies:[string,string][])=>void;
}) {
  const [directory,setDirectory]=useState(remote?cwd:undefined);
  const [error,setError]=useState('');
  const [prepared]=useState(()=>{try{return prepareAction(entry);}catch(e){return String(e).replace(/^Error: /,'');}});
  const fields=typeof prepared==='string'?[]:prepared.fields;
  const [values,setValues]=useState(()=>fields.map(field=>field.value));
  const [promptValues,setPromptValues]=useState(()=>entry.prompts?.map(p=>p.value) ?? []);
  const launched=useRef(false);
  useEffect(()=>{
    if(remote)return;
    let active=true;
    api.terminal!.workingDirectory(pane).then(dir=>{
      if(active && dir)setDirectory(dir);
      else if(active)setError('无法读取当前工作目录。');
    }).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[pane,remote]);
  const command=typeof prepared==='string'?'':prepared.render(values);
  const replies:[string,string][]=[];
  fields.forEach(({parameter},i)=>{if(parameter.replyPrompt!==undefined)replies.push([parameter.replyPrompt,values[i]!]);});
  entry.prompts?.forEach(({prompt},i)=>replies.push([prompt,promptValues[i]!]));
  const replyError=validatePromptFields(replies.map(r=>r[0]),replies.map(r=>r[1]));
  const valid=!replyError && fields.every(({parameter},i)=>validActionValue(parameter,values[i] ?? ''));
  const change=(i:number,value:string)=>setValues(previous=>previous.map((v,j)=>i===j?value:v));
  return <Dialog title={entry.name} closeLabel="关闭" onClose={close} footer={<>
    <button className="btn btn-secondary" onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={!directory || !command || !valid} onClick={()=>{
      if(directory && command && valid && !launched.current){launched.current=true;run(directory,command,replies);}
    }}><Icon name="play" size={14}/>在新窗格运行</button>
  </>}>
    <div className="terminal-action-dialog"><div className="terminal-action-target"><Icon name="server" size={14}/><strong>{host}</strong><code>{directory || '正在读取目录…'}</code></div>
      {fields.map(({parameter},i)=><label className="mark-field" key={i}>{parameter.label}
        {parameter.type==='choice'?<select aria-label={parameter.label} className="input" value={values[i]} onChange={e=>change(i,e.target.value)}>
          {parameterOptions(parameter).map(v=><option key={v}>{v}</option>)}</select>:
          <input className="input" type={parameter.type==='number'?'number':'text'} step="any" value={values[i]} onChange={e=>change(i,e.target.value)}/>}
        {parameter.replyPrompt && <small>回答「{parameter.replyPrompt}」</small>}
      </label>)}
      {entry.prompts?.map(({prompt},i)=><label className="mark-field" key={prompt}>{prompt}
        <input className="input" value={promptValues[i]} onChange={e=>setPromptValues(promptValues.map((v,j)=>j===i?e.target.value:v))}/></label>)}
      {replyError && <p role="alert">{replyError}</p>}
      {command && <pre aria-label="最终命令" className="terminal-action-preview">{command}</pre>}
      {(error || typeof prepared==='string') && <p role="alert">{error || String(prepared)}</p>}
    </div>
  </Dialog>;
}
