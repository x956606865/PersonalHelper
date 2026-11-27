import type {ExampleAction} from './http-examples';
import {BaseUrlField} from './http-base-url-field';
import {inheritedBaseUrl,variableKey} from '../../contracts/http-environment';
import {useLibraryDrag} from './http-library-drag';
import {InheritedQueryEditor} from './http-inherited-query';
import {inheritedQuery,queryDefaults,type QueryDefault} from '../../contracts/http-query-defaults';
import {useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {folderHeaderList,insideFolder,type ProjectPolicy,type HttpFolder,type SavedRequest,type RequestExample} from '../../contracts/http-client';
import {httpAuth,folderAuthChain,type HttpAuth} from '../../contracts/http-auth';
import {InheritedHeaders} from './http-inherited-headers';
import {folderHeaders} from '../../contracts/http-folder-headers';
import {type PairRow} from './http-pair-rows';
import {AuthFields} from './http-auth';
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

type Operation={kind:'query'|'headers'|'auth'|'baseUrl';folder?:HttpFolder}|{kind:'create'}|{kind:'renameRequest';entry:SavedRequest}|{kind:'move';entries:SavedRequest[]}|{kind:'rename'|'moveFolder'|'copyFolder';folder:HttpFolder};

interface Deletion {entries:SavedRequest[];folder?:HttpFolder;folderIds:string[];single?:boolean}

function LibraryMenu({id,label,title,children,project=false,disabled=false}:{project?:boolean;disabled?:boolean;id:string;label:string;title:string;children:ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  return <>
    <button disabled={disabled} className={'btn btn-ghost btn-icon btn-sm'+(project?'':' http-row-action')} aria-haspopup="menu" popoverTarget={id}
      aria-label={label} title={title}><Icon name={project?'settings':'more'} size={project?16:14}/></button>
    <div id={id} ref={ref} popover="auto" role="menu" className="http-folder-menu" aria-label={title} onClick={()=>ref.current?.hidePopover()}
      onToggle={e=>{if(e.newState==='open')ref.current?.querySelector('button')?.focus();}}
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

export function HttpLibrary({hidden,libraryId,entries,index,activeId,exampleId,open,exampleAction,manageEnvironments,libraryReady,projectPolicy,projectPolicyChanged,projectQuery,projectQueryChanged,foldersChanged,entriesChanged,variables,baseVariables,copy,deleted,running}:{
  manageEnvironments:()=>void;libraryReady:boolean;projectPolicy:ProjectPolicy;projectPolicyChanged:(value:ProjectPolicy)=>void;projectQuery:QueryDefault[];projectQueryChanged:(rows:QueryDefault[])=>void;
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
  const [query,setQuery]=useState(''),[collapsed,setCollapsed]=useState(new Set<string>());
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
  const [headerRows,setHeaderRows]=useState<PairRow[]>([]);
  const [queryRows,setQueryRows]=useState<PairRow[]>([]);
  const queryConfig=queryRows.filter(r=>r.pair[0] || r.pair[1]).map(({pair,enabled})=>({pair,enabled}));
  const filledHeaders=headerRows.filter(row=>row.pair[0] || row.pair[1]);
  const headers=filledHeaders.map(row=>row.pair);
  const disabledHeaders=filledHeaders.filter(row=>!row.enabled).map(row=>row.pair[0]);
  const [baseVariable,setBaseVariable]=useState('');
  const [auth,setAuth]=useState<HttpAuth>();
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
  const [expansion,setExpansion]=useState<Record<string,boolean>>({});
  const requestMatches=useMemo(()=>needle?entries.filter(entry=>entry.name.toLocaleLowerCase().includes(needle) || entry.request.url.toLocaleLowerCase().includes(needle)):[],[entries,needle]);
  const [searchExpansion,setSearchExpansion]=useState<Record<string,boolean>>({});
  const exampleMatches=useMemo(()=>needle && !selection?entries.flatMap(entry=>entry.kind==='websocket'?[]:
    (entry.examples??[]).filter(example=>example.name.toLocaleLowerCase().includes(needle)).map(example=>({entry,example}))):[],[entries,needle,selection]);
  function changeSearch(value:string){
    if(!searching && value.trim())beforeSearch.current={scrollTop:listRef.current?.scrollTop??0,activeId};
    if(searching && !value.trim() && activeId!==beforeSearch.current.activeId){
      // Preserve the tree's implicit expansion of the previously active request.
      const previousId=beforeSearch.current.activeId;
      setExpansion(old=>({[previousId]:true,[activeId]:false,...old}));
    }
    setSearchExpansion({});setQuery(value);
  }
  useLayoutEffect(()=>{
    if(listRef.current)listRef.current.scrollTop=searching?0:beforeSearch.current.scrollTop;
  },[searching]);
  function reveal(parent:string|null){
    setCollapsed(existing=>{
      const next=new Set(existing);
      for(let id=parent;id;id=index.parents.get(id)??null)next.delete(id);
      return next;
    });
  }
  const drag=useLibraryDrag(projectId,libraryReady && !selection && !needle,index.parents,
    parent=>[...(children.get(parent)??[]),...(byFolder.get(parent??'')??[])],
    async(item,parent)=>{
      if('parentId' in item)foldersChanged([await client.updateFolder(item.id,{parentId:parent})]);
      else entriesChanged([await client.moveRequest(item.id,parent)]);
    },reveal,message=>toast('error',message));
  function begin(action:Operation,folderId=''){
    if(action.kind==='query')setQueryRows(action.folder?(action.folder.query??[]):projectQuery);
    if(action.kind==='headers'){
      const settings=action.folder??projectPolicy;
      const disabled=new Set(settings.disabledHeaders?.map(key=>key.toLowerCase()));
      const rows=(settings.headers??[]).map(pair=>({pair,enabled:!disabled.has(pair[0].toLowerCase())}));
      const inherited=action.folder && folderHeaders(action.folder.parentId,index.byId,projectPolicy);
      setHeaderRows(rows.length || inherited?.length?rows:[{pair:['',''],enabled:true}]);
    }
    if(action.kind==='baseUrl')setBaseVariable((action.folder??projectPolicy).baseUrlVariable??'');
    if(action.kind==='auth')setAuth((action.folder??projectPolicy).auth);
    let initialName=action.kind==='renameRequest'?action.entry.name:action.kind==='rename'?action.folder.name:'';
    if(action.kind==='copyFolder'){
      initialName=libraryCopyName(action.folder.name,children.get(action.folder.parentId)??[]);
    }
    setOperation(action);setName(initialName);setDestination(folderId);setError('');
  }
  async function submit(){
    if(!operation || busy)return;
    setBusy(true);setError('');
    try{
      switch(operation.kind){
        case 'create':foldersChanged([await client.createFolder(destination||null,name)]);break;
        case 'query':
          if(operation.folder)foldersChanged([await client.updateFolder(operation.folder.id,{query:queryConfig})]);
          else projectQueryChanged(await client.saveProjectQuery(queryConfig));
          break;
        case 'baseUrl':
        case 'headers':
        case 'auth':{
          const change=operation.kind==='baseUrl'?{baseUrlVariable:baseVariable||null}:operation.kind==='headers'?{headers,disabledHeaders}:{auth:auth??null};
          if(operation.folder)foldersChanged([await client.updateFolder(operation.folder.id,change)]);
          else projectPolicyChanged(await client.saveProjectPolicy(change));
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
    const expanded=(searching?searchExpansion:expansion)[entry.id]??(activeId===entry.id);
    const toggleExpansion=searching?setSearchExpansion:setExpansion;
    const selectedParent=activeId===entry.id && !exampleId;
    const path=paths.get(entry.folderId??'')??'根目录';
    const content=<><span className="http-method" data-method={methodLabel(entry)}>{methodLabel(entry)}</span>
      <span className="http-library-title">{entry.name}{needle && <small>{path}</small>}</span></>;
    if(selection)return <li key={entry.id} className="http-library-row" data-selected={selection.has(entry.id)}>
      <label className="http-item" title={entry.name}><input type="checkbox" aria-label={'选择 '+entry.name+'（'+path+'）'}
        checked={selection.has(entry.id)} onChange={()=>toggle(entry.id)}/>{content}</label>
    </li>;
    const row=<>
      {showChildren && <button type="button" className="http-example-toggle" aria-label={(expanded?'收起':'展开')+'示例 · '+entry.name}
        aria-expanded={expanded} onClick={()=>toggleExpansion(old=>({...old,[entry.id]:!expanded}))}><Icon name={expanded?'chevronDown':'chevronRight'} size={12}/></button>}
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
          <LibraryMenu id={projectId+'-example-'+entry.id+'-'+example.id} label={'示例操作 '+example.name} title="示例操作">
            {example.response && <button role="menuitem" onClick={()=>exampleAction(entry,'response',example)}>查看示例响应</button>}
            <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'rename',example)}>重命名示例</button>
            <button role="menuitem" disabled={running(entry.id)} onClick={()=>exampleAction(entry,'delete',example)}>删除示例</button>
          </LibraryMenu>
        </li>)}
      </ul>}
    </li>;
  }
  function exampleResult(entry:SavedRequest,example:RequestExample){
    const path=(paths.get(entry.folderId??'')??'根目录')+' / '+entry.name;
    const selected=activeId===entry.id && exampleId===example.id;
    return <li key={entry.id+'/'+example.id} className="http-library-row" data-selected={selected}>
      <button className="http-item http-example-hit" aria-pressed={selected} title={path+' / '+example.name}
        disabled={running(entry.id)} onClick={()=>open(entry,example)}><Icon name="book" size={14}/>
        <span className="http-library-title">{example.name}<small>{path}</small></span></button>
    </li>;
  }
  function tree(parent:string|null):ReactNode{
    return <ul className="http-library-list">
      {drag.ordered(parent).map(folder=>{
        if(!('parentId' in folder))return requestRow(folder);
        const expanded=!collapsed.has(folder.id);
        return <li key={folder.id}><div className="http-library-row" {...drag.dropTarget(folder)}>
          <button className="http-folder-toggle" {...drag.draggable(folder)} aria-expanded={expanded} onClick={()=>setCollapsed(previous=>{
            const next=new Set(previous);if(expanded)next.add(folder.id);else next.delete(folder.id);return next;
          })}><Icon name={expanded?'chevronDown':'chevronRight'} size={12}/><Icon name="folder" size={16}/><span>{folder.name}</span></button>
          <LibraryMenu id={projectId+'-folder-'+folder.id} label={'管理文件夹 '+paths.get(folder.id)} title="文件夹操作">
            <button role="menuitem" onClick={()=>begin({kind:'create'},folder.id)}><Icon name="plus" size={14}/>新建子文件夹</button>
            <button role="menuitem" onClick={()=>begin({kind:'baseUrl',folder})}><Icon name="link" size={14}/>服务基址</button>
            <button role="menuitem" onClick={()=>begin({kind:'auth',folder})}><Icon name="key" size={14}/>设置鉴权</button>
            <button role="menuitem" onClick={()=>begin({kind:'query',folder})}><Icon name="listChecks" size={14}/>公共查询参数</button>
            <button role="menuitem" onClick={()=>begin({kind:'headers',folder})}><Icon name="listChecks" size={14}/>公共请求头</button>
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
  const actionLabel=operation?.kind==='copyFolder'?'复制':operation?.kind==='create'?'创建':editingName || operation?.kind==='baseUrl' || operation?.kind==='auth' || operation?.kind==='headers' || operation?.kind==='query'?'保存':'移动';
  const title=operation?.kind==='copyFolder'?'复制「'+operation.folder.name+'」':operation?.kind==='baseUrl'?'服务基址 · '+(operation.folder?paths.get(operation.folder.id):'项目'):operation?.kind==='query'?'公共查询参数 · '+(operation.folder?paths.get(operation.folder.id):'项目'):operation?.kind==='headers'?'公共请求头 · '+(operation.folder?paths.get(operation.folder.id):'项目'):operation?.kind==='auth'?(operation.folder?'文件夹鉴权 · '+paths.get(operation.folder.id):'项目鉴权'):operation?.kind==='create'?'新建文件夹':operation?.kind==='renameRequest'?'重命名请求':operation?.kind==='rename'?'重命名文件夹':
    operation?.kind==='move'?(selection?'移动 '+operation.entries.length+' 个请求':'移动「'+operation.entries[0]!.name+'」'):operation?.kind==='moveFolder'?'移动「'+operation.folder.name+'」':'';
  const destinations=operation?.kind==='moveFolder'
    ?new Map([...paths].filter(([id])=>!insideFolder(id,operation.folder.id,index.parents))):paths;
  const unchanged=originalName!==undefined?name.trim()===originalName:
    operation?.kind==='moveFolder'?destination===(operation.folder.parentId??''):
    operation?.kind==='move' && (destination==='choose-folder' || operation.entries.every(entry=>destination===(entry.folderId??'')));
  return <aside id={libraryId} hidden={hidden} className="http-library" aria-label="已保存请求"><div className="http-project-config">{picker}
    <LibraryMenu id={projectId+'-settings'} project disabled={!libraryReady} label="项目请求设置" title="项目请求设置">
      <button role="menuitem" onClick={manageEnvironments}><Icon name="settings" size={14}/>管理环境</button>
      <button role="menuitem" onClick={()=>begin({kind:'query'})}><Icon name="listChecks" size={14}/>公共查询参数</button>
      <button role="menuitem" onClick={()=>begin({kind:'headers'})}><Icon name="listChecks" size={14}/>公共请求头</button>
      <button role="menuitem" onClick={()=>begin({kind:'baseUrl'})}><Icon name="link" size={14}/>服务基址</button>
      <button role="menuitem" onClick={()=>begin({kind:'auth'})}><Icon name="key" size={14}/>设置鉴权</button>
    </LibraryMenu></div><header className="http-library-root" {...drag.dropTarget()}><h2>{drag.dragging?'根目录':selection?'已选 '+selected.length+' 项':'已保存请求'}</h2>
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
    <div className="http-library-scroll" ref={listRef}>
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
    {operation && <Dialog wide={operation.kind==='headers' || operation.kind==='query'} title={title} closeLabel="关闭" onClose={()=>{if(!busy)setOperation(undefined);}}
      footer={<><button className="btn btn-secondary" disabled={busy} onClick={()=>setOperation(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={busy || (operation.kind==='baseUrl' && !!baseVariable && !variableKey.safeParse(baseVariable).success) || (operation.kind==='query' && !queryDefaults.safeParse(queryConfig).success) || (operation.kind==='headers' && !folderHeaderList.safeParse(headers).success) || (operation.kind==='auth' && !!auth && !httpAuth.safeParse(auth).success) || unchanged || (editingName && !name.trim())} onClick={()=>void submit()}>{actionLabel}</button></>}>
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
        {operation.kind==='baseUrl' && <BaseUrlField value={baseVariable} variables={baseVariables} change={setBaseVariable}
          inherited={operation.folder?inheritedBaseUrl(operation.folder.parentId,index.byId,projectPolicy.baseUrlVariable).variable:'baseUrl'}/>}
        {operation.kind==='auth' && <AuthFields auth={auth} change={setAuth} variables={variables} inherit={operation.folder?'继承上级':'未设置'} source={operation.folder?folderAuthSource(folderAuthChain(operation.folder.parentId,index.byId)[0],paths,projectPolicy.auth):undefined}/>}
        {operation.kind==='query' && <InheritedQueryEditor defaults={operation.folder?inheritedQuery(projectQuery,operation.folder.parentId,index.byId):[]} paths={paths} rows={queryRows} update={setQueryRows}/>}
        {operation.kind==='headers' && <>
          <InheritedHeaders defaults={operation.folder?folderHeaders(operation.folder.parentId,index.byId,projectPolicy):[]} paths={paths} rows={headerRows} update={setHeaderRows} label="公共请求头"/>
          {headers.some(([key])=>key) && !folderHeaderList.safeParse(headers).success && <p className="http-missing">请检查请求头名称、值及重复项。</p>}
        </>}
        {(operation.kind==='create' || operation.kind==='move' || operation.kind==='moveFolder') && <FolderSelect paths={destinations} value={destination} onChange={setDestination} label={operation.kind==='create'?'上级文件夹':'目标文件夹'}/>}
      </div>{error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
  </aside>;
}
