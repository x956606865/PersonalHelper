import {httpProxyUrl} from './http-proxy';
import {z} from 'zod';

export function oauthEndpoint(value:string){
  const url=URL.parse(value);
  if(!url || url.username || url.password || url.href.includes('#'))return false;
  return url.protocol==='https:' || (url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname));
}

// Transient values for one send. Saved requests and history carry only the auth template.
export const oauthCredentials=z.object({
  tokenUrl:z.string().max(32768).refine(oauthEndpoint),clientId:z.string().min(1).max(32768),
  clientSecret:z.string().min(1).max(32768),scope:z.string().max(32768),
});
export type OAuthCredentials=z.infer<typeof oauthCredentials>;

export const defaultOAuthCallback='http://127.0.0.1:43879/oauth/callback';
export const loopbackCallback=z.string().max(2048).refine(value=>{
  const url=URL.parse(value);
  return url?.protocol==='http:' && url.hostname==='127.0.0.1' && Number(url.port)>0 && !url.username && !url.password && !url.search && !url.hash;
},'回调地址需使用带端口的 http://127.0.0.1 地址。');

export const browserGrant=z.object({
  authorizationUrl:z.string().max(32768).refine(oauthEndpoint),tokenUrl:z.string().max(32768).refine(oauthEndpoint),
  clientId:z.string().min(1).max(32768),scope:z.string().max(32768),redirectUri:loopbackCallback,
});
export type BrowserGrant=z.infer<typeof browserGrant>;
export const browserLoginContext=z.object({environment:z.uuid(),proxyUrl:httpProxyUrl.optional(),origin:z.string().max(32768).refine(value=>{
  const url=URL.parse(value);
  return url?.origin===value && (url.protocol==='http:' || url.protocol==='https:');
}),grant:browserGrant});
export type BrowserLoginContext=z.infer<typeof browserLoginContext>;
export type BrowserLoginStatus={expiresAt:number|null};
