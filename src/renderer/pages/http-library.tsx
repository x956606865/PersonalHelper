import {z} from 'zod';
import {PolicyFields,policyDraft,filledRows,policyPatch,validPolicy,policyNames,type PolicyDraft,type PolicyKind} from './http-policy-fields';
import type {ExampleAction} from './http-examples';
import {inheritedBaseUrl} from '../../contracts/http-environment';
import {useLibraryDrag} from './http-library-drag';
import {inheritedQuery,type QueryDefault} from '../../contracts/http-query-defaults';
import {useLayoutEffect,useMemo,useRef,useState,type MouseEvent,type ReactNode} from 'react';
import {insideFolder,type ProjectPolicy,type HttpFolder,type SavedRequest,type RequestExample} from '../../contracts/http-client';
import {folderAuthChain,type HttpAuth} from '../../contracts/http-auth';
import {folderHeaders} from '../../contracts/http-folder-headers';
import {Icon} from '../components/icon';
import {Dialog,Notice,useToast} from '../components/ui';
import {useHttpProject} from './http-project-context';

export function libraryCopyName(original:string,siblings:{name:string}[]){
  const names=new Set(siblings.map(item=>item.name));
  for(let i=1;;i++){
    const suffix=i===1?' 副本':' 副本 '+i;
    const name=original.slice(0,120-suffix.length)+suffix;
    if(!names.has(name))return name;
  }
}

export function indexFolders(folders:HttpFolder[]){
  const children=new Map<string|null,HttpFolder[]>();
  for(const folder of [...folders].sort((a,b)=>a.name.localeCompare(b.name))){
    const siblings=children.get(folder.parentId)??[];
    siblings.push(folder);children.set(folder.parentId,siblings);
  }
  const paths=new Map<string,string>();
  function visit(parent:string|null,prefix:string){
    for(const folder of children.get(parent)??[]){
      const path=prefix?prefix+' / '+folder.name:folder.name;
      paths.set(folder.id,path);visit(folder.id,path);
    }
  }
  visit(null,'');
  return {children,paths,byId:new Map(folders.map(f=>[f.id,f])),parents:new Map(folders.map(folder=>[folder.id,folder.parentId]))};
}

export function folderAuthSource(folder:HttpFolder|undefined,paths:Map<string,string>,projectAuth?:HttpAuth){
  const auth=folder?.auth??projectAuth;
  const source=folder?(paths.get(folder.id)??folder.name):'项目';
  if(!auth)return '上级未设置鉴权';
  if(auth.kind==='pkce')return source+' · OAuth 2.0 浏览器登录';
  if(auth.kind==='oauth2')return source+' · OAuth 2.0 客户端凭据';
  if(auth.kind==='basic')return source+' · Basic Auth';
  if(auth.kind==='queryApiKey')return source+' · 查询参数 '+auth.param+'={{'+auth.variable+'}}';
  const kind=auth.kind==='none'?'无需鉴权':auth.kind==='bearer'?'Bearer Token':'API Key';
  return source+' · '+kind+(auth.kind==='none'?'':' · {{'+auth.variable+'}}');
}

export function FolderSelect({paths,value,onChange,label}:{paths:Map<string,string>;value:string;onChange:(id:string)=>void;label:string}){
  return <label className="http-label">{label}<select className="input" value={value} onChange={e=>onChange(e.target.value)}>
    {value==='choose-folder' && <option value="choose-folder" disabled>请选择文件夹</option>}
    <option value="">根目录</option>{[...paths].map(([id,path])=><option key={id} value={id}>{path}</option>)}
  </select></label>;
}

const treePreference=z.object({collapsed:z.array(z.string()),examples:z.record(z.string(),z.boolean())});
function readTreePreference(key:string):z.infer<typeof treePreference>{
  try{
    const stored=localStorage.getItem(key);
    if(stored)return treePreference.parse(JSON.parse(stored));
  }catch{/* Use the initial tree layout if the preference is unavailable. */}
  return {collapsed:[],examples:{}};
}

type Operation={kind:'policy';draft:PolicyDraft;folder:HttpFolder}|{kind:'create'}|{kind:'renameRequest';entry:SavedRequest}|{kind:'move';entries:SavedRequest[]}|{kind:'rename'|'moveFolder'|'copyFolder';folder:HttpFolder};

interface Deletion {entries:SavedRequest[];folder?:HttpFolder;folderIds:string[];single?:boolean}

function openRowContextMenu(event:MouseEvent<HTMLDivElement>){
  const target=event.target;
  if(!(target instanceof Element) || target.closest('[role="menu"]'))return;
  const row=target.closest('.http-library-row');
  const trigger=row?.querySelector<HTMLButtonElement>(':scope > button[popovertarget]');
  const menu=trigger?.popoverTargetElement;
  if(!trigger || !(menu instanceof HTMLElement))return;
  event.preventDefault();
  const {clientX,clientY}=event;
  const show=()=>{
    if(!trigger.isConnected || !trigger.checkVisibility())return;
    menu.dataset.atPointer='';
    menu.showPopover({source:trigger});
    const x=Math.min(clientX,window.innerWidth-menu.offsetWidth-4);
    const y=Math.min(clientY,window.innerHeight-menu.offsetHeight-4);
    menu.style.left=Math.max(4,x)+'px';
    menu.style.top=Math.max(4,y)+'px';
  };
  // On macOS contextmenu precedes mouseup, which would light-dismiss an open auto popover.
  if(!event.buttons){show();return;}
  const pending=new AbortController(),options={signal:pending.signal,capture:true};
  const cancel=()=>pending.abort();
  const button=event.button;
  window.addEventListener('pointerdown',cancel,options);
  window.addEventListener('blur',cancel,options);
  window.addEventListener('keydown',cancel,options);
  window.addEventListener('mouseup',up=>{
    cancel();
    if(up.button===button && up.target instanceof Element && row?.contains(up.target))show();
  },options);
}

function LibraryMenu({id,label,title,children}:{id:string;label:string;title:string;children:ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  return <>
    <button className="btn btn-ghost btn-icon btn-sm http-row-action" aria-haspopup="menu" popoverTarget={id}
      aria-label={label} title={title}><Icon name="more" size={14}/></button>
    <div id={id} ref={ref} popover="auto" role="menu" className="http-folder-menu" aria-label={title} onClick={()=>ref.current?.hidePopover()}
      onBeforeToggle={e=>{
        if(e.newState==='closed'){
          const menu=e.currentTarget;
          delete menu.dataset.atPointer;
          menu.style.removeProperty('left');menu.style.removeProperty('top');
        }
      }}
      onToggle={e=>{if(e.newState==='open')ref.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true});}}
      onKeyDown={e=>{
        const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const idx=buttons.indexOf(document.activeElement as HTMLButtonElement);
        if(e.key==='ArrowDown' || e.key==='ArrowUp'){
          e.preventDefault();buttons[(idx+buttons.length+(e.key==='ArrowDown'?1:-1))%buttons.length]?.focus();
        }
      }}>
      {children}
    </div>
  </>;
}
function methodLabel(entry:SavedRequest){return entry.kind==='websocket'?'WS':entry.request.method;}

export function HttpLibrary({hidden,libraryId,entries,index,activeId,exampleId,open,exampleAction,libraryReady,projectPolicy,projectQuery,foldersChanged,entriesChanged,variables,baseVariables,copy,deleted,running}:{
  libraryReady:boolean;projectPolicy:ProjectPolicy;projectQuery:QueryDefault[];
  libraryId:string;hidden:boolean;entries:SavedRequest[];index:ReturnType<typeof indexFolders>;activeId:string;exampleId?:string;open:(entry:SavedRequest,example?:RequestExample)=>void;
  exampleAction:(entry:SavedRequest,action:ExampleAction,example?:RequestExample)=>void;
  copy:(entry:SavedRequest)=>void;deleted:(requestIds:string[],folderIds:string[])=>void;running:(id:string)=>boolean;
  variables:string[];baseVariables:string[];foldersChanged:(folders:HttpFolder[])=>void;entriesChanged:(entries:SavedRequest[],restorePositions?:string[])=>void;
}){
  const {client,id:projectId,picker}=useHttpProject();
  const toast=useToast();
  async function exportFolder(folder:HttpFolder){
    try{
      const result=await client.exportFolder(folder.id);
      if(result)toast('success','已导出 '+result.count+' 条 HTTP 请求'+(result.skipped?'，跳过 '+result.skipped+' 条 WebSocket 请求':''));
    }catch(e){toast('error',String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
  }
  const [query,setQuery]=useState('');
  const treeKey='http-library-tree:'+projectId;
  const [treeState,setTreeState]=useState(()=>readTreePreference(treeKey));
  const collapsed=useMemo(()=>new Set(treeState.collapsed),[treeState.collapsed]);
  const lastTree=useRef(treeState);
  useLayoutEffect(()=>{
    if(lastTree.current===treeState)return;
    lastTree.current=treeState;
    try{localStorage.setItem(treeKey,JSON.stringify(treeState));}
    catch{/* Keep the tree usable when local storage is unavailable. */}
  },[treeKey,treeState]);
  const [selection,setSelection]=useState<Set<string>>();
  const selected=selection?entries.filter(entry=>selection.has(entry.id)):[];
  function toggle(id:string){
    setSelection(previous=>{
      const next=new Set(previous);
      if(!next.delete(id))next.add(id);
      return next;
    });
  }
  const [deletion,setDeletion]=useState<Deletion>();
  const [operation,setOperation]=useState<Operation>(),[destination,setDestination]=useState(''),[name,setName]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const {children,paths}=index;
  const byFolder=useMemo(()=>{
    const result=new Map<string,SavedRequest[]>();
    for(const entry of entries){
      const key=entry.folderId??'';
      const siblings=result.get(key)??[];siblings.push(entry);result.set(key,siblings);
    }
    return result;
  },[entries]);
  const needle=query.trim().toLocaleLowerCase();
  const searching=!!needle;
  const listRef=useRef<HTMLDivElement>(null);
  const beforeSearch=useRef({scrollTop:0,activeId});
  const [beforeSearchExpansion,setBeforeSearchExpansion]=useState<Record<string,boolean>>({});
  const requestMatches=useMemo(()=>needle?entries.filter(entry=>entry.name.toLocaleLowerCase().includes(needle) || entry.request.url.toLocaleLowerCase().includes(needle)):[],[entries,needle]);
  const [searchExpansion,setSearchExpansion]=useState<Record<string,boolean>>({});
  const exampleMatches=useMemo(()=>needle && !selection?entries.flatMap(entry=>entry.kind==='websocket'?[]:
    (entry.examples??[]).filter(example=>example.name.toLocaleLowerCase().includes(needle)).map(example=>({entry,example}))):[],[entries,needle,selection]);
  function changeSearch(value:string){
    if(!searching && value.trim())beforeSearch.current={scrollTop:listRef.current?.scrollTop??0,activeId};
    if(searching && !value.trim() && activeId!==beforeSearch.current.activeId){
      // Preserve the tree's implicit expansion of the previously active request.
      const previousId=beforeSearch.current.activeId;
      setBeforeSearchExpansion(old=>({[previousId]:true,[activeId]:false,...old}));
    }
    setSearchExpansion({});setQuery(value);
  }
  useLayoutEffect(()=>{
    if(listRef.current)listRef.current.scrollTop=searching?0:beforeSearch.current.scrollTop;
  },[searching]);
  function reveal(parent:string|null){
    if(!parent)return;
    setTreeState(current=>{
      const next=new Set(current.collapsed);
      for(let id:string|null=parent;id;id=index.parents.get(id)??null)next.delete(id);
      return next.size===current.collapsed.length?current:{...current,collapsed:[...next]};
    });
  }
  const drag=useLibraryDrag(projectId,libraryReady && !selection && !needle,index.parents,
    parent=>[...(children.get(parent)??[]),...(byFolder.get(parent??'')??[])],
    async(item,parent)=>{
      if('parentId' in item)foldersChanged([await client.updateFolder(item.id,{parentId:parent})]);
      else entriesChanged([await client.moveRequest(item.id,parent)]);
    },reveal,message=>toast('error',message));
  function begin(action:Operation,folderId=''){
    let initialName=action.kind==='renameRequest'?action.entry.name:action.kind==='rename'?action.folder.name:'';
    if(action.kind==='copyFolder'){
      initialName=libraryCopyName(action.folder.name,children.get(action.folder.parentId)??[]);
    }
    setOperation(action);setName(initialName);setDestination(folderId);setError('');
  }
  function configure(kind:PolicyKind,folder:HttpFolder){
    const inheritedHeaders=kind==='headers' && folderHeaders(folder.parentId,index.byId,projectPolicy).length>0;
    begin({kind:'policy',folder,draft:policyDraft(kind,folder,folder.query??[],inheritedHeaders)});
  }
  async function submit(){
    if(!operation || busy)return;
    setBusy(true);setError('');
    try{
      switch(operation.kind){
        case 'create':foldersChanged([await client.createFolder(destination||null,name)]);break;
        case 'policy':{
          const draft=operation.draft;
          const patch=draft.kind==='query'?{query:filledRows(draft.rows)}:policyPatch(draft);
          foldersChanged([await client.updateFolder(operation.folder.id,patch)]);
          break;
        }
        case 'renameRequest':entriesChanged([await client.renameRequest(operation.entry.id,name)]);break;
        case 'rename':foldersChanged([await client.updateFolder(operation.folder.id,{name})]);break;
        case 'copyFolder':{
          const result=await client.copyFolder(operation.folder.id,name.trim());
          foldersChanged(result.folders);
          entriesChanged(result.entries);drag.copyOrder(operation.folder,result.ids);
          break;
        }
        case 'moveFolder':foldersChanged([await client.updateFolder(operation.folder.id,{parentId:destination||null})]);break;
        case 'move':{
          const pending=operation.entries.filter(entry=>(entry.folderId??'')!==destination);
          const completed:SavedRequest[]=[];
          try{
            for(const entry of pending)completed.push(await client.moveRequest(entry.id,destination||null));
          }catch(e){
            const remaining=pending.slice(completed.length);
            setOperation({kind:'move',entries:remaining});
            if(selection)setSelection(new Set(remaining.map(entry=>entry.id)));
            throw new Error('「'+remaining[0]!.name+'」移动失败。'+(completed.length?'已移动 '+completed.length+' 项。':'')+'请重试。',{cause:e});
          }finally{if(completed.length)entriesChanged(completed);}
          setSelection(undefined);
          break;
        }
      }
      reveal(destination||null);
      setOperation(undefined);
    }catch(e){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  function beginDelete(target:Deletion){setError('');setDeletion(target);}
  function deleteFolder(folder:HttpFolder){
    const folderIds=[...paths.keys()].filter(id=>insideFolder(id,folder.id,index.parents));
    const dirs=new Set(folderIds);
    beginDelete({folder,folderIds,entries:entries.filter(e=>e.folderId && dirs.has(e.folderId))});
  }
  const deleteGroups=useMemo(()=>{
    const groups=new Map<string,SavedRequest[]>();
    for(const id of deletion?.folderIds??[])groups.set(id,[]);
    for(const entry of deletion?.entries??[]){
      const id=entry.folderId??'',group=groups.get(id);
      if(group)group.push(entry);
      else groups.set(id,[entry]);
    }
    return groups;
  },[deletion]);
  const runningTarget=deletion?.entries.find(entry=>running(entry.id));
  async function confirmDelete(){
    if(!deletion || busy || runningTarget)return;
    setBusy(true);setError('');
    try{
      const positions=entries.map(entry=>entry.id);
      const restoreOrder=drag.rememberPositions([...deletion.entries,...deletion.folderIds.map(id=>index.byId.get(id)!)]);
      const result=await client.deleteLibraryItems({requestIds:deletion.entries.map(r=>r.id),
        tree:deletion.folder?{root:deletion.folder.id,folderIds:deletion.folderIds}:undefined});
      if(result.removed.length || !result.error)deleted(result.removed,result.error?[]:deletion.folderIds);
      if(result.undoId){
        const undoId=result.undoId;
        const target=deletion.folder && !result.error?'文件夹「'+deletion.folder.name+'」':
          result.removed.length===1?'请求「'+deletion.entries.find(entry=>entry.id===result.removed[0])!.name+'」':result.removed.length+' 个请求';
        async function undo(){
          try{
            const restored=await client.undoLibraryDeletion(undoId);
            foldersChanged(restored.folders);entriesChanged(restored.entries,positions);
            try{restoreOrder(new Set([...restored.folders,...restored.entries].map(item=>item.id)));}
            catch{toast('error','内容已恢复，请求库排序未能保存。');}
          }catch(e){toast('error',String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''),{label:'重试撤销',run:undo,durationMs:8000});}
        }
        toast('success','已删除'+target,{label:'撤销',run:undo,durationMs:8000});
      }
      if(result.error){
        const done=new Set(result.removed),remaining=deletion.entries.filter(r=>!done.has(r.id));
        setDeletion({...deletion,entries:remaining});setError(result.error);
        if(selection)setSelection(new Set(remaining.map(e=>e.id)));
        return;
      }
      setDeletion(undefined);setSelection(undefined);
    }catch(e){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  const parentsWithExampleHits=new Set(exampleMatches.map(hit=>hit.entry.id));
  function requestRow(entry:SavedRequest){
    const examples=entry.kind==='websocket'?undefined:entry.examples;
    const showChildren=!!examples?.length && !(searching && parentsWithExampleHits.has(entry.id));
    const expanded=(searching?searchExpansion[entry.id]:treeState.examples[entry.id]??beforeSearchExpansion[entry.id])??(activeId===entry.id);
    function toggleExpansion(){
      if(searching)setSearchExpansion(old=>({...old,[entry.id]:!expanded}));
      else setTreeState(old=>({...old,examples:{...old.examples,[entry.id]:!expanded}}));
    }
    const selectedParent=activeId===entry.id && !exampleId;
    const path=paths.get(entry.folderId??'')??'根目录';
    const content=<><span className="http-method" data-method={methodLabel(entry)}>{methodLabel(entry)}</span>
      <span className="http-library-title">{entry.name}{needle && <small>{path}</small>}</span></>;
    if(selection)return <li key={entry.id} className="http-library-row" data-selected={selection.has(entry.id)}>
      <label className="http-item" title={entry.name}><input type="checkbox" aria-label={'选择 '+entry.name+'（'+path+'）'}
        checked={selection.has(entry.id)} onChange={()=>toggle(entry.id)}/>{content}</label>
    </li>;
    const row=<>
      {showChildren?<button type="button" className="http-example-toggle" aria-label={(expanded?'收起':'展开')+'示例 · '+entry.name}
        aria-expanded={expanded} onClick={toggleExpansion}><Icon name={expanded?'chevronDown':'chevronRight'} size={12}/></button>
        :<span aria-hidden="true" className="http-example-spacer" onClick={()=>open(entry)}/>}
      <button className="http-item" {...drag.draggable(entry)} aria-pressed={selectedParent} title={entry.name} onClick={()=>open(entry)}>
        {content}{!!examples?.length && <small aria-hidden="true" className="http-example-count">({examples.length})</small>}</button>
      <LibraryMenu id={projectId+'-request-'+entry.id} label={'管理请求 '+entry.name+'（'+path+'）'} title="请求操作">
        {entry.kind!=='websocket' && <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'create')}><Icon name="book" size={14}/>保存为新示例</button>}
        {!!examples?.length && <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'manage')}><Icon name="listChecks" size={14}/>管理示例</button>}
        <button role="menuitem" onClick={()=>begin({kind:'renameRequest',entry})}><Icon name="pencil" size={14}/>重命名</button>
        <button role="menuitem" onClick={()=>copy(entry)}><Icon name="copy" size={14}/>复制</button>
        <button role="menuitem" onClick={()=>begin({kind:'move',entries:[entry]},entry.folderId)}><Icon name="folderInput" size={14}/>移动到…</button>
        <button role="menuitem" disabled={running(entry.id)} title={running(entry.id)?(entry.kind==='websocket'?'请先断开连接':'请先取消正在发送的请求'):undefined}
          onClick={()=>beginDelete({entries:[entry],folderIds:[],single:true})}><Icon name="trash" size={14}/>删除</button>
      </LibraryMenu></>;
    const rowProps={'data-current-request':activeId===entry.id || undefined,className:'http-library-row',...drag.dropTarget(entry),'data-selected':selectedParent};
    if(!showChildren)return <li key={entry.id} {...rowProps}>{row}</li>;
    return <li key={entry.id}><div {...rowProps}>{row}</div>
      {expanded && <ul className="http-library-list http-example-list" aria-label={entry.name+'的示例'}>
        {examples.map(example=><li key={example.id} className="http-library-row" data-selected={activeId===entry.id && exampleId===example.id}>
          <button className="http-item" title={example.name} aria-pressed={activeId===entry.id && exampleId===example.id}
            disabled={running(entry.id)} onClick={()=>open(entry,example)}><Icon name="book" size={14}/><span className="http-library-title">{example.name}</span></button>
          {exampleMenu(entry,example)}
        </li>)}
      </ul>}
    </li>;
  }
  function exampleMenu(entry:SavedRequest,example:RequestExample){
    return <LibraryMenu id={projectId+'-example-'+entry.id+'-'+example.id} label={'示例操作 '+example.name} title="示例操作">
      {example.response && <button role="menuitem" onClick={()=>exampleAction(entry,'response',example)}>查看示例响应</button>}
      <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'rename',example)}>重命名示例</button>
      <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'delete',example)}>删除示例</button>
    </LibraryMenu>;
  }
  function exampleResult(entry:SavedRequest,example:RequestExample){
    const path=(paths.get(entry.folderId??'')??'根目录')+' / '+entry.name;
    const selected=activeId===entry.id && exampleId===example.id;
    return <li key={entry.id+'/'+example.id} className="http-library-row" data-selected={selected}>
      <button className="http-item http-example-hit" aria-pressed={selected} title={path+' / '+example.name}
        disabled={running(entry.id)} onClick={()=>open(entry,example)}><Icon name="book" size={14}/>
        <span className="http-library-title">{example.name}<small>{path}</small></span></button>
      {exampleMenu(entry,example)}
    </li>;
  }
  function tree(parent:string|null):ReactNode{
    return <ul className="http-library-list">
      {drag.ordered(parent).map(folder=>{
        if(!('parentId' in folder))return requestRow(folder);
        const expanded=!collapsed.has(folder.id);
        return <li key={folder.id}><div className="http-library-row" {...drag.dropTarget(folder)}>
          <button className="http-folder-toggle" {...drag.draggable(folder)} aria-expanded={expanded} onClick={()=>setTreeState(old=>({
            ...old,collapsed:expanded?[...old.collapsed,folder.id]:old.collapsed.filter(id=>id!==folder.id)
          }))}><Icon name={expanded?'chevronDown':'chevronRight'} size={12}/><Icon name="folder" size={16}/><span>{folder.name}</span></button>
          <LibraryMenu id={projectId+'-folder-'+folder.id} label={'管理文件夹 '+paths.get(folder.id)} title="文件夹操作">
            <button role="menuitem" onClick={()=>begin({kind:'create'},folder.id)}><Icon name="plus" size={14}/>新建子文件夹</button>
            <button role="menuitem" onClick={()=>configure('baseUrl',folder)}><Icon name="link" size={14}/>服务基址</button>
            <button role="menuitem" onClick={()=>configure('auth',folder)}><Icon name="key" size={14}/>设置鉴权</button>
            <button role="menuitem" onClick={()=>configure('query',folder)}><Icon name="listChecks" size={14}/>公共查询参数</button>
            <button role="menuitem" onClick={()=>configure('headers',folder)}><Icon name="listChecks" size={14}/>公共请求头</button>
            <button role="menuitem" onClick={()=>begin({kind:'rename',folder},folder.parentId??'')}><Icon name="pencil" size={14}/>重命名</button>
            <button role="menuitem" onClick={()=>begin({kind:'copyFolder',folder},folder.parentId??'')}><Icon name="copy" size={14}/>复制文件夹…</button>
            <button role="menuitem" onClick={()=>begin({kind:'moveFolder',folder},folder.parentId??'')}><Icon name="folderInput" size={14}/>移动到…</button>
            <button role="menuitem" onClick={()=>void exportFolder(folder)}><Icon name="download" size={14}/>导出 Postman Collection v2.1…</button>
            <button role="menuitem" onClick={()=>deleteFolder(folder)}><Icon name="trash" size={14}/>删除文件夹…</button>
          </LibraryMenu>
        </div>{expanded && tree(folder.id)}</li>;
      })}
    </ul>;
  }
  const originalName=operation?.kind==='renameRequest'?operation.entry.name:operation?.kind==='rename'?operation.folder.name:undefined;
  const editingName=operation?.kind==='create' || operation?.kind==='copyFolder' || originalName!==undefined;
  const actionLabel=operation?.kind==='copyFolder'?'复制':operation?.kind==='create'?'创建':editingName || operation?.kind==='policy'?'保存':'移动';
  const title=operation?.kind==='copyFolder'?'复制「'+operation.folder.name+'」':operation?.kind==='policy'?(operation.draft.kind==='auth'?'文件夹鉴权':policyNames[operation.draft.kind])+' · '+paths.get(operation.folder.id):operation?.kind==='create'?'新建文件夹':operation?.kind==='renameRequest'?'重命名请求':operation?.kind==='rename'?'重命名文件夹':
    operation?.kind==='move'?(selection?'移动 '+operation.entries.length+' 个请求':'移动「'+operation.entries[0]!.name+'」'):operation?.kind==='moveFolder'?'移动「'+operation.folder.name+'」':'';
  const destinations=operation?.kind==='moveFolder'
    ?new Map([...paths].filter(([id])=>!insideFolder(id,operation.folder.id,index.parents))):paths;
  const unchanged=originalName!==undefined?name.trim()===originalName:
    operation?.kind==='moveFolder'?destination===(operation.folder.parentId??''):
    operation?.kind==='move' && (destination==='choose-folder' || operation.entries.every(entry=>destination===(entry.folderId??'')));
  return <aside id={libraryId} hidden={hidden} className="http-library" aria-label="已保存请求">{picker}
    <header className="http-library-root" {...drag.dropTarget()}><h2>{drag.dragging?'根目录':selection?'已选 '+selected.length+' 项':'已保存请求'}</h2>
    <div className="http-library-actions">{selection?<>
      <button className="btn btn-ghost btn-sm" onClick={()=>setSelection(undefined)}>取消</button>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label="删除所选请求" title="删除所选请求" disabled={!selected.length}
        onClick={()=>beginDelete({entries:selected,folderIds:[]})}><Icon name="trash" size={14}/></button>
      <button className="btn btn-secondary btn-sm" disabled={!selected.length} onClick={()=>begin({kind:'move',entries:selected},'choose-folder')}>移动到…</button>
    </>:<>
      <button className="btn btn-ghost btn-sm" disabled={!entries.length} onClick={()=>setSelection(new Set())}>多选</button>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label="新建文件夹" title="新建文件夹" onClick={()=>begin({kind:'create'})}><Icon name="plus" size={16}/></button>
    </>}</div></header>
    <label className="http-library-search"><Icon name="search" size={14}/><input type="search" aria-label="搜索已保存请求" placeholder={selection?'搜索名称或 URL':'搜索接口、示例或 URL'} value={query} onChange={e=>changeSearch(e.target.value)}/></label>
    <div className="http-library-scroll" ref={listRef} onContextMenu={openRowContextMenu}>
      {searching?<ul className="http-library-list" aria-label="搜索结果">{requestMatches.map(requestRow)}
        {exampleMatches.map(({entry,example})=>exampleResult(entry,example))}</ul>:tree(null)}
      {searching && !requestMatches.length && !exampleMatches.length?<p>没有匹配结果</p>:!searching && !entries.length && !paths.size?<p>暂无已保存请求</p>:null}
    </div>
    {deletion && <Dialog title={deletion.folder?'删除文件夹「'+deletion.folder.name+'」？':deletion.single?'删除「'+deletion.entries[0]!.name+'」？':'删除 '+deletion.entries.length+' 个请求？'} closeLabel="关闭" onClose={()=>{if(!busy)setDeletion(undefined);}}
      footer={<><button className="btn btn-secondary" autoFocus disabled={busy} onClick={()=>setDeletion(undefined)}>取消</button>
        <button className="btn btn-danger" disabled={busy || !!runningTarget} onClick={()=>void confirmDelete()}>{deletion.folder?'删除文件夹':'删除请求'}</button></>}>
      {deletion.single?<div className="http-delete-target"><strong>{paths.get(deletion.entries[0]!.folderId??'')??'根目录'} / {deletion.entries[0]!.name}</strong>
        <span>{methodLabel(deletion.entries[0]!)}</span></div>:<>
        <p className="http-delete-summary">{deletion.folder?'将删除 '+deletion.folderIds.length+' 个文件夹和 '+deletion.entries.length+' 个请求。':'涉及 '+deleteGroups.size+' 个目录。'}</p>
        <ul className="http-delete-groups">{[...deleteGroups].map(([folderId,items])=><li key={folderId}>
          <strong><Icon name="folder" size={14}/>{paths.get(folderId)??'根目录'}</strong>
          {items.map(e=><div key={e.id}><span className="http-method">{methodLabel(e)}</span>{e.name}</div>)}
        </li>)}</ul>
      </>}
      {deletion.entries.length>0 && <p>历史记录会保留。已打开的标签会转为独立草稿。</p>}
      {runningTarget && <Notice tone="error">请先结束「{runningTarget.name}」的{runningTarget.kind==='websocket'?'连接':'请求'}。</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
    {operation && <Dialog wide={operation.kind==='policy' && (operation.draft.kind==='headers' || operation.draft.kind==='query')} title={title} closeLabel="关闭" onClose={()=>{if(!busy)setOperation(undefined);}}
      footer={<><button className="btn btn-secondary" disabled={busy} onClick={()=>setOperation(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={busy || (operation.kind==='policy' && !validPolicy(operation.draft)) || unchanged || (editingName && !name.trim())} onClick={()=>void submit()}>{actionLabel}</button></>}>
      <div className="http-folder-fields">
        {operation.kind==='move' && selection && <ul className="http-move-items">{operation.entries.map(entry=>
          <li key={entry.id}><strong>{entry.name}</strong><span>{paths.get(entry.folderId??'')??'根目录'}</span></li>)}</ul>}
        {editingName && <label className="http-label">{operation.kind==='renameRequest'?'请求名称':'文件夹名称'}
          <input className="input" autoFocus onFocus={e=>{if(originalName!==undefined || operation.kind==='copyFolder')e.target.select();}} maxLength={120} value={name}
            onChange={e=>setName(e.target.value)} onKeyDown={e=>{
              if((operation.kind==='renameRequest' || operation.kind==='copyFolder') && e.key==='Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229 && name.trim() && !unchanged){
                e.preventDefault();void submit();
              }
            }}/></label>}
        {operation.kind==='policy' && <PolicyFields draft={operation.draft} change={draft=>setOperation({...operation,draft})}
          variables={variables} baseVariables={baseVariables} paths={paths}
          baseUrl={inheritedBaseUrl(operation.folder.parentId,index.byId,projectPolicy.baseUrlVariable).variable}
          authSource={folderAuthSource(folderAuthChain(operation.folder.parentId,index.byId)[0],paths,projectPolicy.auth)}
          query={inheritedQuery(projectQuery,operation.folder.parentId,index.byId)}
          headers={folderHeaders(operation.folder.parentId,index.byId,projectPolicy)}/>}
        {(operation.kind==='create' || operation.kind==='move' || operation.kind==='moveFolder') && <FolderSelect paths={destinations} value={destination} onChange={setDestination} label={operation.kind==='create'?'上级文件夹':'目标文件夹'}/>}
      </div>{error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
  </aside>;
}
