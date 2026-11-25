import {z} from 'zod';
import {oauthEndpoint,loopbackCallback} from './http-oauth';
import {hasVariables,withoutQueryParameters,variableKey} from './http-environment';
import type {HttpFolder,HttpRequest} from './http-client';

export const headerName=z.string().min(1).max(256).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
export const basicAuth=z.object({kind:z.literal('basic'),usernameVariable:variableKey,passwordVariable:variableKey});
export const oauthAuth=z.object({kind:z.literal('oauth2'),tokenUrl:z.string().trim().min(1).max(32768).refine(v=>hasVariables(v)||oauthEndpoint(v)),
  clientIdVariable:variableKey,clientSecretVariable:variableKey,scope:z.string().max(32768)});
export const pkceAuth=oauthAuth.omit({kind:true,clientSecretVariable:true}).extend({
  kind:z.literal('pkce'),authorizationUrl:oauthAuth.shape.tokenUrl,redirectUri:loopbackCallback,
});
export const queryName=z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
export const queryApiKey=z.object({kind:z.literal('queryApiKey'),param:queryName,variable:variableKey});
export type AuthDraft=HttpRequest & {basicAuth?:z.infer<typeof basicAuth>;queryAuth?:z.infer<typeof queryApiKey>;oauthAuth?:z.infer<typeof oauthAuth>;pkceAuth?:z.infer<typeof pkceAuth>};
export const httpAuth=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('none')}),
  basicAuth,queryApiKey,oauthAuth,pkceAuth,
  z.object({kind:z.literal('bearer'),variable:variableKey}),
  z.object({kind:z.literal('apiKey'),variable:variableKey,header:headerName}),
]);
export type HttpAuth=z.infer<typeof httpAuth>;

export function folderAuthChain(id:string|undefined|null,folders:Map<string,HttpFolder>){
  const chain:HttpFolder[]=[];
  for(let folder=folders.get(id??'');folder;folder=folders.get(folder.parentId??'')){
    if(folder.auth)chain.push(folder);
  }
  return chain;
}

export function managedQueryNames(policies:(HttpAuth|undefined)[]){
  return policies.flatMap(policy=>policy?.kind==='queryApiKey'?[policy.param]:[]);
}

export function managedHeaderNames(policies:(HttpAuth|undefined)[]){
  if(!policies.some(Boolean))return new Set<string>();
  return new Set(['authorization',...policies.flatMap(p=>p?.kind==='apiKey'?[p.header.toLowerCase()]:[])]);
}

// Apply credentials only to the outgoing request, leaving the saved template intact.
export function applyAuth<T extends HttpRequest>(draft:T,auth:HttpAuth|undefined,ancestors:(HttpAuth|undefined)[]=[]):T & Pick<AuthDraft,'basicAuth'|'queryAuth'|'oauthAuth'|'pkceAuth'>{
  if(!auth)return draft;
  const policies=[...ancestors,auth];
  const url=withoutQueryParameters(draft.url,managedQueryNames(policies));
  const managed=managedHeaderNames(policies);
  const header=auth.kind==='apiKey'?auth.header:'Authorization';
  const headers=draft.headers.filter(([key])=>!managed.has(key.toLowerCase()));
  if(auth.kind==='none')return {...draft,url,headers};
  if(auth.kind==='pkce')return {...draft,url,headers,pkceAuth:auth,credentialHeader:header};
  if(auth.kind==='oauth2')return {...draft,url,headers,oauthAuth:auth,credentialHeader:header};
  if(auth.kind==='queryApiKey')return {...draft,url,headers,queryAuth:auth};
  if(auth.kind==='basic')return {...draft,url,headers,basicAuth:auth,credentialHeader:header};
  headers.push([header,(auth.kind==='bearer'?'Bearer ':'')+'{{'+auth.variable+'}}']);
  return {...draft,url,headers,credentialHeader:header};
}
