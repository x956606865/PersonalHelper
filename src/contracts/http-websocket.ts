import {z} from 'zod';
import {httpProxyUrl} from './http-proxy';
import {applyAuth,headerName,type HttpAuth} from './http-auth';
import {hasVariables,isEnvironmentPath,maskHttpText,resolveHttpDraft,type HttpEnvironment} from './http-environment';

export const socketDraft=z.object({url:z.string(),format:z.enum(['text','json']),body:z.string()});
export type SocketDraft=z.infer<typeof socketDraft>;
export function socketAddress(value:string){
  if(!/^wss?:\/\//i.test(value.trim()))return undefined;
  const url=URL.parse(value.trim());
  if(url && !url.username && !url.password && !url.href.includes('#'))return url.href;
}
export function socketTemplateUrl(url:string){return !!socketAddress(url) || hasVariables(url);}

const handshakeHeader=z.tuple([headerName,z.string().max(65536).regex(/^[\t\x20-\x7e\x80-\xff]*$/)]);
export function resolveSocketHandshake(url:string,policy?:HttpAuth,env?:HttpEnvironment,ancestors:(HttpAuth|undefined)[]=[]){
  if(isEnvironmentPath(url))return {address:undefined,header:undefined,target:'',error:'请填写有效的 ws:// 或 wss:// 地址。'};
  const draft=applyAuth({method:'GET',url,headers:[],body:''},policy,ancestors);
  const resolved=resolveHttpDraft(draft,env);
  const address=socketAddress(resolved.request.url);
  const header=resolved.request.headers[0];
  const error=(policy?.kind==='pkce'?'浏览器登录目前仅支持 HTTP 请求。':policy?.kind==='oauth2'?'OAuth 2.0 客户端凭据目前仅支持 HTTP 请求。':'') || resolved.authError || (resolved.missing.length?'缺少环境变量：'+resolved.missing.join('、'):
    !address && url.trim()?'请填写有效的 ws:// 或 wss:// 地址。':
    header && !handshakeHeader.safeParse(header).success?'请检查鉴权请求头名称和值。':'');
  const target=address && !resolved.missing.length?maskHttpText(new URL(address).host,resolved.secrets):'';
  return {address,header,target,error};
}
export const socketAction=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('connect'),id:z.uuid(),url:z.string().refine(value=>!!socketAddress(value)),header:handshakeHeader.optional(),proxyUrl:httpProxyUrl.optional()}),
  z.object({kind:z.literal('send'),id:z.uuid(),body:z.string()}),
  z.object({kind:z.literal('disconnect'),id:z.uuid()}),
]);
export type SocketAction=z.infer<typeof socketAction>;
export interface SocketMessage {time:number;direction:'发送'|'接收';body:string}
export type SocketUpdate={id:string;kind:'opened'}|{id:string;kind:'closed';error?:string}|{id:string;kind:'message';message:SocketMessage};
