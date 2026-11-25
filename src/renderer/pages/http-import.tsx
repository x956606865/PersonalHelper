import {bundleOpenApiFiles} from '../../contracts/http-import/openapi-bundle';
import {importRow,mergeExamples,prepareReimport,type ReimportPlan,type SourceLocation} from '../../contracts/http-import/reimport';
import {folderAuthChain,type HttpAuth} from '../../contracts/http-auth';
import {useMemo,useRef,useState} from 'react';
import type {HttpFolder,HttpRequest,SavedRequest} from '../../contracts/http-client';
import {importCurl} from '../../contracts/http-curl';
import {isCurl,previewImport} from '../../contracts/http-import';
import type {Candidate,ImportPreview} from '../../contracts/http-import/common';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import {useHttpProject} from './http-project-context';
import {FolderSelect} from './http-library';

export function HttpImportDialog({projectAuth,folders,paths,folderCreated,saved,open,close,done}:{
  projectAuth?:HttpAuth;folders:HttpFolder[];paths:Map<string,string>;folderCreated:(folder:HttpFolder)=>void;saved:(entry:SavedRequest)=>void;
  open:(request:HttpRequest)=>void;close:()=>void;done:(count:number)=>void;
}){
  const {client}=useHttpProject();
  const [url,setUrl]=useState(''),[urlMode,setUrlMode]=useState(false);
  const [source,setSource]=useState(''),[preview,setPreview]=useState<ImportPreview>();
  const [selection,select]=useState(new Set<string>()),[written,setWritten]=useState(new Set<string>());
  const [destination,target]=useState(''),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  const [plan,setPlan]=useState<ReimportPlan>();
  const [sourceId,setSourceId]=useState('');
  const [location,setLocation]=useState<SourceLocation>();
  const [links,setLinks]=useState(new Map<string,string>());
  const matches=useMemo(()=>new Map(plan && preview?preview.items.map(item=>[item.id,importRow(plan,sourceId,item,links.get(item.id))]):[]),[plan,sourceId,preview,links]);
  const eligible=preview?.items.filter(item=>matches.get(item.id)?.action!=='跳过')??[];
  function chooseDocument(next:ImportPreview,prepared:ReimportPlan|undefined,id:string){
    setSourceId(id);setLinks(new Map());
    target(prepared?.documents.get(id)?.destinationId??'');
    select(new Set(next.items.filter(item=>!prepared || importRow(prepared,id,item).action!=='跳过').map(item=>item.id)));
    setWritten(new Set());
  }
  async function inspect(text:string,origin?:SourceLocation,documentUrl?:string){
    fail('');setBusy(true);
    try{
      const next=previewImport(text,documentUrl);
      const prepared=next.openApiTitle?await prepareReimport(next,await client.list(),origin):undefined;
      setPlan(prepared);setPreview(next);chooseDocument(next,prepared,prepared?.documentId??'');
    }catch(e){fail(e instanceof Error?e.message:'读取接口文件失败。');}
    finally{setBusy(false);}
  }
  async function load(files:File[]){
    if(!files.length)return;
    setBusy(true);fail('');
    try{
      const inputs=await Promise.all(files.map(async file=>({text:await file.text(),path:client.importFilePath(file)||file.name})));
      const main=inputs.length===1?inputs[0]!:bundleOpenApiFiles(inputs);
      const file=files[inputs.findIndex(input=>input.path===main.path)]!;
      const path=client.importFilePath(file);
      const origin:SourceLocation|undefined=path?{kind:'file',value:path,label:file.name}:undefined;
      setLocation(origin);setSource(main.text);await inspect(main.text,origin);
    }catch(e){fail(e instanceof Error?e.message:'无法读取所选文件。');}finally{setBusy(false);}
  }
  async function loadUrl(){
    setBusy(true);fail('');
    try{
      const doc=await client.loadImportDocument(url),address=new URL(url);
      address.hash='';
      setLocation(undefined);setSource(doc.text);
      await inspect(doc.text,{kind:'url',value:address.href,label:address.host+address.pathname},doc.url);
    }catch(e){fail(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  async function save(){
    if(!preview || busy)return;
    setBusy(true);fail('');
    const known=[...folders],finished=new Set(written);
    const planned=preview;
    const document=plan?.documents.get(sourceId);
    const originalDestination=document?document.destinationId:destination||undefined;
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
        const match=matches.get(item.id);
        if(match?.action==='跳过')continue;
        const previous=match?.previous;
        const importedAuth=previous?.reference?.security.find(option=>option.auth)?.auth;
        const keepAuth=previous && JSON.stringify(previous.auth)!==JSON.stringify(importedAuth);
        if(previous && match?.sameRequest){
          const entry={...previous,reference:item.reference,auth:keepAuth?previous.auth:item.auth,bodyDefinition:item.bodyDefinition,parameters:item.parameters};
          await client.save(entry);saved(entry);finished.add(item.id);continue;
        }
        const folderId=previous?previous.folderId:await ensurePath(item.groups);
        const inherited=folderAuthChain(folderId,new Map(known.map(f=>[f.id,f])))[0]?.auth??projectAuth;
        const auth=item.auth??(JSON.stringify(inherited)!==JSON.stringify(item.inheritedAuth)?item.inheritedAuth:undefined);
        const entry={id:previous?.id??item.id,name:item.name,folderId,request:item.request,reference:item.reference,bodyDefinition:item.bodyDefinition,parameters:item.parameters,openApi:match?{...match.source,destinationId:originalDestination}:undefined,
          examples:match?mergeExamples(previous?.examples,item.examples):item.examples,auth:keepAuth?previous.auth:auth,paused:item.paused};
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
      <button className="btn btn-primary" disabled={busy || !(urlMode?url:source).trim()} onClick={()=>urlMode?void loadUrl():void inspect(source,location)}>{urlMode?'读取并预览':'预览'}</button></>}
  </>}>
    {!preview?<div className="http-import-source">
      <div className="http-tabs http-import-modes">{[false,true].map(remote=><button key={String(remote)} disabled={busy} aria-pressed={urlMode===remote} onClick={()=>{setUrlMode(remote);fail('');}}>{remote?'文档 URL':'文件或文本'}</button>)}</div>
      {urlMode?<label className="http-label">文档地址<input className="input" type="url" value={url} disabled={busy} placeholder="https://example.com/openapi.json" onChange={e=>setUrl(e.target.value)}/></label>:<>
      <button className="btn btn-secondary" title="可同时选择 OpenAPI 主文档和引用文件" disabled={busy} onClick={()=>file.current?.click()}><Icon name="folder" size={14}/>选择文件</button>
      <input ref={file} hidden aria-label="接口文件" type="file" multiple onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';void load(files);}}/>
      <label className="http-label">或粘贴内容<textarea aria-label="导入内容" className="input http-code" spellCheck={false}
        placeholder="OpenAPI / Swagger、Postman、Apifox、Insomnia、HAR、YApi、.http 或 cURL" disabled={busy} value={source} onChange={e=>{setLocation(undefined);setSource(e.target.value);fail('');}}/></label></>}
    </div>:<div className="http-import-preview">
      <div className="http-import-summary"><strong>{preview.format}</strong><span>{preview.items.length} 条可导入请求{preview.emptyFolders.length>0 && ' · '+preview.emptyFolders.length+' 个空文件夹'}</span></div>
      <div className="http-import-destination">{plan && <label className="http-label">来源文档<select className="input" value={sourceId} disabled={busy || written.size>0}
        onChange={e=>chooseDocument(preview,plan,e.target.value)}>
        {!plan.documents.has(plan.documentId) && <option value={plan.documentId}>新文档 · {plan.label}</option>}
        {[...plan.documents].map(([id,doc])=><option key={id} value={id}>{doc.label}{[...plan.documents.values()].filter(other=>other.label===doc.label).length>1?' · '+id.slice(0,8):''}</option>)}
      </select></label>}
      <fieldset disabled={busy}><FolderSelect paths={paths} value={destination} onChange={target} label="导入到文件夹"/></fieldset></div>
      {preview.warnings.size>0 && <details><summary>{preview.warnings.size} 项导入提示</summary><ul>{[...preview.warnings].map(w=><li key={w}>{w}</li>)}</ul></details>}
      {preview.items.length>0 && <label className="http-import-all"><input type="checkbox" disabled={busy || !eligible.length || written.size===eligible.length} checked={selection.size>0 && selection.size+written.size===eligible.length}
        ref={input=>{if(input)input.indeterminate=selection.size>0 && selection.size+written.size<eligible.length;}}
        onChange={e=>select(e.target.checked?new Set(eligible.filter(x=>!written.has(x.id)).map(x=>x.id)):new Set())}/>全选</label>}
      <div className="http-import-list">{[...sections].map(([key,items])=><section key={key}>
        {items[0]!.groups.length>0 && <h3>{items[0]!.groups.join(' / ')}</h3>}
        {items.map(item=><div key={item.id}><label><input type="checkbox" aria-label={item.name} disabled={busy || written.has(item.id) || matches.get(item.id)?.action==='跳过'} checked={selection.has(item.id) || written.has(item.id)}
          onChange={e=>{const next=new Set(selection);if(e.target.checked)next.add(item.id);else next.delete(item.id);select(next);}}/>
          <b className="http-method" data-method={item.request.method}>{item.request.method}</b><span>{item.name}{!!item.examples?.length && <small> · {item.examples.length} 个示例</small>}<code>{item.openApiPath??item.request.url.split(/[?#]/,1)[0]}</code></span>
          {plan && <small className="http-import-action">{selection.has(item.id) || written.has(item.id)?matches.get(item.id)?.action:'跳过'}</small>}</label>
          {!!matches.get(item.id)?.candidates.length && <select className="input http-import-link" aria-label={'关联已有请求 · '+item.name}
            disabled={busy || written.has(item.id)} value={links.get(item.id)??''}
            onChange={e=>setLinks(new Map(links).set(item.id,e.target.value))}>
            <option value="">新增独立请求</option>
            {matches.get(item.id)!.candidates.map(entry=><option key={entry.id} value={entry.id}
              disabled={[...links].some(([other,id])=>other!==item.id && id===entry.id)}>
              更新 · {paths.get(entry.folderId??'')??'根目录'} / {entry.name}</option>)}
          </select>}</div>)}
      </section>)}</div>
    </div>}
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
