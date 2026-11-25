import {AsyncLocalStorage} from 'node:async_hooks';
import {channel} from 'node:diagnostics_channel';
import {sensitiveKey} from '../contracts/http-environment';
import type {HttpRequest} from '../contracts/http-client';
import type {SentRequest,SendContext} from '../contracts/http-history';

type HeaderList=SentRequest['headers'];
export type HeaderCapture={headers?:HeaderList};
const current=new AsyncLocalStorage<HeaderCapture>();
const pending=new WeakMap<object,HeaderCapture>();

// A queued socket write may run in another async context. Correlate the two
// undici diagnostics events by request identity, even for identical URLs.
channel('undici:request:create').subscribe(message=>{
  const capture=current.getStore();
  const {request}=message as {request:{method:string}};
  if(capture && request.method!=='CONNECT')pending.set(request,capture);
});
channel('undici:client:sendHeaders').subscribe(message=>{
  const {request,headers}=message as {request:{contentLength?:number|null};headers:string};
  const capture=pending.get(request);
  if(!capture || typeof headers!=='string')return;
  const fields:HeaderList=[];
  for(const line of headers.split('\r\n')){
    const colon=line.indexOf(':',1);
    if(colon<1 || /^\S+ \S+ HTTP\//.test(line))continue;
    fields.push([line.slice(0,colon),line.slice(colon+1).trimStart()]);
  }
  // HTTP/1 writes Content-Length separately when it starts writing the body.
  if(request.contentLength!=null && !fields.some(([key])=>key.toLowerCase()==='content-length')){
    fields.push(['content-length',String(request.contentLength)]);
  }
  capture.headers=fields;
});

export function captureInitialRequest(capture:HeaderCapture,send:()=>Promise<Response>){
  return current.run(capture,send);
}

const hidden='••••';
function maskPairs(encoded:string,credentialQuery?:string){
  return encoded.split('&').map(pair=>{
    const split=pair.indexOf('=');
    const key=new URLSearchParams(pair).keys().next().value;
    return split>=0 && key && (key===credentialQuery || sensitiveKey(key))?pair.slice(0,split+1)+hidden:pair;
  }).join('&');
}

function maskJsonFields(body:string){
  try{
    let changed=false;
    const json=JSON.parse(body,(key,value)=>{
      if(!sensitiveKey(key))return value;
      changed=true;
      return hidden;
    });
    if(changed)return JSON.stringify(json,null,2);
  }catch{/* Raw or incomplete JSON is still a sendable body. */}
  return body;
}

export function sentRequestSnapshot(request:HttpRequest,upload:FormData|File|undefined,capture:HeaderCapture,
  environment:Pick<SentRequest,'environmentId'|'environmentName'>,mask:(text:string)=>string,context:SendContext):SentRequest|undefined{
  if(!capture.headers)return;
  const url=new URL(request.url);
  url.hash='';
  const address=url.search?url.href.slice(0,-url.search.length)+'?'+maskPairs(url.search.slice(1),request.credentialQuery):url.href;
  const headers:HeaderList=capture.headers.map(([key,value])=>{
    if(/^(?:proxy-)?authorization$/i.test(key)){
      const scheme=value.match(/^(Bearer|Basic)\s/i)?.[1];
      return [key,scheme?scheme+' '+hidden:hidden];
    }
    if(/^cookie$/i.test(key))return [key,value.split(';').map(pair=>pair.includes('=')?mask(pair.split('=',1)[0]!.trim())+'='+hidden:hidden).join('; ')];
    return [mask(key),sensitiveKey(key) || key.toLowerCase()===request.credentialHeader?.toLowerCase()?hidden:mask(value)];
  });
  const type=capture.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1].split(';')[0]?.trim().toLowerCase();
  let body=request.body;
  if(type==='application/x-www-form-urlencoded')body=maskPairs(body);
  if(type?.endsWith('json') && body)body=maskJsonFields(body);
  const multipart=upload instanceof FormData?Array.from(upload.entries(),([name,value],i)=>{
    const part=request.multipart?.[i];
    if(part?.kind==='text')return {name:mask(name),file:false,mediaType:part.mediaType,
      value:sensitiveKey(name)?hidden:mask(part.mediaType?maskJsonFields(part.value):part.value)};
    return {name:mask(name),file:typeof value!=='string',value:sensitiveKey(name)?hidden:mask(typeof value==='string'?value:value.name),
      mediaType:typeof value!=='string' && /^[\w.+-]+\/[\w.+-]+$/.test(value.type)?value.type:undefined};
  }):undefined;
  return {environmentId:environment.environmentId,environmentName:environment.environmentName,method:request.method,
    url:mask(address),headers,body:mask(body),multipart,
    binary:upload instanceof File?{name:mask(upload.name),bytes:upload.size}:undefined,
    edit:{headerNames:request.headers.map(([key])=>mask(key.toLowerCase())),auth:context.auth,
      headerBindings:context.headerBindings,followRedirects:request.followRedirects,timeoutSeconds:request.timeoutSeconds}};
}
