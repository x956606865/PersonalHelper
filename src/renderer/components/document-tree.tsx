import { useEffect, useMemo, useState, type ReactNode, type KeyboardEvent } from 'react';
import { documentCategoryLabels, type DocumentCategory, type ProjectDocumentPage, type ProjectDocumentSummary } from '../../contracts/project-content';
import { success } from '../../contracts/result';
import { api } from '../lib/bridge';
import { Icon } from './icon';

export async function listDirectoryDocuments(projectId:string, query:string, category?:DocumentCategory, module?:string){
  const items:ProjectDocumentSummary[]=[];
  let cursor:ProjectDocumentPage['nextCursor']=null;
  do {
    const page=await api.projectContent.listDocuments({projectId,query,category,module,scope:'content',limit:200,cursor});
    if(!page.ok)return page;
    items.push(...page.value.items);
    cursor=page.value.nextCursor;
  }while(cursor);
  return success(items);
}

interface Folder {
  id:string;
  label:string;
  folders:Map<string,Folder>;
  docs:ProjectDocumentSummary[];
  count:number;
}
function folder(id:string,label:string):Folder{return {id,label,folders:new Map(),docs:[],count:0};}

export function DocumentTree({docs,projects,selected,onSelect,searching}:{
  docs:readonly ProjectDocumentSummary[]; projects?:ReadonlyMap<string,string>; selected?:string;
  onSelect:(id:string)=>void; searching:boolean;
}){
  const [expanded,setExpanded]=useState(new Map<string,boolean>());
  const {root,paths}=useMemo(()=>{
    const root=folder('',''),paths=new Map<string,string[]>();
    for(const d of docs){
      const category=d.category??'general';
      const levels:[string,string][]=[];
      if(projects)levels.push([d.projectId,projects.get(d.projectId)??'项目']);
      levels.push([category,documentCategoryLabels[category]]);
      for(const part of (d.module??'').split('/').map(s=>s.trim()).filter(Boolean))levels.push([part,part]);
      let parent=root;
      const ancestors:string[]=[];
      for(const [key,label] of levels){
        let child=parent.folders.get(key);
        if(!child){child=folder(parent.id+'/'+encodeURIComponent(key),label);parent.folders.set(key,child);}
        child.count++;ancestors.push(child.id);parent=child;
      }
      parent.docs.push(d);paths.set(d.id,ancestors);
    }
    return {root,paths};
  },[docs,projects]);
  const activePath=paths.get(selected??'')??[];
  const selectedFolder=activePath.at(-1);
  useEffect(()=>{
    if(!selectedFolder || searching)return;
    setExpanded(previous=>{
      const next=new Map(previous);
      let path=selectedFolder;
      while(path){
        next.set('browse:'+path,true);
        path=path.slice(0,path.lastIndexOf('/'));
      }
      return next;
    });
  },[selected,selectedFolder,searching]);
  function keyboard(event:KeyboardEvent<HTMLUListElement>){
    const current=(event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if(!current)return;
    const nodes=Array.from(event.currentTarget.querySelectorAll('button')),index=nodes.indexOf(current);
    switch(event.key){
      case 'ArrowDown':nodes[Math.min(nodes.length-1,index+1)]?.focus();break;
      case 'ArrowUp':nodes[Math.max(0,index-1)]?.focus();break;
      case 'Home':nodes[0]?.focus();break;
      case 'End':nodes.at(-1)?.focus();break;
      case 'ArrowRight':
        if(current.ariaExpanded==='false')current.click();
        else if(current.ariaExpanded==='true')nodes[index+1]?.focus();
        break;
      case 'ArrowLeft':
        if(current.ariaExpanded==='true')current.click();
        else current.closest('ul')?.parentElement?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
        break;
      default:return;
    }
    event.preventDefault();
  }
  function children(node:Folder):ReactNode{
    return <>
      {Array.from(node.folders.values()).sort((a,b)=>a.label.localeCompare(b.label,'zh')).map(f=>{
        const expansionKey=(searching?'search:':'browse:')+f.id;
        const open=expanded.get(expansionKey)??(searching || activePath.includes(f.id) || (!selected && node.folders.size===1));
        return <li key={f.id}><button type="button" className="doc-tree-folder" aria-expanded={open} title={f.label}
          onClick={()=>setExpanded(previous=>new Map(previous).set(expansionKey,!open))}>
          <Icon name={open?'chevronDown':'chevronRight'} size={12}/><Icon name="folder" size={16}/>
          <span>{f.label}</span><small>{f.count}</small></button>
          {open && <ul>{children(f)}</ul>}</li>;
      })}
      {node.docs.map(d=><li key={d.id}><button type="button" className="doc-tree-leaf" title={d.title}
        aria-current={d.id===selected?'page':undefined} onClick={()=>onSelect(d.id)}>
        <Icon name="file" size={14}/><span>{d.title}</span></button></li>)}
    </>;
  }
  return <ul className="doc-tree" aria-label="文档目录" onKeyDown={keyboard}>{children(root)}</ul>;
}
