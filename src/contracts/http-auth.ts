import {z} from 'zod';
import {variableKey} from './http-environment';
import type {HttpFolder,HttpRequest} from './http-client';

export const headerName=z.string().min(1).max(256).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
export const basicAuth=z.object({kind:z.literal('basic'),usernameVariable:variableKey,passwordVariable:variableKey});
export type AuthDraft=HttpRequest & {basicAuth?:z.infer<typeof basicAuth>};
export const httpAuth=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('none')}),
  basicAuth,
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

// Keep generated headers out of saved templates. An explicit policy owns its header at send time.
export function applyAuth<T extends HttpRequest>(draft:T,auth:HttpAuth|undefined,ancestorHeaders:string[]=[]):T & Pick<AuthDraft,'basicAuth'>{
  if(!auth)return draft;
  const managed=new Set(['authorization',...ancestorHeaders.map(name=>name.toLowerCase())]);
  const header=auth.kind==='apiKey'?auth.header:'Authorization';
  managed.add(header.toLowerCase());
  const headers=draft.headers.filter(([key])=>!managed.has(key.toLowerCase()));
  if(auth.kind==='none')return {...draft,headers};
  if(auth.kind==='basic')return {...draft,headers,basicAuth:auth,credentialHeader:header};
  headers.push([header,(auth.kind==='bearer'?'Bearer ':'')+'{{'+auth.variable+'}}']);
  return {...draft,headers,credentialHeader:header};
}
