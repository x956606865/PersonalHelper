import {z} from 'zod';
import type {HttpRequest} from './http-client';
import {withFolderHeaders,type FolderHeader} from './http-folder-headers';
import {httpProxyUrl} from './http-proxy';
import {applyAuth,headerName,type HttpAuth} from './http-auth';
import {hasVariables,isEnvironmentPath,maskHttpText,resolveHttpDraft,sensitiveKey,type HttpEnvironment} from './http-environment';

export const socketDraft=z.object({url:z.string(),format:z.enum(['text','json']),body:z.string(),
  headers:z.array(z.object({pair:z.tuple([z.string(),z.string()]),enabled:z.boolean()})).optional(),protocols:z.string().optional()});
export type SocketDraft=z.infer<typeof socketDraft>;
export function socketAddress(value:string){
  if(!/^wss?:\/\//i.test(value.trim()))return undefined;
  const url=URL.parse(value.trim());
  if(url && !url.username && !url.password && !url.href.includes('#'))return url.href;
}
export function socketCookieTarget(address:string){
  const url=new URL(address);
  url.protocol=url.protocol==='wss:'?'https:':'http:';
  return url.origin+url.pathname;
}
export function socketTemplateUrl(url:string){return !!socketAddress(url) || hasVariables(url);}

const handshakeHeader=z.tuple([headerName,z.string().max(65536).regex(/^[\t\x20-\x7e\x80-\xff]*$/)]);
const managedHeader=/^(?:sec-websocket-.*|host|connection|upgrade|content-length|transfer-encoding|proxy-authorization)$/i;
const customHeader=handshakeHeader.refine(([key])=>!managedHeader.test(key));
const protocolList=z.array(headerName).refine(values=>new Set(values.map(v=>v.toLowerCase())).size===values.length);

export function resolveSocketHandshake(ws:SocketDraft,defaults:FolderHeader[],policy?:HttpAuth,env?:HttpEnvironment,ancestors:(HttpAuth|undefined)[]=[]){
  const rows=ws.headers??[];
  const inherited=withFolderHeaders<HttpRequest>({method:'GET',url:ws.url,headers:rows.filter(r=>r.enabled).map(r=>r.pair),body:''},
    rows.filter(r=>!r.enabled),defaults);
  const draft=applyAuth(inherited,policy,ancestors);
  const resolved=resolveHttpDraft(draft,env);
  const {headers}=resolved.request;
  const protocols=ws.protocols?.trim()?ws.protocols.split(',').map(v=>v.trim()):[];
  const address=isEnvironmentPath(ws.url)?undefined:socketAddress(resolved.request.url);
  const reserved=headers.find(([key])=>managedHeader.test(key));
  const error=(policy?.kind==='pkce'?'浏览器登录目前仅支持 HTTP 请求。':policy?.kind==='oauth2'?'OAuth 2.0 客户端凭据目前仅支持 HTTP 请求。':'')
    || (isEnvironmentPath(ws.url)?'请填写有效的 ws:// 或 wss:// 地址。':'') || (resolved.pathFields.size?'请在 WebSocket 地址中将 {'+[...resolved.pathFields.keys()][0]+'} 替换为实际值或 {{环境变量}}。':resolved.pathError) || resolved.authError
    || (resolved.missing.length?'缺少环境变量：'+resolved.missing.join('、'):
    !address && ws.url.trim()?'请填写有效的 ws:// 或 wss:// 地址。':
    reserved?(reserved[0].toLowerCase()==='sec-websocket-protocol'?'请在子协议输入框填写协议，并停用 Sec-WebSocket-Protocol 请求头。':'请停用由连接管理的请求头 '+reserved[0]+'。'):
    headers.some(row=>!handshakeHeader.safeParse(row).success)?'请检查握手头的名称和值。':
    !protocolList.safeParse(protocols).success?'请用逗号分隔有效的子协议名称，并移除重复项。':'');
  const preview=headers.map(([key,value])=>[key,sensitiveKey(key) || /^(?:authorization|cookie)$/i.test(key)
    || key.toLowerCase()===draft.credentialHeader?.toLowerCase()?'••••':maskHttpText(value,resolved.secrets)] as [string,string]);
  const target=address && !resolved.missing.length?maskHttpText(new URL(address).host,resolved.secrets):'';
  return {address,headers,protocols,preview,target,error};
}
export const socketAction=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('connect'),id:z.uuid(),environmentId:z.uuid().nullable().optional(),url:z.string().refine(value=>!!socketAddress(value)),headers:z.array(customHeader).optional(),protocols:protocolList.optional(),proxyUrl:httpProxyUrl.optional()}),
  z.object({kind:z.literal('send'),id:z.uuid(),body:z.string()}),
  z.object({kind:z.literal('disconnect'),id:z.uuid()}),
]);
export type SocketAction=z.infer<typeof socketAction>;
export interface SocketMessage {time:number;direction:'发送'|'接收';body:string;displayBytes:number;originalBytes?:number}
export type SocketUpdate={id:string;kind:'opened';protocol:string}|{id:string;kind:'closed';error?:string}|{id:string;kind:'message';message:SocketMessage};
