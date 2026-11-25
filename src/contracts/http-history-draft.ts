import {withoutQueryParameters} from './http-environment';
import type {HttpRequest} from './http-client';
import type {SentRequest} from './http-history';

// Replay the observed address and values. Let the HTTP client regenerate transport
// headers, cookie-jar entries and multipart boundaries for the next send.
const transport=/^(?:host|connection|content-length|transfer-encoding|keep-alive|upgrade|proxy-connection|:.*)$/i;
const legacyDefaults=/^(?:user-agent|accept|accept-language|accept-encoding|sec-fetch-mode)$/i;
const refill=(value:string)=>value.replaceAll('••••','{{!credential}}');

export function historyHeaderBindings(headers:HttpRequest['headers']){
  const refs:HttpRequest['headers']=[];
  const counts=new Map<string,number>();
  for(const [key] of headers){
    const name=key.toLowerCase();
    counts.set(name,(counts.get(name)??0)+1);
  }
  for(const [key,value] of headers){
    const match=/^(?:(Bearer|Basic) )?\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/i.exec(value);
    if(match && counts.get(key.toLowerCase())===1){
      refs.push([key.toLowerCase(),(match[1]?match[1]+' ':'')+'{{'+match[2]+'}}']);
    }
  }
  return refs;
}

export function historyDraft(sent:SentRequest,needsCookie=false):HttpRequest{
  const edit=sent.edit,auth=edit?.auth;
  const managed=(auth?.kind==='bearer' || auth?.kind==='basic' || auth?.kind==='oauth2' || auth?.kind==='pkce')?'authorization':auth?.kind==='apiKey'?auth.header.toLowerCase():undefined;
  const bindings=new Map(edit?.headerBindings);
  const headers:HttpRequest['headers']=[];
  for(const [key,value] of sent.headers){
    const name=key.toLowerCase();
    if(transport.test(name) || name===managed || (sent.multipart && name==='content-type'))continue;
    const supplied=edit?edit.headerNames.includes(name):!legacyDefaults.test(name);
    if(!supplied && !(name==='cookie' && needsCookie) && !(name==='content-type' && sent.binary))continue;
    headers.push([refill(key),value.includes('••••')?(bindings.get(name)??refill(value)):value]);
  }
  return {method:sent.method,url:refill(auth?.kind==='queryApiKey'?withoutQueryParameters(sent.url,[auth.param]):sent.url),body:refill(sent.body),headers,followRedirects:edit?.followRedirects,timeoutSeconds:edit?.timeoutSeconds,
    binary:sent.binary?{hint:sent.binary.name}:undefined,
    multipart:sent.multipart?.map(part=>part.file?{kind:'file',name:refill(part.name),hint:part.value,mediaType:part.mediaType}:
      {kind:'text',name:refill(part.name),value:refill(part.value),mediaType:part.mediaType==='application/json'?part.mediaType:undefined})};
}

export function historyRefills(draft:HttpRequest){
  const marker=/\{\{!credential\}\}|%7b%7b(?:%21|!)credential%7d%7d/i;
  const fields=new Set<string>();
  if(marker.test(draft.url))fields.add('URL');
  for(const [key,value] of draft.headers)if(marker.test(key) || marker.test(value))fields.add('请求头 '+key);
  if(marker.test(draft.body))fields.add('请求体');
  for(const part of draft.multipart??[]){
    if(part.disabled)continue;
    if(marker.test(part.name) || (part.kind==='text' && marker.test(part.value)))fields.add('表单字段 '+part.name);
  }
  return [...fields];
}
