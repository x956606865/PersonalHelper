import {useMemo,useState,type ReactNode} from 'react';
import type {HttpFolder,SavedRequest} from '../../contracts/http-client';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';
import {api} from '../lib/bridge';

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
  return {children,paths,parents:new Map(folders.map(folder=>[folder.id,folder.parentId]))};
}

export function FolderSelect({paths,value,onChange,label}:{paths:Map<string,string>;value:string;onChange:(id:string)=>void;label:string}){
  return <label className="http-label">{label}<select className="input" value={value} onChange={e=>onChange(e.target.value)}>
    <option value="">根目录</option>{[...paths].map(([id,path])=><option key={id} value={id}>{path}</option>)}
  </select></label>;
}

type Operation={kind:'create'}|{kind:'move';entry:SavedRequest};
export function HttpLibrary({entries,index,activeId,open,created,moved}:{
  entries:SavedRequest[];index:ReturnType<typeof indexFolders>;activeId:string;open:(entry:SavedRequest)=>void;
  created:(folder:HttpFolder)=>void;moved:(entry:SavedRequest)=>void;
}){
  const [query,setQuery]=useState(''),[collapsed,setCollapsed]=useState(new Set<string>());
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
    setOperation(action);setName('');setDestination(folderId);setError('');
  }
  async function submit(){
    if(!operation || busy)return;
    setBusy(true);setError('');
    try{
      if(operation.kind==='create')created(await api.http!.createFolder(destination||null,name));
      else moved(await api.http!.moveRequest(operation.entry.id,destination||null));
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
  function requestRow(entry:SavedRequest){
    const path=paths.get(entry.folderId??'')??'根目录';
    return <li key={entry.id} className="http-library-row" data-selected={activeId===entry.id}>
      <button className="http-item" aria-pressed={activeId===entry.id} onClick={()=>open(entry)}>
        <span className="http-method">{entry.request.method}</span>
        <span className="http-library-title">{entry.name}{needle && <small>{path}</small>}</span>
      </button>
      <button className="btn btn-ghost btn-icon btn-sm http-row-action" aria-label={'移动 '+entry.name+'（'+path+'）'} title="移动到文件夹"
        onClick={()=>begin({kind:'move',entry},entry.folderId)}><Icon name="folderInput" size={14}/></button>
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
          <button className="btn btn-ghost btn-icon btn-sm http-row-action" aria-label={'在 '+paths.get(folder.id)+' 新建子文件夹'}
            title="新建子文件夹" onClick={()=>begin({kind:'create'},folder.id)}><Icon name="plus" size={14}/></button>
        </div>{expanded && tree(folder.id)}</li>;
      })}
      {(byFolder.get(parent??'')??[]).map(requestRow)}
    </ul>;
  }
  const create=operation?.kind==='create';
  return <aside className="http-library" aria-label="已保存请求"><header><h2>已保存请求</h2>
    <button className="btn btn-ghost btn-icon btn-sm" aria-label="新建文件夹" title="新建文件夹" onClick={()=>begin({kind:'create'})}><Icon name="plus" size={16}/></button></header>
    <label className="http-library-search"><Icon name="search" size={14}/><input type="search" aria-label="搜索已保存请求" placeholder="搜索名称或 URL" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {needle?<ul className="http-library-list">{matches.map(requestRow)}</ul>:tree(null)}
    {needle && !matches.length?<p>没有匹配的请求</p>:!needle && !entries.length && !paths.size?<p>暂无已保存请求</p>:null}
    {operation && <Dialog title={create?'新建文件夹':'移动「'+operation.entry.name+'」'} closeLabel="关闭" onClose={()=>{if(!busy)setOperation(undefined);}}
      footer={<><button className="btn btn-secondary" disabled={busy} onClick={()=>setOperation(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={busy || (create?!name.trim():destination===(operation.entry.folderId??''))} onClick={()=>void submit()}>{create?'创建':'移动'}</button></>}>
      <div className="http-folder-fields">
        {create && <label className="http-label">文件夹名称<input className="input" autoFocus maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>}
        <FolderSelect paths={paths} value={destination} onChange={setDestination} label={create?'上级文件夹':'目标文件夹'}/>
      </div>{error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
  </aside>;
}
