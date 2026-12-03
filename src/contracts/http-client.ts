import {apiKnowledgeSchema,type ApiDefinition,type ApiVersionPage} from './project-knowledge-apis';
import {queryDefaults,type QueryDefault} from './http-query-defaults';
import type {BrowserLoginContext,BrowserLoginStatus} from './http-oauth';
import {socketTemplateUrl,socketDraft,type SocketAction,type SocketUpdate} from './http-websocket';
import {bodyDefinition} from './http-body-definition';
import {z} from 'zod';
import {httpMethods,allowsHttpBody,type HttpMethod} from './http-method';
import type {HistoryFilter,HttpHistoryDetail,HttpHistoryPage,HttpResponseSize,HttpTiming,SendContext,SentRequest} from './http-history';
import {hasVariables,isEnvironmentPath,variableKey,type HttpEnvironment} from './http-environment';

import type {HttpWorkspace,WorkspaceEdit} from './http-workspace';
import {httpAuth,headerName,basicAuth,oauthAuth,pkceAuth,queryApiKey,queryName,type AuthDraft,type HttpAuth} from './http-auth';
import {multipartPart} from './http-multipart';

function validUrl(value:string){
  try{const url=new URL(value);return ['http:','https:'].includes(url.protocol) && !url.username && !url.password;}
  catch{return false;}
}
// Node timers accept at most a signed 32-bit delay in milliseconds.
export const maxTimeoutSeconds=Math.floor(0x7fffffff/1000);
export const httpTimeout=z.number().int().positive().max(maxTimeoutSeconds);
export const binaryBody=z.object({hint:z.string().max(1024).optional()});
const pausedPair=z.object({
  index:z.number().int().nonnegative(),
  pair:z.tuple([z.string().max(65536),z.string().max(65536)]),
  raw:z.string().max(32768).optional(),
});
const fields=z.object({
  binary:binaryBody.optional(),baseUrlVariable:variableKey.optional(),
  method:z.enum(httpMethods),
  credentialHeader:headerName.optional(),credentialQuery:queryName.optional(),
  followRedirects:z.boolean().optional(),
  timeoutSeconds:httpTimeout.optional(),
  pathParams:z.array(z.tuple([z.string(),z.string().max(32768)])).optional(),
  url:z.string().trim().min(1).max(32768),
  headers:z.array(z.tuple([z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),z.string().max(65536).regex(/^[^\r\n\0]*$/)])).max(256),
  multipart:z.array(multipartPart).max(256).optional(),
  body:z.string().max(2*1024*1024),
});
function requestBody(r:{method:HttpMethod;body:string;multipart?:unknown[];binary?:unknown}){
  if(r.binary || r.multipart)return allowsHttpBody(r.method) && !r.body && !(r.binary && r.multipart);
  return allowsHttpBody(r.method) || !r.body;
}
export const httpTemplate=fields.extend({pausedForm:z.array(pausedPair).optional()}).refine(requestBody,'请检查当前方法和请求体格式。').refine(r=>isEnvironmentPath(r.url) || hasVariables(r.url) || validUrl(r.url),'请填写请求 URL。');
export const curlDraft=httpTemplate.safeExtend({pkceAuth:pkceAuth.optional(),oauthAuth:oauthAuth.optional(),basicAuth:basicAuth.optional(),queryAuth:queryApiKey.optional()});
export const httpRequest=fields.extend({multipart:fields.shape.multipart.transform(parts=>parts?.filter(part=>!part.disabled))}).refine(r=>validUrl(r.url),'请填写有效的 HTTP 或 HTTPS 地址。').refine(requestBody,'请检查当前方法和请求体格式。');
export type HttpRequest=z.infer<typeof httpTemplate>;
const pausedRows=z.object({query:z.array(pausedPair),headers:z.array(pausedPair).max(256)});
export type PausedRows=z.infer<typeof pausedRows>;
export const requestExample=z.object({
  importKey:z.string().optional(),id:z.uuid(),name:z.string().trim().min(1).max(120),query:z.string(),pausedQuery:pausedRows.shape.query.optional(),pausedForm:httpTemplate.shape.pausedForm,
  pathParams:fields.shape.pathParams,body:fields.shape.body,contentType:z.string().optional(),
  multipart:fields.shape.multipart,binary:fields.shape.binary,headerOverrides:fields.shape.headers.optional(),
  source:z.object({method:fields.shape.method,url:fields.shape.url,headers:fields.shape.headers,auth:httpAuth.optional()}).optional(),
  response:z.object({status:z.number().int().optional(),statusText:z.string().optional(),headers:z.array(z.tuple([z.string(),z.string()])),body:z.string()}).optional(),
});
export type RequestExample=z.infer<typeof requestExample>;
export const folderHeaderList=fields.shape.headers.refine(rows=>new Set(rows.map(([key])=>key.toLowerCase())).size===rows.length,'公共请求头名称不能重复。');
export const headerSettings=z.object({headers:folderHeaderList,disabledHeaders:z.array(headerName).max(256).optional()}).strict();
export const authSetting=z.object({auth:httpAuth.nullable()}).strict();
const baseUrlSetting=z.object({baseUrlVariable:variableKey.nullable()}).strict();
export const projectPolicyChange=z.union([headerSettings,authSetting,baseUrlSetting]);
export type ProjectPolicy=Partial<z.infer<typeof headerSettings>> & {auth?:HttpAuth;baseUrlVariable?:string};
export type ProjectPolicyChange=z.infer<typeof projectPolicyChange>;
export interface HttpFolder extends ProjectPolicy {id:string;parentId:string|null;name:string;query?:QueryDefault[]}
export const folderChange=z.union([
  z.object({query:queryDefaults}).strict(),
  authSetting,headerSettings,baseUrlSetting,
  z.object({name:z.string().trim().min(1).max(120)}).strict(),
  z.object({parentId:z.uuid().nullable()}).strict(),
]);
export type FolderChange=z.infer<typeof folderChange>;

export function insideFolder(candidate:string|null,ancestor:string,parents:Map<string,string|null>){
  for(let current=candidate;current;current=parents.get(current)??null){
    if(current===ancestor)return true;
  }
  return false;
}

const openApiParameter=z.object({
  location:z.enum(['path','query','header','cookie','form']),name:z.string(),required:z.boolean(),type:z.string().optional(),
  mime:z.string().optional(),description:z.string().optional(),choices:z.array(z.string()).optional(),
});
export type OpenApiParameter=z.infer<typeof openApiParameter>;

const apiReference=z.object({
  purpose:z.string().max(2000).optional(),document:z.string(),servers:z.array(z.string()),security:z.array(z.object({label:z.string(),auth:httpAuth.optional()})),
});
export type ApiReference=z.infer<typeof apiReference>;

export const requestName=z.string().trim().min(1).max(120);
const libraryEntry=z.object({id:z.uuid(),folderId:z.uuid().optional(),name:requestName});
export const savedRequest=z.discriminatedUnion('kind',[
  libraryEntry.extend({kind:z.literal('http').optional(),knowledge:apiKnowledgeSchema.optional(),reference:apiReference.optional(),bodyDefinition:bodyDefinition.optional(),parameters:z.array(openApiParameter).optional(),openApi:z.object({
    documentId:z.string(),label:z.string(),destinationId:z.uuid().optional(),method:z.enum(httpMethods),path:z.string(),fingerprint:z.string(),
  }).optional(),request:httpTemplate,auth:httpAuth.optional(),paused:pausedRows.optional(),examples:z.array(requestExample).optional()}),
  libraryEntry.extend({kind:z.literal('websocket'),auth:httpAuth.optional(),request:socketDraft.refine(draft=>socketTemplateUrl(draft.url),'请填写有效的 WebSocket 地址。')}),
]);
export type SavedRequest=z.infer<typeof savedRequest>;
export interface HttpStreamEvent {receivedAt:number;name:string;data:string}
export interface HttpReceiving {sendId:string;events?:HttpStreamEvent[]}
export interface HttpHop {method:HttpMethod;url:string;status:number}
export interface HttpDuration {elapsed:number;timing:HttpTiming}
export interface HttpResponse extends HttpDuration {size:HttpResponseSize;exampleResponse?:RequestExample['response'];sentRequest?:SentRequest;hops?:HttpHop[];download?:{name:string;bytes:number};headers:[string,string][];status:number;statusText:string;body:string;truncated:boolean;historyWarning?:string}
export type HttpSendResult=HttpResponse | (HttpDuration & ({canceled:true;sentRequest?:SentRequest;historyWarning?:string} | {error:string;hops:HttpHop[];sentRequest?:SentRequest;historyWarning?:string}));
export const cookieKey=z.object({domain:z.string(),path:z.string(),name:z.string()});
export type HttpCookieKey=z.infer<typeof cookieKey>;
export const editableCookie=cookieKey.extend({
  name:z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/,'Cookie 名称需要使用有效的 HTTP 标记字符。'),
  value:z.string().regex(/^[\x20-\x3a\x3c-\x7e]*$/,'Cookie 值需要使用可打印的 ASCII 字符，且不能包含分号。'),
  domain:z.string().trim().min(1,'请填写域名。'),
  path:z.string().regex(/^\/[^;\x00-\x1f\x7f]*$/,'路径必须以 / 开头，且不能包含分号或控制字符。'),
  secure:z.boolean(),httpOnly:z.boolean(),hostOnly:z.boolean(),expires:z.number().int().nullable(),
});
export type HttpCookie=z.infer<typeof editableCookie>;
export const libraryDeletion=z.object({
  requestIds:z.array(z.uuid()),
  tree:z.object({root:z.uuid(),folderIds:z.array(z.uuid())}).optional(),
});
export type LibraryDeletion=z.infer<typeof libraryDeletion>;
export interface HttpClient {
  listApiVersions(id:string,before?:number):Promise<ApiVersionPage>;
  readApiVersion(id:string,version:number):Promise<ApiDefinition>;
  restoreApiVersion(id:string,version:number,expectedVersion:number):Promise<void>;
  linkedApis(documentId:string):Promise<ApiDefinition[]>;
  onKnowledgeChanged(listener:(linksOnly:boolean)=>void):()=>void;
  browserLogin(action:'status'|'start'|'cancel',context:BrowserLoginContext):Promise<BrowserLoginStatus|null>;
  importFilePath(file:File):string;
  socket(action:SocketAction):Promise<void>;
  onSocket(listener:(event:SocketUpdate)=>void):()=>void;
  readWorkspace():Promise<HttpWorkspace|null>;
  writeWorkspace(edit:WorkspaceEdit):Promise<void>;
  previewCookies(environment:string|null,url:string):Promise<boolean>;
  listCookies(environment:string|null):Promise<HttpCookie[]>;
  saveCookie(environment:string|null,cookie:HttpCookie,original:HttpCookieKey|null):Promise<HttpCookie[]>;
  removeCookie(environment:string|null,key:HttpCookieKey):Promise<HttpCookie[]>;
  copyResponseText(text:string):Promise<void>;
  copyCurl(draft:AuthDraft,environment:HttpEnvironment|undefined,files:File[]):Promise<{variables:string[];minimumVersion?:string}>;
  cancel(sendId:string):Promise<void>;
  onReceiving(listener:(update:HttpReceiving)=>void):()=>void;
  deleteEnvironment(id:string):Promise<void>;
  listEnvironments():Promise<HttpEnvironment[]>;
  readLibraryFiles():Promise<{requests:SavedRequest[];environments:HttpEnvironment[];unreadable:string[]}>;
  saveEnvironment(entry:HttpEnvironment):Promise<void>;
  markEnvironmentSecrets(id:string,keys:string[]):Promise<void>;
  loadImportDocument(url:string):Promise<{url:string;text:string}>;
  exportEnvironment(env:HttpEnvironment,credentialKeys:string[]):Promise<boolean>;
  exportOpenApi(id:string):Promise<number>;
  exportFolder(id:string):Promise<{count:number;skipped:number}|null>;
  projectPolicy():Promise<ProjectPolicy>;
  saveProjectPolicy(change:ProjectPolicyChange):Promise<ProjectPolicy>;
  projectQuery():Promise<QueryDefault[]>;
  saveProjectQuery(query:QueryDefault[]):Promise<QueryDefault[]>;
  listFolders():Promise<HttpFolder[]>;
  createFolder(parentId:string|null,name:string):Promise<HttpFolder>;
  copyFolder(id:string,name:string):Promise<{folders:HttpFolder[];entries:SavedRequest[];ids:Record<string,string>}>;
  updateFolder(id:string,change:FolderChange):Promise<HttpFolder>;
  deleteLibraryItems(target:LibraryDeletion):Promise<{removed:string[];undoId?:string;error?:string}>;
  undoLibraryDeletion(id:string):Promise<{folders:HttpFolder[];entries:SavedRequest[]}>;
  deleteRequest(id:string):Promise<void>;
  renameRequest(id:string,name:string):Promise<SavedRequest>;
  moveRequest(id:string,folderId:string|null):Promise<SavedRequest>;
  list():Promise<SavedRequest[]>;
  save(entry:SavedRequest,baseRoute?:import('./project-knowledge-apis').ApiRoute):Promise<void>;
  history(filter:HistoryFilter):Promise<HttpHistoryPage>;
  historyDetail(id:number):Promise<HttpHistoryDetail>;
  send(request:HttpRequest,context:SendContext,files?:File[]):Promise<HttpSendResult|null>;
}
