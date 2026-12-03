import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { savedRequest, type HttpFolder } from '../contracts/http-client';
import { apiDefinition, apiDefinitionInput, apiSearchInput, splitApiAddress, type ApiDefinition } from '../contracts/project-knowledge-apis';
import type { ProjectContentClient } from '../contracts/project-content';
import { getSavedRequest, listRequests, saveRequest } from './http-client';
import type { HttpFolders } from './http-folders';

export interface KnowledgeHttpStore {requests:string; folders:HttpFolders}
export interface KnowledgeHttpAccess {
  read(projectId:string): Promise<KnowledgeHttpStore>;
  write<T>(projectId:string, run:(store:KnowledgeHttpStore)=>Promise<T>):Promise<T>;
  changed(projectId:string):void;
}
interface ApiDependencies {http:KnowledgeHttpAccess; getDocument:ProjectContentClient['getDocument']}

function revision(def:ApiDefinition) { return createHash('sha256').update(JSON.stringify(def)).digest('hex'); }
function foldersById(store:KnowledgeHttpStore) {return new Map(store.folders.list().map(folder=>[folder.id,folder]));}

export async function linkedProjectApis(store:KnowledgeHttpStore,documentId:string) {
  const folders=foldersById(store);
  return (await listRequests(store.requests,[])).flatMap(entry=>entry.kind!=='websocket' && entry.knowledge?.documentIds.includes(documentId)
    ? [apiDefinition(entry,folders)] : []);
}

async function search(store:KnowledgeHttpStore,input:z.infer<typeof apiSearchInput>) {
  const {query='',method,path,documentId,offset,limit}=input, words=query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const folders=foldersById(store);
  const unreadable:string[]=[];
  const hits=(await listRequests(store.requests,unreadable)).flatMap(entry=>{
    if(entry.kind==='websocket' || method && method!==entry.request.method || documentId && !entry.knowledge?.documentIds.includes(documentId))return [];
    const def=apiDefinition(entry,folders);
    if(path && path!==def.path)return [];
    const title=[def.name,def.method,def.path].join(' ').toLocaleLowerCase();
    const text=[title,...def.folderPath,def.purpose,...def.constraints].join(' ').toLocaleLowerCase();
    if(!words.every(word=>text.includes(word)))return [];
    const score=words.reduce((sum,word)=>sum+(title.includes(word)?1:0),0);
    return [{score,summary:{id:def.id,name:def.name,method:def.method,path:def.path,folderPath:def.folderPath,purpose:def.purpose.slice(0,240),documentCount:def.documentIds.length}}];
  }).sort((a,b)=>b.score-a.score || a.summary.name.localeCompare(b.summary.name) || a.summary.id.localeCompare(b.summary.id));
  return {unreadableCount:unreadable.length,items:hits.slice(offset,offset+limit).map(hit=>hit.summary),total:hits.length,nextOffset:offset+limit<hits.length?offset+limit:null};
}

async function linkedDocument(projectId:string,id:string,load:ApiDependencies['getDocument']) {
  const result=await load({id,projectId});
  if(!result.ok) {
    if(result.error.code==='DOCUMENT_NOT_FOUND')return null;
    throw new Error('读取关联文档失败。');
  }
  const doc=result.value;
  if(doc.projectId!==projectId)return null;
  return {id:doc.id,title:doc.title,category:doc.category??'general',module:doc.module??'',updatedAt:doc.updatedAt,excerpt:doc.markdown.slice(0,350)};
}

function inheritedPolicy(folders:ReadonlyMap<string,HttpFolder>,folderId:string|undefined) {
  const policies=[];
  for(let folder=folderId ? folders.get(folderId) : undefined;folder;folder=folder.parentId ? folders.get(folder.parentId) : undefined) {
    const {auth,baseUrlVariable,headers,disabledHeaders,query}=folder;
    if(auth || baseUrlVariable || headers?.length || disabledHeaders?.length || query?.length)policies.push({auth,baseUrlVariable,headers,disabledHeaders,query});
  }
  return JSON.stringify(policies);
}

async function saveDefinition(projectId:string,input:z.infer<typeof apiDefinitionInput>,deps:ApiDependencies) {
  return deps.http.write(projectId,async store=>{
    const old=await getSavedRequest(store.requests,input.id);
    if(old?.kind==='websocket')throw new Error('这个 ID 已用于 WebSocket。');
    const folders=foldersById(store),current=old && apiDefinition(old,folders);
    const next:ApiDefinition={
      id:input.id,name:input.name,method:input.method,path:input.path,folderPath:input.folderPath,
      purpose:input.purpose,constraints:input.constraints??current?.constraints??[],
      examples:input.examples??current?.examples??[],documentIds:[...new Set(input.documentIds??current?.documentIds??[])],
    };
    if(current && revision(current)===revision(next))return {id:input.id,revision:revision(current),changed:false};
    if(current ? input.expectedRevision!==revision(current) : input.expectedRevision!==undefined)
      throw new Error('接口版本已变化，请先 get_project_api，再按最新版本更新。');
    if(input.documentIds) {
      for(const id of next.documentIds) if(!await linkedDocument(projectId,id,deps.getDocument))throw new Error('关联文档不存在于当前项目。');
    }
    let folderId:string|undefined;
    let missing=0;
    for(const segment of input.folderPath) {
      const found=[...folders.values()].find(folder=>folder.parentId===(folderId??null) && folder.name===segment);
      if(!found)break;
      folderId=found.id;missing++;
    }
    if(old && inheritedPolicy(folders,folderId)!==inheritedPolicy(folders,old.folderId))
      throw new Error('目标目录的继承配置不同，请在接口管理中确认移动后再更新定义。');
    if(current?.path!==next.path && next.path.includes('{{'))throw new Error('请使用 {id} 形式的路径参数，路径中不能插入环境变量。');
    const parts=splitApiAddress(old?.request.url??'/');
    const url=old && current?.path===next.path ? old.request.url : parts.prefix+next.path+parts.suffix;
    const entry=savedRequest.safeParse({...old,id:next.id,name:next.name,folderId,knowledge:{
      purpose:next.purpose,constraints:next.constraints,examples:next.examples,documentIds:next.documentIds,
    },request:{headers:[],body:'',...old?.request,method:next.method,url}});
    if(!entry.success)throw new Error('接口定义与已保存请求不兼容，请检查路径、方法和原有请求体。');
    for(const segment of input.folderPath.slice(missing))folderId=store.folders.create(folderId,segment).id;
    await saveRequest(store.requests,{...entry.data,folderId});
    deps.http.changed(projectId);
    return {id:next.id,revision:revision(next),changed:true};
  });
}

export function registerKnowledgeApis(server:McpServer, projectId:string, deps:ApiDependencies) {
  const result=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
  server.registerTool('search_project_apis',{
    description:'Search this project’s HTTP definitions by method, exact route, keywords or linked document. Return summaries before reading a specific interface.',
    inputSchema:apiSearchInput,
  },async input=>result(await search(await deps.http.read(projectId),input)));
  server.registerTool('get_project_api',{
    description:'Read the current API purpose, route, constraints, synthetic examples, and change/fix document excerpts. Read linked documents for full history.',
    inputSchema:z.strictObject({id:z.uuid()}),
  },async({id})=>{
    const store=await deps.http.read(projectId),entry=await getSavedRequest(store.requests,id);
    if(!entry || entry.kind==='websocket')throw new Error('当前项目中没有该 HTTP 接口。');
    const def=apiDefinition(entry,foldersById(store));
    const docs=await Promise.all(def.documentIds.map(docId=>linkedDocument(projectId,docId,deps.getDocument)));
    return result({...def,revision:revision(def),documents:docs.filter(doc=>doc!==null)});
  });
  server.registerTool('save_project_api',{
    description:'Create or update one saved HTTP definition. Search first. For creation reuse the same UUID when retrying; updates need the revision from get_project_api. Supply folderPath from outermost to innermost, a relative route without a query, and purpose. Constraints are current rules. Examples are synthetic documentation text only. documentIds link existing project documents (including bug fixes and change notes). Omitted lists are preserved; supplied lists replace. Never supply credentials or real customer data. This tool does not send requests.',
    inputSchema:apiDefinitionInput,
  },async input=>result(await saveDefinition(projectId,input,deps)));
}
