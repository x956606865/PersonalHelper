import {folderAuthChain} from '../../contracts/http-auth';
import {useRef,useState} from 'react';
import type {HttpFolder,HttpRequest,SavedRequest} from '../../contracts/http-client';
import {importCurl} from '../../contracts/http-curl';
import {isCurl,previewImport} from '../../contracts/http-import';
import type {Candidate,ImportPreview} from '../../contracts/http-import/common';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import {useHttpProject} from './http-project-context';
import {FolderSelect} from './http-library';

export function HttpImportDialog({folders,paths,folderCreated,saved,open,close,done}:{
  folders:HttpFolder[];paths:Map<string,string>;folderCreated:(folder:HttpFolder)=>void;saved:(entry:SavedRequest)=>void;
  open:(request:HttpRequest)=>void;close:()=>void;done:(count:number)=>void;
}){
  const {client}=useHttpProject();
  const [url,setUrl]=useState(''),[urlMode,setUrlMode]=useState(false);
  const [source,setSource]=useState(''),[preview,setPreview]=useState<ImportPreview>();
  const [selection,select]=useState(new Set<string>()),[written,setWritten]=useState(new Set<string>());
  const [destination,target]=useState(''),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  function inspect(text:string,documentUrl?:string){
    fail('');
    try{
      const next=previewImport(text,documentUrl);
      setPreview(next);select(new Set(next.items.map(item=>item.id)));setWritten(new Set());
    }catch(e){fail(e instanceof Error?e.message:'读取接口文件失败。');}
  }
  async function load(input:File){
    setBusy(true);fail('');
    try{const text=await input.text();setSource(text);inspect(text);}
    catch{fail('无法读取所选文件。');}finally{setBusy(false);}
  }
  async function loadUrl(){
    setBusy(true);fail('');
    try{const doc=await client.loadImportDocument(url);setSource(doc.text);inspect(doc.text,doc.url);}
    catch(e){fail(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  async function save(){
    if(!preview || busy)return;
    setBusy(true);fail('');
    const known=[...folders],finished=new Set(written);
    const planned=preview;
    async function ensurePath(groups:string[]){
      let parent=destination||null;
      const path:string[]=[];
      for(const name of groups){
        path.push(name);
        let folder=known.find(f=>f.parentId===parent && f.name===name);
        if(!folder){
          folder=await client.createFolder(parent,name);
          const auth=planned.folderAuth.get(JSON.stringify(path));
          if(auth)folder=await client.updateFolder(folder.id,{auth});
          known.push(folder);folderCreated(folder);
        }
        parent=folder.id;
      }
      return parent??undefined;
    }
    try{
      if(selection.size+written.size===preview.items.length)for(const path of preview.emptyFolders)await ensurePath(path);
      for(const item of preview.items){
        if(!selection.has(item.id) || finished.has(item.id))continue;
        const folderId=await ensurePath(item.groups);
        const inherited=folderAuthChain(folderId,new Map(known.map(f=>[f.id,f])))[0]?.auth;
        const auth=item.auth??(JSON.stringify(inherited)!==JSON.stringify(item.inheritedAuth)?item.inheritedAuth:undefined);
        const entry={id:item.id,name:item.name,folderId,request:item.request,examples:item.examples,auth,paused:item.paused};
        await client.save(entry);saved(entry);finished.add(item.id);
      }
      done(finished.size);
    }catch(e){
      setWritten(finished);select(new Set([...selection].filter(id=>!finished.has(id))));
      fail('已导入 '+finished.size+' 条。'+String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));
    }finally{setBusy(false);}
  }
  const sections=new Map<string,Candidate[]>();
  for(const item of preview?.items??[]){
    const group=JSON.stringify(item.groups);
    const list=sections.get(group)??[];list.push(item);sections.set(group,list);
  }
  return <Dialog wide title="导入请求" closeLabel="关闭" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    {preview?<><button className="btn btn-secondary" disabled={busy} onClick={()=>{setPreview(undefined);fail('');}}>返回</button>
      <button className="btn btn-primary" disabled={busy || (!selection.size && (preview.items.length>0 || !preview.emptyFolders.length))} onClick={()=>void save()}>{busy?'正在导入…':(preview.items.length?'导入 '+selection.size+' 条请求':'导入文件夹')}</button></>:<>
      {!urlMode && isCurl(source) && <button className="btn btn-secondary" onClick={()=>{try{open(importCurl(source));close();}catch(e){fail(String(e));}}}>填入请求</button>}
      <button className="btn btn-primary" disabled={busy || !(urlMode?url:source).trim()} onClick={()=>urlMode?void loadUrl():inspect(source)}>{urlMode?'读取并预览':'预览'}</button></>}
  </>}>
    {!preview?<div className="http-import-source">
      <div className="http-tabs http-import-modes">{[false,true].map(remote=><button key={String(remote)} disabled={busy} aria-pressed={urlMode===remote} onClick={()=>{setUrlMode(remote);fail('');}}>{remote?'文档 URL':'文件或文本'}</button>)}</div>
      {urlMode?<label className="http-label">文档地址<input className="input" type="url" value={url} disabled={busy} placeholder="https://example.com/openapi.json" onChange={e=>setUrl(e.target.value)}/></label>:<>
      <button className="btn btn-secondary" disabled={busy} onClick={()=>file.current?.click()}><Icon name="folder" size={14}/>选择文件</button>
      <input ref={file} hidden aria-label="接口文件" type="file" onChange={e=>{const item=e.target.files?.[0];e.target.value='';if(item)void load(item);}}/>
      <label className="http-label">或粘贴内容<textarea aria-label="导入内容" className="input http-code" spellCheck={false}
        placeholder="OpenAPI / Swagger、Postman、Apifox、Insomnia、HAR、YApi、.http 或 cURL" disabled={busy} value={source} onChange={e=>{setSource(e.target.value);fail('');}}/></label></>}
    </div>:<div className="http-import-preview">
      <div className="http-import-summary"><strong>{preview.format}</strong><span>{preview.items.length} 条可导入请求{preview.emptyFolders.length>0 && ' · '+preview.emptyFolders.length+' 个空文件夹'}</span></div>
      <fieldset disabled={busy}><FolderSelect paths={paths} value={destination} onChange={target} label="导入到文件夹"/></fieldset>
      {preview.warnings.size>0 && <details><summary>{preview.warnings.size} 项导入提示</summary><ul>{[...preview.warnings].map(w=><li key={w}>{w}</li>)}</ul></details>}
      {preview.items.length>0 && <label className="http-import-all"><input type="checkbox" disabled={busy} checked={selection.size>0 && selection.size+written.size===preview.items.length}
        ref={input=>{if(input)input.indeterminate=selection.size>0 && selection.size+written.size<preview.items.length;}}
        onChange={e=>select(e.target.checked?new Set(preview.items.filter(x=>!written.has(x.id)).map(x=>x.id)):new Set())}/>全选</label>}
      <div className="http-import-list">{[...sections].map(([key,items])=><section key={key}>
        {items[0]!.groups.length>0 && <h3>{items[0]!.groups.join(' / ')}</h3>}
        {items.map(item=><label key={item.id}><input type="checkbox" aria-label={item.name} disabled={busy || written.has(item.id)} checked={selection.has(item.id) || written.has(item.id)}
          onChange={e=>{const next=new Set(selection);if(e.target.checked)next.add(item.id);else next.delete(item.id);select(next);}}/>
          <b className="http-method">{item.request.method}</b><span>{item.name}{!!item.examples?.length && <small> · {item.examples.length} 个示例</small>}<code>{item.request.url.split(/[?#]/,1)[0]}</code></span></label>)}
      </section>)}</div>
    </div>}
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
