import {InheritedQueryEditor} from './http-inherited-query';
import {inheritedQuery,queryDefaults,type QueryDefault} from '../../contracts/http-query-defaults';
import {useMemo,useRef,useState,type ReactNode} from 'react';
import {folderHeaderList,insideFolder,type HttpFolder,type SavedRequest} from '../../contracts/http-client';
import {httpAuth,folderAuthChain,type HttpAuth} from '../../contracts/http-auth';
import {pairsEditor} from './http-pairs';
import {pairRows,type PairRow} from './http-pair-rows';
import {AuthFields} from './http-auth';
import {Icon} from '../components/icon';
import {Dialog,Notice,useToast} from '../components/ui';
import {useHttpProject} from './http-project-context';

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

export function folderAuthSource(folder:HttpFolder|undefined,paths:Map<string,string>){
  if(!folder?.auth)return '上级未设置鉴权';
  if(folder.auth.kind==='pkce')return (paths.get(folder.id)??folder.name)+' · OAuth 2.0 浏览器登录';
  if(folder.auth.kind==='oauth2')return (paths.get(folder.id)??folder.name)+' · OAuth 2.0 客户端凭据';
  if(folder.auth.kind==='basic')return (paths.get(folder.id)??folder.name)+' · Basic Auth';
  if(folder.auth.kind==='queryApiKey')return (paths.get(folder.id)??folder.name)+' · 查询参数 '+folder.auth.param+'={{'+folder.auth.variable+'}}';
  const kind=folder.auth.kind==='none'?'无需鉴权':folder.auth.kind==='bearer'?'Bearer Token':'API Key';
  return (paths.get(folder.id)??folder.name)+' · '+kind+(folder.auth.kind==='none'?'':' · {{'+folder.auth.variable+'}}');
}

export function FolderSelect({paths,value,onChange,label}:{paths:Map<string,string>;value:string;onChange:(id:string)=>void;label:string}){
  return <label className="http-label">{label}<select className="input" value={value} onChange={e=>onChange(e.target.value)}>
    <option value="">根目录</option>{[...paths].map(([id,path])=><option key={id} value={id}>{path}</option>)}
  </select></label>;
}

type Operation={kind:'query';folder?:HttpFolder}|{kind:'create'}|{kind:'move';entry:SavedRequest}|{kind:'rename'|'moveFolder'|'auth'|'headers';folder:HttpFolder};

function LibraryMenu({id,label,title,children}:{id:string;label:string;title:string;children:ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  return <>
    <button className="btn btn-ghost btn-icon btn-sm http-row-action" aria-haspopup="menu" popoverTarget={id}
      aria-label={label} title={title}><Icon name="more" size={14}/></button>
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

export function HttpLibrary({hidden,libraryId,entries,index,activeId,open,libraryReady,projectQuery,projectQueryChanged,folderChanged,moved,variables,copy,deleted,running}:{
  libraryReady:boolean;projectQuery:QueryDefault[];projectQueryChanged:(rows:QueryDefault[])=>void;
  libraryId:string;hidden:boolean;entries:SavedRequest[];index:ReturnType<typeof indexFolders>;activeId:string;open:(entry:SavedRequest)=>void;
  copy:(entry:SavedRequest)=>void;deleted:(entry:SavedRequest)=>void;running:(id:string)=>boolean;
  variables:string[];folderChanged:(folder:HttpFolder)=>void;moved:(entry:SavedRequest)=>void;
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
  const [deletion,setDeletion]=useState<SavedRequest>();
  const [headerRows,setHeaderRows]=useState<PairRow[]>([]);
  const [queryRows,setQueryRows]=useState<PairRow[]>([]);
  const queryConfig=queryRows.filter(r=>r.pair[0] || r.pair[1]).map(({pair,enabled})=>({pair,enabled}));
  const headers=headerRows.map(row=>row.pair);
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
  const matches=needle?entries.filter(e=>e.name.toLocaleLowerCase().includes(needle)||e.request.url.toLocaleLowerCase().includes(needle)):[];
  function begin(action:Operation,folderId=''){
    if(action.kind==='query')setQueryRows(action.folder?(action.folder.query??[]):projectQuery);
    if(action.kind==='headers')setHeaderRows(pairRows(action.folder.headers?.length?action.folder.headers:[['','']]));
    if(action.kind==='auth')setAuth(action.folder.auth);
    setOperation(action);setName(action.kind==='rename'?action.folder.name:'');setDestination(folderId);setError('');
  }
  async function submit(){
    if(!operation || busy)return;
    setBusy(true);setError('');
    try{
      switch(operation.kind){
        case 'create':folderChanged(await client.createFolder(destination||null,name));break;
        case 'query':
          if(operation.folder)folderChanged(await client.updateFolder(operation.folder.id,{query:queryConfig}));
          else projectQueryChanged(await client.saveProjectQuery(queryConfig));
          break;
        case 'headers':folderChanged(await client.updateFolder(operation.folder.id,{headers}));break;
        case 'auth':folderChanged(await client.updateFolder(operation.folder.id,{auth:auth??null}));break;
        case 'rename':folderChanged(await client.updateFolder(operation.folder.id,{name}));break;
        case 'moveFolder':folderChanged(await client.updateFolder(operation.folder.id,{parentId:destination||null}));break;
        case 'move':moved(await client.moveRequest(operation.entry.id,destination||null));break;
      }
      // Reveal the destination even when an ancestor was collapsed.
      setCollapsed(existing=>{
        const next=new Set(existing);
        for(let id:string|null=destination;id;id=index.parents.get(id)??null)next.delete(id);
        return next;
      });
      setOperation(undefined);
    }catch(e){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  async function confirmDelete(){
    if(!deletion || busy)return;
    setBusy(true);setError('');
    try{await client.deleteRequest(deletion.id);deleted(deletion);setDeletion(undefined);}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  function requestRow(entry:SavedRequest){
    const path=paths.get(entry.folderId??'')??'根目录';
    return <li key={entry.id} className="http-library-row" data-selected={activeId===entry.id}>
      <button className="http-item" aria-pressed={activeId===entry.id} title={entry.name} onClick={()=>open(entry)}>
        <span className="http-method" data-method={methodLabel(entry)}>{methodLabel(entry)}</span>
        <span className="http-library-title">{entry.name}{needle && <small>{path}</small>}</span>
      </button>
      <LibraryMenu id={projectId+'-request-'+entry.id} label={'管理请求 '+entry.name+'（'+path+'）'} title="请求操作">
        <button role="menuitem" onClick={()=>copy(entry)}><Icon name="copy" size={14}/>复制</button>
        <button role="menuitem" onClick={()=>begin({kind:'move',entry},entry.folderId)}><Icon name="folderInput" size={14}/>移动到…</button>
        <button role="menuitem" disabled={running(entry.id)} title={running(entry.id)?(entry.kind==='websocket'?'请先断开连接':'请先取消正在发送的请求'):undefined}
          onClick={()=>{setDeletion(entry);setError('');}}><Icon name="trash" size={14}/>删除</button>
      </LibraryMenu>
    </li>;
  }
  function tree(parent:string|null):ReactNode{
    return <ul className="http-library-list">
      {(children.get(parent)??[]).map(folder=>{
        const expanded=!collapsed.has(folder.id);
        return <li key={folder.id}><div className="http-library-row">
          <button className="http-folder-toggle" aria-expanded={expanded} onClick={()=>setCollapsed(previous=>{
            const next=new Set(previous);if(expanded)next.add(folder.id);else next.delete(folder.id);return next;
          })}><Icon name={expanded?'chevronDown':'chevronRight'} size={12}/><Icon name="folder" size={16}/><span>{folder.name}</span></button>
          <LibraryMenu id={projectId+'-folder-'+folder.id} label={'管理文件夹 '+paths.get(folder.id)} title="文件夹操作">
            <button role="menuitem" onClick={()=>begin({kind:'create'},folder.id)}><Icon name="plus" size={14}/>新建子文件夹</button>
            <button role="menuitem" onClick={()=>begin({kind:'auth',folder})}><Icon name="key" size={14}/>设置鉴权</button>
            <button role="menuitem" onClick={()=>begin({kind:'query',folder})}><Icon name="listChecks" size={14}/>公共查询参数</button>
            <button role="menuitem" onClick={()=>begin({kind:'headers',folder})}><Icon name="listChecks" size={14}/>公共请求头</button>
            <button role="menuitem" onClick={()=>begin({kind:'rename',folder},folder.parentId??'')}><Icon name="pencil" size={14}/>重命名</button>
            <button role="menuitem" onClick={()=>begin({kind:'moveFolder',folder},folder.parentId??'')}><Icon name="folderInput" size={14}/>移动到…</button>
            <button role="menuitem" onClick={()=>void exportFolder(folder)}><Icon name="download" size={14}/>导出 Postman Collection v2.1…</button>
          </LibraryMenu>
        </div>{expanded && tree(folder.id)}</li>;
      })}
      {(byFolder.get(parent??'')??[]).map(requestRow)}
    </ul>;
  }
  const editingName=operation?.kind==='create' || operation?.kind==='rename';
  const actionLabel=operation?.kind==='create'?'创建':operation?.kind==='rename' || operation?.kind==='auth' || operation?.kind==='headers' || operation?.kind==='query'?'保存':'移动';
  const title=operation?.kind==='query'?'公共查询参数 · '+(operation.folder?paths.get(operation.folder.id):'项目'):operation?.kind==='headers'?'公共请求头 · '+paths.get(operation.folder.id):operation?.kind==='auth'?'文件夹鉴权 · '+paths.get(operation.folder.id):operation?.kind==='create'?'新建文件夹':operation?.kind==='rename'?'重命名文件夹':
    operation?'移动「'+(operation.kind==='move'?operation.entry.name:operation.folder.name)+'」':'';
  const destinations=operation?.kind==='moveFolder'
    ?new Map([...paths].filter(([id])=>!insideFolder(id,operation.folder.id,index.parents))):paths;
  const unchanged=operation?.kind==='rename'?name.trim()===operation.folder.name:
    operation?.kind==='moveFolder'?destination===(operation.folder.parentId??''):
    operation?.kind==='move' && destination===(operation.entry.folderId??'');
  return <aside id={libraryId} hidden={hidden} className="http-library" aria-label="已保存请求"><div className="http-project-config">{picker}
    <button className="btn btn-ghost btn-icon btn-sm" disabled={!libraryReady} aria-label="项目公共查询参数" title="项目公共查询参数" onClick={()=>begin({kind:'query'})}><Icon name="settings" size={16}/></button></div><header><h2>已保存请求</h2>
    <button className="btn btn-ghost btn-icon btn-sm" aria-label="新建文件夹" title="新建文件夹" onClick={()=>begin({kind:'create'})}><Icon name="plus" size={16}/></button></header>
    <label className="http-library-search"><Icon name="search" size={14}/><input type="search" aria-label="搜索已保存请求" placeholder="搜索名称或 URL" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {needle?<ul className="http-library-list">{matches.map(requestRow)}</ul>:tree(null)}
    {needle && !matches.length?<p>没有匹配的请求</p>:!needle && !entries.length && !paths.size?<p>暂无已保存请求</p>:null}
    {deletion && <Dialog title={'删除「'+deletion.name+'」？'} closeLabel="关闭" onClose={()=>{if(!busy)setDeletion(undefined);}}
      footer={<><button className="btn btn-secondary" autoFocus disabled={busy} onClick={()=>setDeletion(undefined)}>取消</button>
        <button className="btn btn-danger" disabled={busy} onClick={()=>void confirmDelete()}>删除请求</button></>}>
      <div className="http-delete-target"><strong>{paths.get(deletion.folderId??'')??'根目录'} / {deletion.name}</strong>
        <span>{methodLabel(deletion)}</span></div>
      <p>{deletion.kind!=='websocket' && '历史记录会保留。'}已打开的标签会转为独立草稿。</p>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
    {operation && <Dialog wide={operation.kind==='headers' || operation.kind==='query'} title={title} closeLabel="关闭" onClose={()=>{if(!busy)setOperation(undefined);}}
      footer={<><button className="btn btn-secondary" disabled={busy} onClick={()=>setOperation(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={busy || (operation.kind==='query' && !queryDefaults.safeParse(queryConfig).success) || (operation.kind==='headers' && !folderHeaderList.safeParse(headers).success) || (operation.kind==='auth' && !!auth && !httpAuth.safeParse(auth).success) || unchanged || (editingName && !name.trim())} onClick={()=>void submit()}>{actionLabel}</button></>}>
      <div className="http-folder-fields">
        {editingName && <label className="http-label">文件夹名称<input className="input" autoFocus onFocus={e=>{if(operation.kind==='rename')e.target.select();}} maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>}
        {operation.kind==='auth' && <AuthFields auth={auth} change={setAuth} variables={variables} inherit="继承上级文件夹" source={folderAuthSource(folderAuthChain(operation.folder.parentId,index.byId)[0],paths)}/>}
        {operation.kind==='query' && <InheritedQueryEditor defaults={operation.folder?inheritedQuery(projectQuery,operation.folder.parentId,index.byId):[]} paths={paths} rows={queryRows} update={setQueryRows}/>}
        {operation.kind==='headers' && <>
          {pairsEditor(headerRows,setHeaderRows,'公共请求头')}
          {headers.some(([key])=>key) && !folderHeaderList.safeParse(headers).success && <p className="http-missing">请检查请求头名称、值及重复项。</p>}
        </>}
        {operation.kind!=='rename' && operation.kind!=='auth' && operation.kind!=='headers' && operation.kind!=='query' && <FolderSelect paths={destinations} value={destination} onChange={setDestination} label={operation.kind==='create'?'上级文件夹':'目标文件夹'}/>}
      </div>{error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
  </aside>;
}
