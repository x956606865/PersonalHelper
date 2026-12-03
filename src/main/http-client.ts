import {openHttpRoute} from './http-route';
import {browserSession,browserSessionKey} from './http-browser-login';
import {clientCredentialsToken} from './http-oauth';
import {archiveValues} from '../contracts/http-archive-values';
import {eventStreamParser} from './http-event-stream';
import {STATUS_CODES} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {operationPurpose,storedOperation} from '../contracts/http-import/openapi-operation';
import {pipeline} from 'node:stream/promises';
import {mkdir,open,readdir,readFile,rename,rm,stat} from 'node:fs/promises';
import {openAsBlob} from 'node:fs';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {allowsHttpBody} from '../contracts/http-method';
import {httpRequest,savedRequest,type HttpRequest,type HttpHop,type HttpResponse,type HttpDuration,type HttpSendResult,type HttpStreamEvent} from '../contracts/http-client';
import {z} from 'zod';
import type {SendContext} from '../contracts/http-history';
import type {HttpCookies} from './http-cookies';
import {collectCookieSecret} from './http-cookie-secrets';
import type {HttpHistory} from './http-history';
import {protectEnvironment,httpEnvironment,sensitiveKey,maskHttpText,queryCredentialForms,withoutQueryParameters} from '../contracts/http-environment';
import {writeJsonFile} from './json-file';
import {captureInitialRequest,sentRequestSnapshot,type HeaderCapture} from './http-sent-request';

async function readEntry<T>(file:string,schema:z.ZodType<T>){
  let text:string;
  try{ text=await readFile(file,'utf8'); }
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  return schema.parse(JSON.parse(text));
}

function fileProblem(file:string){return '无法读取 '+join(basename(dirname(file)),basename(file))+'，请检查原文件。';}

// After legacy operations are saved again, the normalized purpose lives on the reference itself.
const legacyPurposes=new Map<string,{digest:string;purpose:string}>();
async function readRequest(file:string){
  const entry=await readEntry(file,savedRequest);
  if(!entry || entry.kind==='websocket' || !entry.reference || entry.reference.purpose!==undefined)return entry;
  const ref=entry.reference, digest=createHash('sha256').update(ref.document).digest('hex');
  let cached=legacyPurposes.get(file);
  if(cached?.digest!==digest){
    let purpose='';
    try{purpose=operationPurpose(storedOperation(JSON.parse(ref.document)).operation);}catch{/* Older incomplete references can still be edited. */}
    cached={digest,purpose};legacyPurposes.set(file,cached);
  }
  ref.purpose=cached.purpose;
  return entry;
}

async function listEntries<T extends {name:string}>(directory:string,load:(file:string)=>Promise<T|undefined>,problems?:string[]){
  await mkdir(directory,{recursive:true,mode:0o700});
  const files=(await readdir(directory)).filter(name=>/^[a-f\d-]{36}\.json$/i.test(name));
  const entries=await Promise.all(files.map(async name=>{
    const file=join(directory,name);
    try{return await load(file);}
    catch{
      if(!problems)throw new Error(fileProblem(file));
      problems.push(join(basename(directory),name));
    }
  }));
  return entries.filter(entry=>entry!==undefined).sort((a,b)=>a.name.localeCompare(b.name));
}

export const listRequests=(directory:string,problems?:string[])=>listEntries(directory,readRequest,problems);
export function getSavedRequest(directory:string,id:string) {
  const file=join(directory,z.uuid().parse(id)+'.json');
  return readRequest(file).catch(()=>{throw new Error(fileProblem(file));});
}
export const listEnvironments=(directory:string,problems?:string[])=>listEntries(directory,file=>readEntry(file,httpEnvironment),problems);
async function saveEntry<T extends {id:string}>(directory:string,input:unknown,schema:z.ZodType<T>){
  const entry=schema.parse(input);
  await mkdir(directory,{recursive:true,mode:0o700});
  const file=join(directory,entry.id+'.json');
  // A restored tab can still have the ID of a file skipped during library loading.
  try{await readEntry(file,schema);}catch{throw new Error(fileProblem(file));}
  await writeJsonFile(file,entry);
}
export const saveEnvironment=(directory:string,input:unknown)=>saveEntry(directory,input,httpEnvironment);
// Promote flags on the latest document without writing values from another window's snapshot.
export async function markEnvironmentSecrets(directory:string,id:string,keys:string[]){
  const file=join(directory,id+'.json');
  const current=await readEntry(file,httpEnvironment);
  if(!current)return;
  const protectedEnv=protectEnvironment(current,new Set(keys));
  if(current!==protectedEnv)await writeJsonFile(file,protectedEnv);
}
export const saveRequest=(directory:string,input:unknown)=>saveEntry(directory,input,savedRequest);

export function deleteHttpEntry(directory:string,id:unknown){
  return rm(join(directory,z.uuid().parse(id)+'.json'),{force:true});
}

export async function updateRequestMetadata(directory:string,id:unknown,change:{folderId:string|undefined}|{name:string}){
  const filename=join(directory,z.uuid().parse(id)+'.json');
  const stored=JSON.parse(await readFile(filename,'utf8'));
  const entry=savedRequest.parse({...stored,...change});
  await writeJsonFile(filename,entry);
  return entry;
}

export const httpUploads=z.array(z.object({path:z.string().min(1).refine(isAbsolute),type:z.string()})).max(256);

async function prepareUpload(request:HttpRequest,input:unknown){
  const files=httpUploads.parse(input);
  const count=request.binary?1:(request.multipart?.filter(part=>part.kind==='file').length??0);
  if(files.length!==count)throw new Error('请为每个文件字段选择文件。');
  async function selectedFile(index:number,mediaType?:string){
    const file=files[index]!;
    const name=basename(file.path);
    try{
      if(!(await stat(file.path)).isFile())throw new Error();
      const type=mediaType || file.type || 'application/octet-stream';
      const blob=await openAsBlob(file.path,{type});
      return new File([blob],name,{type});
    }catch{throw new Error('无法读取 '+name+'，请重新选择文件。');}
  }
  if(request.binary)return selectedFile(0);
  if(!request.multipart)return;
  const form=new FormData();
  let index=0;
  for(const part of request.multipart){
    if(part.kind==='text'){
      // An empty filename lets fetch send a typed field without marking it as a file.
      if(part.mediaType){
        try{JSON.parse(part.value);}catch{throw new Error('表单字段 '+part.name+' 的 JSON 格式无效。');}
        form.append(part.name,new Blob([part.value],{type:part.mediaType}),'');
      }
      else form.append(part.name,part.value);
    }
    else form.append(part.name,await selectedFile(index++,part.mediaType));
  }
  return form;
}

async function writeResponseFile(response:Response,destination:string,signal:AbortSignal){
  const temp=join(dirname(destination),'.reipanel-'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try{
    const output=file.createWriteStream();
    await pipeline(response.body??[],output,{signal});
    signal.throwIfAborted();
    await rename(temp,destination);
    return {name:basename(destination),bytes:output.bytesWritten};
  }finally{
    await file.close();
    await rm(temp,{force:true});
  }
}

const redirectStatuses=new Set([301,302,303,307,308]);

// Use manual redirects so the response view and cookie jar see the same requests.
async function followRequest(request:HttpRequest,upload:FormData|File|undefined,signal:AbortSignal,cookies:HttpCookies,environment:string,secrets:Set<string>,hops:HttpHop[],capture:HeaderCapture,route:ReturnType<typeof openHttpRoute>){
  let url=new URL(request.url),method=request.method;
  let body=upload??(allowsHttpBody(method) && (request.body || method==='POST')?request.body:undefined);
  let headers=request.headers.filter(([key])=>!/^content-length$/i.test(key) && !(request.multipart && /^content-type$/i.test(key)));
  for(;;){
    const outgoing=headers.slice();
    const cookie=cookies.header(environment,{url:url.href,headers},secrets);
    if(cookie)outgoing.push(['Cookie',cookie]);
    for(const [key,value] of url.searchParams)if(key===request.credentialQuery || sensitiveKey(key))secrets.add(value);
    const send=()=>route.send(url,{method,headers:outgoing,body,redirect:'manual',signal});
    const response=await (hops.length?send():captureInitialRequest(capture,send));
    cookies.receive(environment,url.href,response.headers.getSetCookie(),secrets);
    hops.push({method,url:url.href,status:response.status});
    const location=response.headers.get('location');
    if(!request.followRedirects || location===null || !redirectStatuses.has(response.status))return response;
    await response.body?.cancel();
    if(hops.length>20)throw new Error('已停止跟随，重定向超过 20 次。');
    const next=URL.parse(location,url);
    if(!next || !['https:','http:'].includes(next.protocol) || next.username || next.password)throw new Error('重定向的目标不是有效的 HTTP 或 HTTPS 地址。');
    if(next.origin!==url.origin){
      if(request.credentialQuery)next.href=withoutQueryParameters(next.href,[request.credentialQuery]);
      headers=headers.filter(([key])=>key.toLowerCase()!==request.credentialHeader?.toLowerCase() && !sensitiveKey(key) && !/^(?:authorization|proxy-authorization|cookie|host)$/i.test(key));
    }
    if((response.status===303 && method!=='HEAD' && method!=='GET') || ([301,302].includes(response.status) && method==='POST')){
      method='GET';body=undefined;
      headers=headers.filter(([key])=>!/^content-(?:type|language|encoding|location)$/i.test(key));
    }
    url=next;
  }
}

async function readResponse(response:Response,signal:AbortSignal,onReceiving:(events?:HttpStreamEvent[])=>void,mask:(text:string)=>string,destination?:string):Promise<Omit<HttpResponse,keyof HttpDuration>>{
  const summary={headers:Array.from(response.headers.entries()),status:response.status,statusText:response.statusText??STATUS_CODES[response.status]??''};
  const length=response.headers.get('content-length');
  const declaredBytes=length!==null && /^\d+$/.test(length) && Number.isSafeInteger(Number(length))?Number(length):undefined;
  if(destination){
    onReceiving();
    try{
      const download=await writeResponseFile(response,destination,signal);
      return {...summary,download,size:{capturedBytes:download.bytes,declaredBytes},body:'',truncated:false};
    }finally{
      if(response.body && !response.body.locked)await response.body.cancel().catch(()=>{});
    }
  }
  const mediaType=response.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase();
  const parseEvents=mediaType==='text/event-stream'?eventStreamParser(mask):undefined;
  if(parseEvents)onReceiving([]);
  const reader=response.body?.getReader();
  const limit=2*1024*1024;
  const decoder=new TextDecoder();
  const parts:string[]=[];
  let bytes=0,truncated=false;
  while(reader){
    const {value,done}=await reader.read();
    if(done)break;
    if(!parseEvents && bytes===0 && value.length)onReceiving();
    const remaining=limit-bytes;
    const chunk=decoder.decode(value.subarray(0,remaining),{stream:true});
    parts.push(chunk);
    const events=parseEvents?.(chunk);
    if(events?.length)onReceiving(events);
    bytes+=value.length;
    if(bytes>limit){truncated=true;await reader.cancel();break;}
  }
  parts.push(decoder.decode());
  return {...summary,size:{capturedBytes:Math.min(bytes,limit),declaredBytes},body:parts.join(''),truncated};
}

function sensitiveLiterals(request:HttpRequest,variables:string[]){
  const secrets=new Set(variables);
  for(const [key,value] of request.headers){
    if(/^(?:proxy-)?authorization$/i.test(key))secrets.add(value.replace(/^\S+\s+/, ''));
    else if(sensitiveKey(key) || key.toLowerCase()===request.credentialHeader?.toLowerCase())secrets.add(value);
    else if(/^cookie$/i.test(key)){
      for(const cookie of value.split(';')){
        const equals=cookie.indexOf('=');
        if(equals>=0)collectCookieSecret(secrets,cookie.slice(0,equals).trim(),cookie.slice(equals+1).trim());
      }
    }
  }
  for(const [key,value] of new URL(request.url).searchParams)if(key===request.credentialQuery || sensitiveKey(key))secrets.add(value);
  for(const part of request.multipart??[])if(part.kind==='text' && sensitiveKey(part.name))secrets.add(part.value);
  const forms=new Set(queryCredentialForms(request.url,request.credentialQuery));
  for(const value of secrets){
    if(!value)continue;
    forms.add(value);forms.add(JSON.stringify(value).slice(1,-1));
    forms.add(encodeURIComponent(Buffer.from(value).toString('utf8')));
  }
  return [...forms];
}
function redactor(request:HttpRequest,variables:string[]){
  const values=sensitiveLiterals(request,variables);
  return (text:string)=>maskHttpText(text,values)
    // Also mask tokens issued by the server, which may not appear in the request.
    .replace(/("(?:[\w-]*token|password|client_secret|api[_-]?key)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,'$1"••••"')
    .replace(/\b(Bearer\s+)[a-z0-9._~+/=-]+/gi,'$1••••');
}

export async function sendRequest(input:unknown,context:SendContext,history:HttpHistory,cookies:HttpCookies,files:unknown,
  cancel:AbortSignal,onReceiving:(events?:HttpStreamEvent[])=>void,destination?:string,projectId=''):Promise<HttpSendResult>{
  const request=httpRequest.parse(input);
  const upload=await prepareUpload(request,files);
  const environment=context.environment?.id??'';
  const secrets=new Set(context.secrets);
  let mask=redactor(request,context.secrets);
  const started=Date.now(),clock=performance.now();
  const target=new URL(request.url);
  const record={requestId:context.requestId,name:mask(context.name),started,environmentId:context.environment?.id??null,
    environmentName:mask(context.environment?.name??'无环境'),method:request.method,host:mask(target.host),path:mask(target.pathname)};
  const capture:HeaderCapture={};
  const snapshotRequest=()=>sentRequestSnapshot(request,upload,capture,record,redactor(request,[...secrets]),context);
  const hops:HttpHop[]=[];
  const maskedHops=()=>hops.map(hop=>({...hop,url:mask(hop.url)}));
  let response:HttpResponse;
  // Cumulative, rounded boundaries make the displayed phases add up to the recorded total.
  const elapsed=()=>Math.round(performance.now()-clock);
  let businessStart:number|undefined,headersAt:number|undefined,oauthReused=false;
  function duration():HttpDuration{
    const total=elapsed();
    return {elapsed:total,timing:{
      oauthMs:context.auth?.kind==='oauth2'?(businessStart??total):undefined,
      oauthReused:oauthReused||undefined,
      headersMs:businessStart===undefined?undefined:(headersAt??total)-businessStart,
      bodyMs:headersAt===undefined?undefined:total-headersAt,
    }};
  }
  const timeoutSeconds=request.timeoutSeconds??(destination?undefined:60);
  const deadline=timeoutSeconds===undefined?undefined:AbortSignal.timeout(timeoutSeconds*1000);
  const signal=deadline?AbortSignal.any([cancel,deadline]):cancel;
  const route=openHttpRoute(context.environment?.proxyUrl);
  try{
    signal.throwIfAborted();
    if(context.auth?.kind==='pkce'){
      if(!context.browserGrant || !environment)throw new Error('请先在当前环境完成浏览器登录。');
      const session=browserSession(browserSessionKey(projectId,{environment,proxyUrl:context.environment?.proxyUrl,origin:new URL(request.url).origin,grant:context.browserGrant}));
      if(!session)throw new Error('请在鉴权页登录当前环境后再发送。');
      secrets.add(session.token);
      request.headers=request.headers.filter(([key])=>key.toLowerCase()!=='authorization');
      request.headers.push(['Authorization','Bearer '+session.token]);
    }
    if(context.auth?.kind==='oauth2'){
      if(!context.oauth || !environment)throw new Error('请选择包含 OAuth 客户端凭据的环境。');
      secrets.add(context.oauth.clientSecret);
      const {token,reused}=await clientCredentialsToken(projectId+':'+environment,context.oauth,signal,route.send);
      oauthReused=reused;
      signal.throwIfAborted();
      secrets.add(token);
      request.headers=request.headers.filter(([key])=>key.toLowerCase()!=='authorization');
      request.headers.push(['Authorization','Bearer '+token]);
    }
    businessStart=context.auth?.kind==='oauth2'?elapsed():0;
    const transfer=await followRequest(request,upload,signal,cookies,environment,secrets,hops,capture,route);
    headersAt=elapsed();
    mask=redactor(request,[...secrets]);
    response={...await readResponse(transfer,signal,onReceiving,mask,destination),...duration()};
    if(hops.length>1)response.hops=maskedHops();
    if(!destination)signal.throwIfAborted();
  }
  catch(error){
    const measured=duration();
    const sentRequest=snapshotRequest();
    if(cancel.aborted && signal.reason===cancel.reason){
      try{history.add({...record,sentRequest,status:null,statusText:'已取消',body:'',truncated:false,...measured});}
      catch{return {...measured,canceled:true,sentRequest,historyWarning:'请求已取消，但历史写入失败。'};}
      return {...measured,canceled:true,sentRequest};
    }
    mask=redactor(request,[...secrets]);
    const timedOut=deadline?.aborted && signal.reason===deadline.reason;
    const reason=timedOut?'请求已超时（'+timeoutSeconds+' 秒）':mask(error instanceof Error?error.message:'请求失败');
    history.add({...record,sentRequest,status:null,statusText:timedOut?'已超时':'请求失败',body:reason,truncated:false,...measured});
    return {...measured,error:reason,sentRequest,hops:request.followRedirects && hops.length && redirectStatuses.has(hops[0]!.status)?maskedHops():[]};
  }
  finally{await route.dispose();}
  response.sentRequest=snapshotRequest();
  const {headers,download,hops:_hops,...snapshot}=response;
  if(context.exampleBindings && !download && !response.truncated){
    const variables=context.exampleBindings.flatMap(([key,index])=>context.secrets[index]?[{key,value:context.secrets[index]!}]:[]);
    const safe=archiveValues(variables,sensitiveLiterals(request,[...secrets]));
    response.exampleResponse={status:response.status,statusText:safe.text(response.statusText),
      headers:headers.map(([key,value])=>[key,safe.field(key,value)]),body:safe.body(response.body)};
  }
  response.headers=headers.map(([key,value])=>[key,/^(?:set-cookie|(?:proxy-)?authorization)$/i.test(key) || sensitiveKey(key)?'••••':mask(value)]);
  const archived={...snapshot,statusText:mask(snapshot.statusText),body:mask(download?`已保存 ${download.name}（${download.bytes} 字节）`:snapshot.body)};
  if(context.auth?.kind==='oauth2' || context.auth?.kind==='pkce'){
    const hidden=sensitiveLiterals(request,[...secrets]);
    response.body=maskHttpText(response.body,hidden);
    response.statusText=maskHttpText(response.statusText,hidden);
  }
  try{history.add({...record,...archived});}
  catch{return {...response,historyWarning:'已收到响应，但请求历史写入失败。'};}
  return response;
}
