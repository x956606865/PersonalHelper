import {z} from 'zod';
import type {HttpFolder,HttpRequest,PausedRows} from './http-client';
import {encodeHttpPairs,queryParts} from './http-environment';

export const queryDefaults=z.array(z.object({
  pair:z.tuple([z.string().min(1).max(65536),z.string().max(65536)]),enabled:z.boolean(),
})).max(256);
export type QueryDefault=z.infer<typeof queryDefaults>[number];
export type InheritedQuery=QueryDefault & {folderId:string|null};

export function inheritedQuery(project:QueryDefault[],folderId:string|undefined|null,folders:Map<string,HttpFolder>){
  const scopes:{id:string|null;rows:QueryDefault[]}[]=[];
  for(let f=folders.get(folderId??'');f;f=folders.get(f.parentId??'')){
    if(f.query?.length)scopes.push({id:f.id,rows:f.query});
  }
  scopes.push({id:null,rows:project});
  const result:InheritedQuery[]=[],claimed=new Set<string>();
  for(const scope of scopes){
    for(const row of scope.rows){
      if(!claimed.has(row.pair[0]))result.push({...row,folderId:scope.id});
    }
    // Claim names after the whole level so repeated parameters keep their wire order.
    for(const {pair} of scope.rows)claimed.add(pair[0]);
  }
  return result;
}

export function withQueryDefaults<T extends HttpRequest>(draft:T,paused:PausedRows['query'],defaults:InheritedQuery[]):T{
  if(!defaults.length || !draft.url)return draft;
  const {base,query,fragment}=queryParts(draft.url);
  const names=new Set(new URLSearchParams(query).keys());
  for(const {pair} of paused)names.add(pair[0]);
  const extra=encodeHttpPairs(defaults.filter(r=>r.enabled && !names.has(r.pair[0])).map(r=>r.pair));
  return extra?{...draft,url:base+'?'+[query,extra].filter(Boolean).join('&')+fragment}:draft;
}
