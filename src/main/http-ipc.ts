import {apiDefinition,apiRouteSchema,requestRoute,checkRouteChange} from '../contracts/project-knowledge-apis';
import {z} from 'zod';
import {currentDefinition,linkedProjectApis,restoreApiVersion,saveVersionedRequest,type KnowledgeHttpAccess} from './project-knowledge-apis';
import {browserLoginContext} from '../contracts/http-oauth';
import {browserSession,browserSessionKey,clearBrowserSessions,loginInBrowser} from './http-browser-login';
import {clearClientTokens} from './http-oauth';
import {postmanEnvironment} from '../contracts/http-postman-environment';
import {exportOpenApi} from '../contracts/http-import/openapi-export';
import {exportPostmanFolder} from '../contracts/http-postman-export';
import {writeJsonFile} from './json-file';
import {copyableCurl} from '../contracts/http-copy-curl';
import {HttpCookies} from './http-cookies';
import {insideFolder,libraryDeletion,requestName,cookieKey,editableCookie,httpRequest,curlDraft,savedRequest,type HttpFolder,type SavedRequest} from '../contracts/http-client';
import {resolveHttpDraft,httpEnvironment,variableKey} from '../contracts/http-environment';
import {sendContext} from '../contracts/http-history';
import {loadImportDocument} from './http-import-document';
import {HttpDraftStore} from './http-workspace';
import {HttpFolders} from './http-folders';
import {httpUploads,listRequests,getSavedRequest,deleteHttpEntry,sendRequest,listEnvironments,markEnvironmentSecrets,saveEnvironment} from './http-client';
import {HttpWebSockets} from './http-websocket';
import {HttpHistory} from './http-history';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {mkdir,readFile} from 'node:fs/promises';
import {ipcMain,dialog,clipboard,shell,type BrowserWindow,type IpcMainInvokeEvent} from 'electron';
import {defaultHttpProjectId} from '../contracts/http-project';
import {taskIdSchema} from '../contracts/result';

async function exportJsonFile(window:BrowserWindow,name:string,kind:'环境'|'Collection'|'OpenAPI',suffix:string,content:unknown){
  const filename=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+/,'')||kind;
  const picked=await dialog.showSaveDialog(window,{title:kind==='OpenAPI'?'导出 OpenAPI 文档':kind==='Collection'?'导出 Postman Collection v2.1':'导出 Postman 环境',defaultPath:filename+suffix,
    filters:[{name:kind==='OpenAPI'?'OpenAPI':'Postman '+kind,extensions:['json']}],properties:['showOverwriteConfirmation','createDirectory']});
  if(picked.canceled || !picked.filePath)return false;
  await writeJsonFile(picked.filePath,content);
  return true;
}

function projectStores(root:string,id:string){
  const cookies=new HttpCookies(path.join(root,'http-cookies.sqlite'));
  return {
    environmentWrite:Promise.resolve(),id,requests:path.join(root,'http-requests'),environments:path.join(root,'http-environments'),
    drafts:new HttpDraftStore(path.join(root,'http-workspace.sqlite')),
    folders:new HttpFolders(path.join(root,'http-folders.sqlite')),
    cookies,
    history:new HttpHistory(path.join(root,'http-history.sqlite')),
    logins:new Map<string,{environment:string;controller:AbortController}>(),sockets:new HttpWebSockets(id,cookies),transfers:new Map<string,{controller:AbortController;requestId:string}>(),
  };
}
type Stores=ReturnType<typeof projectStores>;

export function registerHttpIpc(userData:string,verify:(e:IpcMainInvokeEvent,args:unknown[],count:number)=>BrowserWindow,checkProject:(id:string)=>Promise<void>,changed:(projectId:string,linksOnly?:boolean)=>void=()=>{},documentExists:(projectId:string,documentId:string)=>Promise<boolean>=async()=>false):KnowledgeHttpAccess{
  const opened=new Map<string,Promise<Stores>>();
  const deletions=new WeakMap<BrowserWindow,Map<string,{projectId:string;folders:HttpFolder[];entries:SavedRequest[]}>>();
  async function open(id:string){
    await checkProject(id);
    const root=id===defaultHttpProjectId?userData:path.join(userData,'http-projects',id);
    await mkdir(root,{recursive:true,mode:0o700});
    return projectStores(root,id);
  }
  function projectStore(id:string) {
    taskIdSchema.parse(id);
    let store=opened.get(id);
    if(!store){
      store=open(id).catch(error=>{opened.delete(id);throw error;});
      opened.set(id,store);
    }
    return store;
  }
  // MCP updates and UI saves share one read/modify/write boundary per project's request library.
  const queues=new Map<string,Promise<void>>();
  async function write<T>(id:string,run:(store:Stores)=>Promise<T>|T) {
    const store=await projectStore(id);
    const result=(queues.get(id)??Promise.resolve()).then(()=>run(store));
    const tail=result.then(()=>{},()=>{});
    queues.set(id,tail);
    try{return await result;}finally{if(queues.get(id)===tail)queues.delete(id);}
  }
  const libraryMutations=new Set(['save','delete-request','rename-request','move-request','create-folder','update-folder','copy-folder','delete-library-items','undo-library-deletion','save-project-policy','save-project-query']);
  const linkNotifications=new Map<string,ReturnType<typeof setTimeout>>();
  function notifyDocumentLinks(id:string){
    // One refresh after a batch of imported requests has settled.
    clearTimeout(linkNotifications.get(id));
    linkNotifications.set(id,setTimeout(()=>{linkNotifications.delete(id);changed(id,true);},100));
  }
  function handle(channel:string,count:number,run:(stores:Stores,window:BrowserWindow,...args:unknown[])=>unknown){
    ipcMain.handle('http:'+channel,async(event,...args)=>{
      const window=verify(event,args,count+1);
      const id=taskIdSchema.parse(args.shift());
      if(libraryMutations.has(channel)){
        const result=await write(id,store=>run(store,window,...args));
        if(channel!=='create-folder' && channel!=='save-project-policy' && channel!=='save-project-query')notifyDocumentLinks(id);
        return result;
      }
      return run(await projectStore(id),window,...args);
    });
  }
  const versionNumber=z.number().int().positive();
  // History reads reconcile two storage formats, so run them behind the same write queue as saves.
  handle('api-versions',2,(s,_,rawId,before)=>write(s.id,async store=>{
    const id=taskIdSchema.parse(rawId);
    const {current,currentVersion}=await currentDefinition(store,id);
    return {current,currentVersion,items:store.folders.versions.list(id,versionNumber.optional().parse(before))};
  }));
  handle('api-version',2,(s,_,rawId,input)=>write(s.id,async store=>{
    const id=taskIdSchema.parse(rawId);
    await currentDefinition(store,id);
    return store.folders.versions.read(id,versionNumber.parse(input));
  }));
  handle('restore-api-version',3,(s,_,rawId,target,expected)=>write(s.id,async store=>{
    await restoreApiVersion(store,taskIdSchema.parse(rawId),versionNumber.parse(target),versionNumber.parse(expected),id=>documentExists(s.id,id));
    changed(s.id);
  }));
  handle('linked-apis',1,(store,_,id)=>linkedProjectApis(store,taskIdSchema.parse(id)));
  handle('browser-login',2,async(s,window,action,input)=>{
    const context=browserLoginContext.parse(input),key=browserSessionKey(s.id,context);
    const sender=window.webContents,pending=sender.id+':'+key;
    if(action==='status'){const session=browserSession(key);return session?{expiresAt:session.expiresAt}:null;}
    if(action==='cancel'){s.logins.get(pending)?.controller.abort();return null;}
    if(action!=='start' || s.logins.has(pending))throw new Error('无法开始新的登录。');
    const controller=new AbortController(),cancel=()=>controller.abort();
    s.logins.set(pending,{environment:context.environment,controller});sender.once('destroyed',cancel);
    try{
      const status=await loginInBrowser(s.id,context,url=>shell.openExternal(url),AbortSignal.any([controller.signal,AbortSignal.timeout(300000)]));
      if(!window.isDestroyed())window.focus();
      return status;
    }catch(e){
      if(controller.signal.aborted)return null;
      if(e instanceof Error && e.name==='TimeoutError')throw new Error('登录等待超时，请重试。');
      throw e;
    }finally{sender.off('destroyed',cancel);s.logins.delete(pending);}
  });
  function updateEnvironment(s:Stores,write:()=>Promise<void>){
    const result=s.environmentWrite.then(write);
    s.environmentWrite=result.catch(()=>{});
    return result;
  }
  handle('environments',0,s=>listEnvironments(s.environments));
  handle('save-environment',1,(s,_,entry)=>updateEnvironment(s,()=>saveEnvironment(s.environments,entry)));
  handle('mark-environment-secrets',2,(s,_,id,keys)=>updateEnvironment(s,()=>markEnvironmentSecrets(
    s.environments,httpEnvironment.shape.id.parse(id),variableKey.array().max(128).parse(keys))));
  handle('delete-environment',1,async(s,_,input)=>{
    const id=httpEnvironment.shape.id.parse(input);
    await updateEnvironment(s,()=>deleteHttpEntry(s.environments,id));
    for(const login of s.logins.values())if(login.environment===id)login.controller.abort();
    clearBrowserSessions(s.id,id);
    clearClientTokens(s.id+':'+id);
    s.cookies.clearEnvironment(id);
  });
  handle('list',0,s=>listRequests(s.requests));
  handle('library-files',0,async s=>{
    const unreadable:string[]=[];
    const [requests,environments]=await Promise.all([listRequests(s.requests,unreadable),listEnvironments(s.environments,unreadable)]);
    return {requests,environments,unreadable:unreadable.sort()};
  });
  handle('read-workspace',0,s=>s.drafts.read());
  handle('write-workspace',1,(s,_,edit)=>s.drafts.write(edit));
  handle('export-environment',2,(_,window,input,keys)=>{
    const env=httpEnvironment.parse(input);
    return exportJsonFile(window,env.name,'环境','.postman_environment.json',postmanEnvironment(env,new Set(variableKey.array().max(128).parse(keys))));
  });
  handle('export-openapi',1,async(s,window,input)=>{
    const result=exportOpenApi(await listRequests(s.requests),taskIdSchema.parse(input));
    const written=await exportJsonFile(window,result.name,'OpenAPI','.openapi.json',result.content);
    return written?result.count:0;
  });
  handle('export-folder',1,async(s,window,input)=>{
    const id=s.folders.destination(input);
    if(!id)throw new Error('请选择要导出的文件夹。');
    const [entries,envs]=await Promise.all([listRequests(s.requests),listEnvironments(s.environments)]);
    const result=exportPostmanFolder(id,s.folders.list(),entries,envs,s.folders.projectQuery(),s.folders.projectPolicy());
    const written=await exportJsonFile(window,result.name,'Collection','.postman_collection.json',result.collection);
    return written?{count:result.count,skipped:result.skipped}:null;
  });
  handle('load-import-document',1,(_,__,url)=>loadImportDocument(url));
  handle('project-policy',0,s=>s.folders.projectPolicy());
  handle('save-project-policy',1,(s,_,change)=>s.folders.saveProjectPolicy(change));
  handle('project-query',0,s=>s.folders.projectQuery());
  handle('save-project-query',1,(s,_,rows)=>s.folders.saveProjectQuery(rows));
  handle('folders',0,s=>s.folders.list());
  handle('create-folder',2,(s,_,parent,name)=>s.folders.create(parent,name));
  handle('copy-folder',2,async(s,_,id,input)=>{
    const name=requestName.parse(input),saved=await listRequests(s.requests);
    const {folders,ids}=s.folders.copyTree(id,name);
    const entries:typeof saved=[];
    try{
      for(const entry of saved){
        const folderId=entry.folderId && ids[entry.folderId];
        if(!folderId)continue;
        const copy={...entry,id:randomUUID(),folderId};
        if(copy.kind!=='websocket'){
          delete copy.openApi;
          copy.examples=copy.examples?.map(({importKey,...example})=>({...example,id:randomUUID()}));
        }
        await saveVersionedRequest(s,copy,undefined,'desktop');
        entries.push(copy);ids[entry.id]=copy.id;
      }
    }catch(error){
      for(const entry of entries)await deleteHttpEntry(s.requests,entry.id);
      s.folders.deleteConfirmedTree(folders[0]!.id,new Set(folders.map(folder=>folder.id)));
      throw error;
    }
    return {folders,entries,ids};
  });
  handle('update-folder',2,async(s,_,id,change)=>{
    if(!change || typeof change!=='object' || !('name' in change || 'parentId' in change))return s.folders.update(id,change);
    const folderId=taskIdSchema.parse(id),oldFolders=s.folders.list();
    const parents=new Map(oldFolders.map(f=>[f.id,f.parentId]));
    const before=new Map(oldFolders.map(f=>[f.id,f]));
    const entries=(await listRequests(s.requests,[])).filter(e=>e.folderId && insideFolder(e.folderId,folderId,parents));
    return s.folders.versions.atomic(()=>{
      const updated=s.folders.update(folderId,change);
      const after=new Map(s.folders.list().map(f=>[f.id,f]));
      for(const entry of entries)if(entry.kind!=='websocket') {
        const next=apiDefinition(entry,after);
        if(s.folders.versions.stage(apiDefinition(entry,before),next,'desktop'))s.folders.versions.sync(entry.id,next);
      }
      return updated;
    });
  });
  handle('delete-library-items',1,async(s,window,input)=>{
    const {requestIds,tree}=libraryDeletion.parse(input),ids=new Set(requestIds);
    const confirmed=new Set(tree?.folderIds);
    let foldersToRemove:HttpFolder[]=[],entries:SavedRequest[];
    if(tree){
      const requests=await listRequests(s.requests);
      const folders=s.folders.list(),parents=new Map(folders.map(f=>[f.id,f.parentId]));
      const subtree=folders.filter(f=>insideFolder(f.id,tree.root,parents));
      const members=requests.filter(r=>r.folderId && confirmed.has(r.folderId));
      if(!subtree.length || subtree.length!==confirmed.size || subtree.some(f=>!confirmed.has(f.id))
          || members.length!==ids.size || members.some(r=>!ids.has(r.id)))
        throw new Error('文件夹内容已变化，请重新核对后删除。');
      entries=members;
    }else entries=await Promise.all([...ids].map(async id=>
      savedRequest.parse(JSON.parse(await readFile(path.join(s.requests,id+'.json'),'utf8')))));
    if([...s.transfers.values()].some(t=>ids.has(t.requestId)) || s.sockets.usesRequests(ids))
      throw new Error('请先结束选中的请求或 WebSocket 连接。');
    const removed:string[]=[];
    let error:string|undefined;
    try{
      for(const id of ids){await deleteHttpEntry(s.requests,id);removed.push(id);}
      if(tree){
        if((await listRequests(s.requests)).some(r=>r.folderId && confirmed.has(r.folderId)))
          throw new Error('文件夹中仍有请求，请重新核对。');
        foldersToRemove=s.folders.deleteConfirmedTree(tree.root,confirmed);
      }
    }catch{
      error='删除未完成，请核对剩余项目后重试。';
    }
    if(!removed.length && !foldersToRemove.length)return {removed,error};
    const done=new Set(removed),undoId=randomUUID();
    const pending=deletions.get(window)??new Map();
    pending.set(undoId,{projectId:s.id,folders:foldersToRemove,entries:entries.filter(entry=>done.has(entry.id))});
    // ToastHost keeps at most four actions visible in this window.
    if(pending.size>4)pending.delete(pending.keys().next().value!);
    deletions.set(window,pending);
    return {removed,error,undoId};
  });
  handle('undo-library-deletion',1,async(s,window,input)=>{
    const id=taskIdSchema.parse(input),pending=deletions.get(window),batch=pending?.get(id);
    if(!pending || !batch || batch.projectId!==s.id)throw new Error('这次删除已无法撤销。');
    pending.delete(id);
    const written:string[]=[];
    try{
      for(const entry of batch.entries){
        await writeJsonFile(path.join(s.requests,entry.id+'.json'),entry,true);
        written.push(entry.id);
      }
      s.folders.restoreDeleted(batch.folders,new Set(batch.entries.flatMap(entry=>entry.folderId?[entry.folderId]:[])));
    }catch(error){
      await Promise.all(written.map(id=>deleteHttpEntry(s.requests,id)));
      pending.set(id,batch);
      const code=(error as NodeJS.ErrnoException).code;
      if(code==='EEXIST' || code==='SQLITE_CONSTRAINT_UNIQUE' || code==='SQLITE_CONSTRAINT_PRIMARYKEY')
        throw new Error('原位置已被占用，请处理冲突后再撤销。');
      if(code==='SQLITE_CONSTRAINT_FOREIGNKEY')throw new Error('原来的上级文件夹已被删除，请先恢复上级文件夹。');
      throw error;
    }
    return {folders:batch.folders,entries:batch.entries};
  });
  handle('delete-request',1,(s,_,id)=>deleteHttpEntry(s.requests,id));
  async function updateMetadata(store:Stores,id:unknown,change:{name:string}|{folderId:string|undefined}){
    const old=await getSavedRequest(store.requests,taskIdSchema.parse(id));
    if(!old)throw new Error('请求不存在。');
    const entry={...old,...change};
    await saveVersionedRequest(store,entry,old,'desktop');
    return entry;
  }
  handle('rename-request',2,(s,_,id,name)=>updateMetadata(s,id,{name:requestName.parse(name)}));
  handle('move-request',2,(s,_,id,folder)=>updateMetadata(s,id,{folderId:s.folders.destination(folder)}));
  const guardedRequest=z.strictObject({entry:savedRequest,baseRoute:apiRouteSchema});
  handle('save',1,async(s,_,input)=>{
    const guarded=input && typeof input==='object' && 'baseRoute' in input?guardedRequest.parse(input):undefined;
    const entry=guarded?.entry ?? savedRequest.parse(input);
    s.folders.destination(entry.folderId);
    // Definition notes are maintained independently of request editor drafts and OpenAPI imports.
    const prior=await getSavedRequest(s.requests,entry.id);
    if(prior && prior.kind!=='websocket' && entry.kind!=='websocket'){
      if(guarded)checkRouteChange(guarded.baseRoute,requestRoute(prior.request),requestRoute(entry.request));
      entry.knowledge=prior.knowledge;
    }
    await saveVersionedRequest(s,entry,prior,'desktop');
  });
  const cookieEnvironment=httpEnvironment.shape.id.nullable();
  handle('preview-cookies',2,(s,_,env,input)=>{
    const address=httpRequest.shape.url.parse(input);
    const url=new URL(address);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password)throw new Error('无效的请求地址。');
    return !!s.cookies.header(cookieEnvironment.parse(env)??'',{url:url.href,headers:[]});
  });
  handle('cookies',1,(s,_,env)=>s.cookies.list(cookieEnvironment.parse(env)??''));
  handle('save-cookie',3,(s,_,env,input,original)=>{
    const cookie=editableCookie.safeParse(input);
    if(!cookie.success)throw new Error(cookie.error.issues[0]?.message??'请检查 Cookie 字段。');
    return s.cookies.save(cookieEnvironment.parse(env)??'',cookie.data,cookieKey.nullable().parse(original));
  });
  handle('remove-cookie',2,(s,_,env,key)=>s.cookies.remove(cookieEnvironment.parse(env)??'',cookieKey.parse(key)));
  handle('history',1,(s,_,filter)=>s.history.list(filter));
  handle('history-detail',1,(s,_,id)=>{
    const detail=s.history.detail(id);
    return {...detail,needsCookie:detail.sentRequest && s.cookies.needsCookieForDraft(detail.sentRequest)};
  });
  handle('copy-response-text',1,async(_,__,text)=>{
    if(typeof text!=='string' || text.length>2*1024*1024)throw new Error('无法复制响应字段。');
    await clipboard.writeText(text);
  });
  handle('copy-curl',3,async(s,_,input,environment,uploads)=>{
    const draft=curlDraft.parse(input),env=httpEnvironment.optional().parse(environment);
    const resolved=resolveHttpDraft(draft,env);
    const hasCookie=!!resolved.target && !!s.cookies.header(env?.id??'',resolved.request);
    const {command,variables,minimumVersion}=copyableCurl(draft,env,httpUploads.parse(uploads),hasCookie);
    await clipboard.writeText(command);
    return {variables,minimumVersion};
  });
  handle('socket',1,(s,window,action)=>s.sockets.handle(window.webContents,action));
  handle('cancel',1,(s,window,id)=>{
    if(typeof id==='string')s.transfers.get(window.webContents.id+':'+id)?.controller.abort();
  });
  handle('send',3,async(s,window,input,settings,uploads)=>{
    const context=sendContext.parse(settings);
    const sender=window.webContents,key=sender.id+':'+context.sendId;
    if(s.transfers.has(key))throw new Error('请求已在发送。');
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    s.transfers.set(key,{controller,requestId:context.requestId});
    sender.once('destroyed',cancel);
    try{
      let destination:string|undefined;
      if(context.download){
        const request=httpRequest.parse(input);
        const segment=new URL(request.url).pathname.split('/').pop()??'';
        let name=segment;
        try{name=decodeURIComponent(segment);}catch{/* Keep literal percent escapes. */}
        const picked=await dialog.showSaveDialog(window,{
          title:'发送并下载',buttonLabel:'保存并发送',defaultPath:name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+/,'').trim() || '响应文件',
          properties:['showOverwriteConfirmation','createDirectory'],
        });
        if(picked.canceled || !picked.filePath || controller.signal.aborted)return null;
        destination=picked.filePath;
      }
      return await sendRequest(input,context,s.history,s.cookies,uploads,controller.signal,events=>{
        if(!sender.isDestroyed())sender.send('http:receiving:'+s.id,{sendId:context.sendId,events});
      },destination,s.id);
    }finally{
      sender.off('destroyed',cancel);
      s.transfers.delete(key);
    }
  });
  return {read:projectStore,write,changed};
}
