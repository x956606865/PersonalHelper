import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';
import {actionHostKey,findActionHost,savedHosts} from './terminal-ssh-hosts';
import {sshLabel,type SshHost} from '../../contracts/ssh';
import {api} from '../lib/bridge';
import {useLive} from '../lib/live';
import {listAllProjects} from '../lib/projects';

import {isActionPinned,setActionPin} from './terminal-tool-picker';
import {prepareAction,validActionValue,validatePromptFields} from './terminal-action-command';

export const savedCommandsChanged='terminal-saved-commands-changed';
export const savedCommandPrefix = 'reipanel.terminal.savedCommand.';
export interface CommandParameter { label: string; start: number; end: number; type?: "text"|"number"|"choice"; options?:string; replyPrompt?:string }
export interface PromptField {prompt:string; value:string}
export interface SavedCommand { actionTarget?:string; name: string; command: string; parameters: CommandParameter[]; prompts?: PromptField[]; projectId?:string; environment?:string }

// Older entries are literal shell text. A NUL tag distinguishes a parameter record
// even when a previously saved command itself looks like JSON.
const parameterTag = '\0parameter:';
function readEntry(name: string, value: string): SavedCommand {
  if (!value.startsWith(parameterTag)) return { name, command: value, parameters: [] };
  const { command, parameter, parameters, prompts, projectId, environment, actionTarget } = JSON.parse(value.slice(parameterTag.length));
  return { name, command, prompts, projectId, environment, actionTarget, parameters: parameters ?? (parameter ? [parameter] : []) };
}

function CommandPreview({ command, parameters }: Pick<SavedCommand, 'command' | 'parameters'>) {
  let end = 0;
  return <>{parameters.map((p, index) => {
    const literal = command.slice(end, p.start);
    end = p.end;
    return <Fragment key={index}>{literal}<mark className="saved-parameter" title={p.label}>{command.slice(p.start, p.end)}</mark></Fragment>;
  })}{command.slice(end)}</>;
}

// Positions are UTF-16 offsets, matching textarea.selectionStart/End.
export function resizeParameter(parameters: CommandParameter[], index: number, delta: number) {
  return parameters.map((p, i) => i < index ? p : {
    ...p, start: i === index ? p.start : p.start + delta, end: p.end + delta,
  });
}

export function readSavedCommands(): SavedCommand[] {
  const entries: SavedCommand[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(savedCommandPrefix)) continue;
    const command = localStorage.getItem(key);
    if (command !== null) entries.push(readEntry(key.slice(savedCommandPrefix.length), command));
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function parametersAfterEdit(previous: string, next: string, parameters: CommandParameter[], caret: number) {
  let start = 0, end = previous.length, nextEnd = next.length;
  while (start < caret && start < end && previous[start] === next[start]) start++;
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
  const delta = next.length - previous.length;
  return parameters.flatMap(p => {
    if (p.end < start || (p.end === start && (start !== end || /^\s/.test(next.slice(start, nextEnd))))) return [p];
    if (p.start >= end && !(p.start === start && p.end === start)) return [{ ...p, start: p.start + delta, end: p.end + delta }];
    if (start >= p.start && end <= p.end) return [{ ...p, end: p.end + delta }];
    // An edit crossing a mark boundary removes just the affected mark.
    return [];
  });
}

export function SaveCommandDialog({ source, close, createAction=false, currentSsh }: { currentSsh?:SshHost; createAction?:boolean; source: string | SavedCommand; close: () => void }) {
  const original = typeof source === 'string' ? undefined : source;
  const [pinned,setPinned]=useState(original ? isActionPinned(original.name) : createAction);
  const [hosts]=useState(savedHosts);
  const [target,setTarget]=useState(()=>{
    if(original){
      const host=original.actionTarget && findActionHost(original.actionTarget,hosts);
      return host ? actionHostKey(host) : original.actionTarget ?? '';
    }
    const current=currentSsh && findActionHost(actionHostKey(currentSsh),hosts);
    return current ? actionHostKey(current) : '';
  });
  const [deleting,setDeleting]=useState(false);
  const editingAction=createAction || pinned || !!original?.actionTarget;
  const projects=useLive(listAllProjects,[listener=>api.projects.subscribe(listener)],[]);
  const [projectId,setProjectId]=useState(original?.projectId??'');
  const [environment,setEnvironment]=useState(original?.environment??'');
  const [name, setName] = useState(original?.name ?? '');
  const [command, setCommand] = useState(typeof source === 'string' ? source : source.command);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<[number, number]>([0, 0]);
  const [parameters, setParameters] = useState<CommandParameter[]>(original?.parameters ?? []);
  const [prompts,setPrompts]=useState<PromptField[]>(original?.prompts ?? []);
  const names = useRef<(HTMLInputElement | null)[]>([]);
  const focusNew = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (focusNew.current !== undefined) names.current[focusNew.current]?.focus();
    focusNew.current = undefined;
  }, [parameters]);
  const canMark = selection[1] > selection[0] && selection[1] <= command.length &&
    parameters.every(p => selection[1] <= p.start || selection[0] >= p.end);
  const canSave = (!editingAction || target==='current' || hosts.some(h=>actionHostKey(h)===target)) && !!name.trim() && !!command.trim() && parameters.every(p=>p.label.trim() && p.end>p.start);
  const toast = useToast();
  const id = useId();
  if(deleting && original)return <Dialog title={'删除「'+original.name+'」？'} onClose={()=>setDeleting(false)} footer={<>
    <button className="btn btn-secondary" autoFocus onClick={()=>setDeleting(false)}>取消</button>
    <button className="btn btn-primary" onClick={()=>{
      localStorage.removeItem(savedCommandPrefix+original.name);
      setActionPin(original.name,false);
      window.dispatchEvent(new Event(savedCommandsChanged));close();
    }}>确认删除</button></>}>
    <p>将从终端工具栏和常用命令中移除。</p>
  </Dialog>;
  return <Dialog title={createAction ? (original?'编辑运维按钮':'新增运维按钮') : original ? '编辑常用命令' : '存为常用命令'} onClose={close} footer={<>
    {original && editingAction && <button className="btn btn-ghost danger-text saved-action-delete" onClick={()=>setDeleting(true)}>删除按钮</button>}
    <button type="button" className="btn btn-secondary" onClick={close}>取消</button>
    <button type="submit" form={id} className="btn btn-primary" disabled={!canSave}>保存</button>
  </>}>
    <form className="saved-command-form" id={id} onSubmit={e => {
      e.preventDefault();
      const label = name.trim();
      if (!canSave) return;
      const bindings=parameters.filter(p=>p.replyPrompt!==undefined).map(p=>p.replyPrompt!.trim()).concat(prompts.map(p=>p.prompt.trim()));
      const invalid=validatePromptFields(bindings,prompts.map(p=>p.value));
      if(invalid){setError(invalid);return;}
      if(editingAction || parameters.some(p=>p.replyPrompt!==undefined || (p.type && p.type!=='text'))){
        try {
          const {fields}=prepareAction({name:label,command,parameters});
          const invalidDefault=validatePromptFields([],fields.filter(f=>f.parameter.replyPrompt!==undefined).map(f=>f.value));
          if(invalidDefault){setError(invalidDefault);return;}
          for(const {parameter,value} of fields){
            if(validActionValue(parameter,value))continue;
            setError('请核对「'+parameter.label+'」的默认值和输入类型。');return;
          }
        } catch(reason){setError(String(reason).replace(/^Error: /,''));return;}
      }
      try {
        const key = savedCommandPrefix + label;
        const existing = localStorage.getItem(key);
        if (original && localStorage.getItem(savedCommandPrefix + original.name) === null) {
          setError('这条命令已被移走，请重新打开常用命令'); return;
        }
        if (existing !== null && (original ? label !== original.name : createAction || readEntry(label, existing).actionTarget || readEntry(label, existing).command !== command)) { setError('名称已被其他命令使用'); return; }
        localStorage.setItem(key, editingAction || parameters.length || prompts.length || projectId || environment.trim() ? parameterTag + JSON.stringify({
          command, actionTarget:editingAction?target:undefined, projectId:projectId || undefined, environment:environment.trim() || undefined, parameters: parameters.map(p => ({ ...p, label: p.label.trim(),replyPrompt:p.replyPrompt?.trim() })),
          prompts: prompts.map(p=>({...p,prompt:p.prompt.trim()})),
        }) : command);
        setActionPin(label,pinned,original?.name);
        if (original && original.name !== label) localStorage.removeItem(savedCommandPrefix + original.name);
      } catch { setError('无法保存到本机'); return; }
      window.dispatchEvent(new Event(savedCommandsChanged));
      toast('success', '已保存「' + label + '」');
      close();
    }}>
      <label className="mark-field">名称<input className="input" value={name} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      {editingAction && <label className="mark-field">执行目标<select className="input" value={target} onChange={e=>setTarget(e.target.value)}>
        <option value="" disabled>选择 SSH 主机或当前窗格</option>
        {target && target!=='current' && !hosts.some(h=>actionHostKey(h)===target) && <option value={target} disabled>原 SSH 主机已移除，请重新选择</option>}
        {hosts.map(h=><option key={actionHostKey(h)} value={actionHostKey(h)}>{h.name ? h.name+' · '+sshLabel(h) : sshLabel(h)}</option>)}
        <option value="current">跟随当前窗格（通用命令）</option>
      </select></label>}
      {(editingAction || original?.projectId || original?.environment) && <div className="action-classification">
        <label className="mark-field">项目（可选）<select className="input" value={projectId} onChange={e=>setProjectId(e.target.value)}>
          <option value="">不关联项目</option>
          {projectId && !projects.data?.some(project=>project.id===projectId) && <option value={projectId}>原关联项目</option>}
          {projects.data?.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>
        <label className="mark-field">环境（可选）<input className="input" maxLength={40} placeholder="例如 QA、生产" value={environment} onChange={e=>setEnvironment(e.target.value)}/></label>
      </div>}
      {error && <div role="alert">{error}</div>}
      <label className="mark-field">命令原文
        <textarea aria-readonly={!original && !createAction} className="saved-command-preview" value={command} rows={1}
          onBeforeInput={e => { if (!original && !createAction) e.preventDefault(); }}
          onChange={e => {
            if (!original && !createAction) return;
            const text = e.currentTarget.value;
            setParameters(parametersAfterEdit(command, text, parameters, e.currentTarget.selectionEnd));
            setCommand(text);
          }}
          onSelect={e => setSelection([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}/>
      </label>
      <button type="button" className="btn btn-secondary" disabled={!canMark} onClick={() => {
        const added = { start: selection[0], end: selection[1], label: '' };
        const sorted = [...parameters, added].sort((a, b) => a.start - b.start);
        focusNew.current = sorted.indexOf(added);
        setParameters(sorted);
      }}>将选中文字设为参数</button>
      {parameters.map((p, i) => <div key={i} className="saved-action-fields"><div className="saved-parameter-fields">
        <label className="mark-field">参数名称<input ref={el => { names.current[i] = el; }} className="input" value={p.label} placeholder="例如：端口"
          onChange={e => setParameters(parameters.map((item, j) => j === i ? { ...p, label: e.target.value } : item))}/></label>
        <label className="mark-field">默认值<textarea className="input saved-parameter-default" rows={1}
          value={command.slice(p.start, p.end)} onChange={e => {
            const value = e.target.value;
            setCommand(command.slice(0, p.start) + value + command.slice(p.end));
            setParameters(resizeParameter(parameters, i, value.length - (p.end - p.start)));
            setSelection([0, 0]);
          }}/></label>
        <button type="button" className="btn btn-secondary" onClick={() => {
          setParameters(parameters.filter((_, j) => j !== i));
          setSelection([0, 0]);
        }}>取消标记</button>
        </div>
        <label className="mark-field">输入类型<select className="input" aria-label="输入类型" value={p.type ?? 'text'}
          onChange={e=>setParameters(parameters.map((item,j)=>j===i?{...p,type:e.target.value as CommandParameter['type']}:item))}>
          <option value="text">文本</option><option value="number">数字</option><option value="choice">单选</option></select></label>
        {p.type==='choice' && <label className="mark-field">选项（每行一个，含默认值）<textarea className="input" value={p.options ?? ''} onChange={e=>setParameters(parameters.map((item,j)=>j===i?{...p,options:e.target.value}:item))}/></label>}
        {(pinned || p.replyPrompt!==undefined) && (p.replyPrompt===undefined ?
          <button type="button" className="btn btn-ghost bind-action-prompt" onClick={()=>setParameters(parameters.map((v,j)=>j===i?{...v,replyPrompt:''}:v))}>用于回答脚本提示</button> :
          <div className="action-prompt-binding"><label className="mark-field">脚本提示原文<input className="input" value={p.replyPrompt}
            onChange={e=>setParameters(parameters.map((v,j)=>j===i?{...v,replyPrompt:e.target.value}:v))}/></label>
            <button type="button" className="btn btn-secondary" onClick={()=>setParameters(parameters.map((v,j)=>j===i?{...v,replyPrompt:undefined}:v))}>解除绑定</button></div>)}
      </div>)}
      {(pinned || prompts.length>0) && <div className="action-prompt-fields">
        {prompts.map((field,i)=><div key={i} className="action-prompt-binding">
          <label className="mark-field">脚本提示原文<input className="input" placeholder="例如：服务名？" value={field.prompt}
            onChange={e=>setPrompts(prompts.map((v,j)=>j===i?{...v,prompt:e.target.value}:v))}/></label>
          <label className="mark-field">默认回答<input className="input" value={field.value}
            onChange={e=>setPrompts(prompts.map((v,j)=>j===i?{...v,value:e.target.value}:v))}/></label>
          <button type="button" className="btn btn-secondary" aria-label={'移除交互输入 '+(i+1)} onClick={()=>setPrompts(prompts.filter((_,j)=>j!==i))}>移除</button></div>)}
        <button type="button" className="btn btn-secondary" onClick={()=>setPrompts([...prompts,{prompt:'',value:''}])}>添加交互输入</button>
      </div>}
      <label><input type="checkbox" checked={pinned} onChange={e=>setPinned(e.target.checked)}/> 固定到终端工具栏</label>
    </form>
  </Dialog>;
}

export function SavedCommandPicker({ disabled, fill, edit, focusEditor, onOpen }: {
  edit: (entry: SavedCommand) => void;
  disabled: boolean; fill: (command: string, parameters: CommandParameter[]) => void; focusEditor: () => void; onOpen: () => void;
}) {
  const [items, setItems] = useState<SavedCommand[]>();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const row = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const needle = query.trim().toLowerCase();
  const matches = items?.filter(({ name, command }) => name.toLowerCase().includes(needle) || command.toLowerCase().includes(needle)) ?? [];
  useLayoutEffect(() => { row.current?.scrollIntoView({ block:'nearest' }); }, [index, query]);
  const close = () => { setItems(undefined); focusEditor(); };
  const choose = (entry: SavedCommand) => { setItems(undefined); fill(entry.command, entry.parameters); };
  const editEntry = (entry: SavedCommand) => { close(); edit(entry); };
  return <div className="saved-command-picker" onClick={e => e.stopPropagation()} onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setItems(undefined);
  }}>
    <button type="button" title="常用命令" aria-label="常用命令" aria-expanded={!!items} disabled={disabled} onClick={() => {
      if (items) { close(); return; }
      onOpen(); setQuery(''); setIndex(0); setItems(readSavedCommands());
    }}><Icon name="book" size={14}/>常用命令</button>
    {items && <div className="entry-history" role="search" aria-label="常用命令">
      <div className="entry-history-query"><Icon name="search" size={14}/>
        <input autoFocus role="combobox" aria-label="搜索常用命令" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={matches[index] ? listId + '-' + index : undefined}
          value={query} placeholder="搜索名称或命令" onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') { e.preventDefault(); close(); }
            else if (e.key === 'F2' && matches[index]) { e.preventDefault(); editEntry(matches[index]); }
            else if (e.key === 'Enter') e.preventDefault();
            else if (e.key === 'ArrowRight' && matches[index]) { e.preventDefault(); choose(matches[index]); }
            else if (['ArrowUp', 'ArrowDown', 'Tab'].includes(e.key)) {
              e.preventDefault();
              const step = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
              if (matches.length) setIndex((index + step + matches.length) % matches.length);
            }
          }}/>
        <span>↑↓ 选择 · → 填入</span>
      </div>
      <div className="entry-history-list" role="listbox" id={listId} aria-label="常用命令结果">
        {matches.map((entry, i) => <div key={entry.name} className="saved-command-row" role="presentation">
          <button type="button" role="option" tabIndex={-1}
          id={listId + '-' + i} aria-selected={index === i} ref={index === i ? row : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(entry)}>
          <strong>{entry.name}</strong><code><CommandPreview {...entry}/></code>
          </button>
          <button type="button" className="saved-command-edit" aria-label={'编辑「' + entry.name + '」'} title="编辑（F2）"
            onMouseDown={e => e.preventDefault()} onClick={() => editEntry(entry)}><Icon name="pencil" size={14}/></button>
        </div>)}
        {!matches.length && <span>{items.length ? '无匹配命令' : '还没有保存的命令'}</span>}
      </div>
    </div>}
  </div>;
}
