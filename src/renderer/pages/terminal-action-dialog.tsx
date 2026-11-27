import {useEffect,useRef,useState} from 'react';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {parameterOptions,prepareAction,validActionValue,validatePromptFields} from './terminal-action-command';
import {useLive} from '../lib/live';
import {listAllProjects} from '../lib/projects';
import {sshEndpoint,sshLabel,type SshHost} from '../../contracts/ssh';
import {actionHostKey,savedHosts} from './terminal-ssh-hosts';
import type {Pane} from './terminal-layout';
import type {SavedCommand} from './terminal-saved-commands';

export function TerminalActionDialog({entry,host,pane,remote,cwd,close,run,onBackground,ssh,sshPanes,connect,running,showConnection}:{
  running:boolean;showConnection:()=>void;ssh?:SshHost;sshPanes:Pane[];connect:(host:SshHost)=>string;
  onBackground:(id:string)=>void;entry:SavedCommand;host:string;pane:string;remote:boolean;cwd?:string;close:()=>void;run:(cwd:string,command:string,replies:[string,string][])=>void;
}) {
  const projects=useLive(listAllProjects,[listener=>api.projects.subscribe(listener)],[]);
  const classification=[entry.projectId && (projects.data?.find(p=>p.id===entry.projectId)?.name??'已关联项目'),entry.environment].filter(Boolean).join(' · ');
  const [starting,setStarting]=useState(false);
  const [enteredDirectory,setDirectory]=useState<string>();
  const directory=enteredDirectory ?? (remote?cwd:undefined);
  const knownDirectory=directory?.startsWith('/') && running;
  const [batch,setBatch]=useState(false);
  const [profiles]=useState(()=>{
    const unique=new Map<string,SshHost>();
    for(const profile of [ssh,...savedHosts(),...sshPanes.map(p=>p.ssh)]) {
      if(profile && !unique.has(actionHostKey(profile)))unique.set(actionHostKey(profile),profile);
    }
    return [...unique.values()];
  });
  const [targets,setTargets]=useState<Record<string,{pane:string;cwd?:string}>>(()=>ssh ? {[actionHostKey(ssh)]:{pane,cwd}} : {});
  function targetDirectory(target:{pane:string;cwd?:string}) {
    return target.cwd ?? sshPanes.find(p=>p.id===target.pane)?.remoteDirectory ?? '';
  }
  const selected=Object.values(targets).map(target=>({pane:target.pane,cwd:targetDirectory(target)}));
  const ready=selected.length>0 && selected.every(target=>target.cwd.startsWith('/') && sshPanes.some(p=>p.id===target.pane && p.state==='running' && p.remoteDirectory));
  function toggleTarget(profile:SshHost) {
    const key=actionHostKey(profile);
    if(targets[key]){setTargets(prev=>{const next={...prev};delete next[key];return next;});return;}
    const existing=sshPanes.find(p=>p.ssh && actionHostKey(p.ssh)===key && sshEndpoint(p.ssh)===sshEndpoint(profile) && p.state==='running' && p.remoteDirectory)
      ?? sshPanes.find(p=>p.ssh && actionHostKey(p.ssh)===key && sshEndpoint(p.ssh)===sshEndpoint(profile) && (p.state==='starting' || p.state==='running'));
    const id=existing?.id ?? connect(profile);
    setTargets(prev=>({...prev,[key]:{pane:id}}));
  }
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
  const canRunBackground=!!command && valid && !replies.length && (batch?ready:!!knownDirectory);
  async function background(){
    if(!canRunBackground || launched.current)return;
    launched.current=true;setStarting(true);setError('');
    try{
      const id=batch ? await api.terminal!.startBackgroundBatch(entry.name,selected,command) : await api.terminal!.startBackground(pane,directory!,command);
      onBackground(id);
    }
    catch(e){launched.current=false;setStarting(false);setError(String(e));}
  }
  return <Dialog wide={batch} title={entry.name} closeLabel="关闭" onClose={()=>{if(!starting)close();}} footer={<>
    <button className="btn btn-secondary" disabled={starting} onClick={close}>取消</button>
    {!replies.length&&<button className={batch?'btn btn-primary':'btn btn-secondary'} disabled={starting || !canRunBackground} onClick={()=>void background()}>{batch?'运行所选主机（'+selected.length+'）':'在后台运行'}</button>}
    {!batch && <button className="btn btn-primary" title={remote && !cwd?'等待集成 shell 报告工作目录':undefined} disabled={starting || (remote && !cwd) || !knownDirectory || !command || !valid} onClick={()=>{
      if(knownDirectory && directory && command && valid && !launched.current){launched.current=true;run(directory,command,replies);}
    }}><Icon name="play" size={14}/>在新窗格运行</button>}
  </>}>
    <div className="terminal-action-dialog">{classification && <small>按钮归属 · {classification}</small>}<div className="terminal-action-target">
        <Icon name="server" size={14}/>{batch ? <strong>多主机运行</strong> : <><strong>{host}</strong>{(!remote || cwd) ? <code>{directory || '正在读取目录…'}</code> :
            <label>工作目录<input className="input" placeholder="远端绝对路径" value={enteredDirectory ?? ''} onChange={e=>setDirectory(e.target.value)}/></label>}</>}
        {ssh && !cwd && <button className="btn btn-secondary btn-sm" onClick={showConnection}>查看 SSH 连接</button>}
        {ssh && entry.actionTarget==='current' && !replies.length && <button type="button" className="btn btn-secondary btn-sm" disabled={starting} onClick={()=>setBatch(!batch)}>{batch?'返回单机':'选择多台主机'}</button>}
      </div>
      {fields.map(({parameter},i)=><label className="mark-field" key={i}>{parameter.label}
        {parameter.type==='choice'?<select aria-label={parameter.label} className="input" value={values[i]} onChange={e=>change(i,e.target.value)}>
          {parameterOptions(parameter).map(v=><option key={v}>{v}</option>)}</select>:
          <input className="input" type={parameter.type==='number'?'number':'text'} step="any" value={values[i]} onChange={e=>change(i,e.target.value)}/>}
        {parameter.replyPrompt && <small>回答「{parameter.replyPrompt}」</small>}
      </label>)}
      {entry.prompts?.map(({prompt},i)=><label className="mark-field" key={prompt}>{prompt}
        <input className="input" value={promptValues[i]} onChange={e=>setPromptValues(promptValues.map((v,j)=>j===i?e.target.value:v))}/></label>)}
      {replyError && <p role="alert">{replyError}</p>}
      {batch && <div className="action-host-list" role="group" aria-label="执行目标">{profiles.map(profile=>{
        const key=actionHostKey(profile),endpoint=sshLabel(profile);
        const label=profile.name?profile.name+' · '+endpoint:endpoint;
        const target=targets[key],session=target && sshPanes.find(p=>p.id===target.pane);
        return <div key={key} className="action-host-row">
          <label><input type="checkbox" checked={!!target} aria-label={label} disabled={starting} onChange={()=>toggleTarget(profile)}/>
            <strong>{profile.name || endpoint}</strong>{profile.name && <code>{endpoint}</code>}</label>
          {target && <div className="action-host-preview">
            <label>目录<input className="input" aria-label={label+' 工作目录'} value={targetDirectory(target)} disabled={starting}
              onChange={e=>setTargets({...targets,[key]:{...target,cwd:e.target.value}})}/></label>
            <pre aria-label={label+' 实际命令'} className="terminal-action-preview">{command}</pre>
            {(!session || session.state!=='running' || !session.remoteDirectory) && <small>{session?.message || '等待 SSH 连接就绪…'}</small>}
          </div>}
        </div>;
      })}</div>}
      {!batch && command && <pre aria-label="最终命令" className="terminal-action-preview">{command}</pre>}
      {(error || typeof prepared==='string') && <p role="alert">{error || String(prepared)}</p>}
    </div>
  </Dialog>;
}
