import { z } from 'zod';
import { httpMethods } from './http-method';
import { queryParts } from './http-environment';
import type { HttpFolder, SavedRequest } from './http-client';

export const apiKnowledgeSchema = z.strictObject({
  purpose: z.string().trim().max(2000),
  constraints: z.array(z.string().trim().min(1).max(1000)).max(32),
  examples: z.array(z.string().trim().min(1).max(2000)).max(16),
  documentIds: z.array(z.uuid()).max(64),
});
export const apiRouteSchema=z.strictObject({method:z.enum(httpMethods),path:z.string().max(32768)});
export type ApiRoute=z.infer<typeof apiRouteSchema>;
export const requestRoute=(request:{method:ApiRoute['method'];url:string}):ApiRoute=>({method:request.method,path:splitApiAddress(request.url).path});
export const sameRoute=(a:ApiRoute,b:ApiRoute)=>a.method===b.method && a.path===b.path;
export function checkRouteChange(base:ApiRoute,current:ApiRoute,incoming:ApiRoute) {
  if(!sameRoute(base,current) && !sameRoute(current,incoming))throw new Error('已保存的接口路由有变化，请先在请求编辑器中确认使用哪个路由。');
}
export type ApiKnowledge = z.infer<typeof apiKnowledgeSchema>;
export const apiPathSchema = z.string().trim().min(1).max(2048)
  .regex(/^\/(?!\/)[^?#\\\s\x00-\x1f]*$/, '请提供以 / 开头、不含主机和查询参数的接口路径。');
export const apiDefinitionInput = z.strictObject({
  id: z.uuid(),
  expectedRevision: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(120),
  method: z.enum(httpMethods),
  path: apiPathSchema,
  folderPath: z.array(z.string().trim().min(1).max(120)).max(16),
  purpose: apiKnowledgeSchema.shape.purpose.min(1),
  constraints: apiKnowledgeSchema.shape.constraints.optional(),
  examples: apiKnowledgeSchema.shape.examples.optional(),
  documentIds: apiKnowledgeSchema.shape.documentIds.optional(),
});
export const apiSearchInput = z.strictObject({
  query: z.string().trim().max(240).optional(),
  method: z.enum(httpMethods).optional(),
  path: apiPathSchema.optional(),
  documentId: z.uuid().optional(),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).default(0),
});
export type HttpEntry = Exclude<SavedRequest, {kind:'websocket'}>;
export interface ApiDefinition extends Omit<ApiKnowledge,'purpose'> {
  id: string;
  name: string;
  method: typeof httpMethods[number];
  path: string;
  folderPath: string[];
  purpose: string;
}

// Never include the request's host, query, headers, auth, body, or replay examples in a knowledge response.
export function splitApiAddress(url:string) {
  const {base} = queryParts(url);
  const prefix = base.match(/^(?:[^/]*:\/\/)?[^/]*/)?.[0] ?? '';
  return {prefix, path:base.slice(prefix.length) || '/', suffix:url.slice(base.length)};
}

export function apiFolderPath(folderId:string|undefined, byId:ReadonlyMap<string,HttpFolder>) {
  const names:string[]=[];
  for (let folder=folderId ? byId.get(folderId) : undefined; folder; folder=folder.parentId ? byId.get(folder.parentId) : undefined) names.unshift(folder.name);
  return names;
}

export function apiDefinition(entry:HttpEntry, folders:ReadonlyMap<string,HttpFolder>):ApiDefinition {
  return {
    id:entry.id, name:entry.name, method:entry.request.method, path:splitApiAddress(entry.request.url).path,
    folderPath:apiFolderPath(entry.folderId,folders), purpose:entry.knowledge?.purpose ?? entry.reference?.purpose ?? '',
    constraints:entry.knowledge?.constraints ?? [], examples:entry.knowledge?.examples ?? [],
    documentIds:entry.knowledge?.documentIds ?? [],
  };
}

export type ApiVersionSource='baseline'|'external'|'desktop'|'mcp'|'restore';
export interface ApiVersion {version:number;source:ApiVersionSource;createdAt:string;restoredFrom:number|null}
export interface ApiVersionPage {currentVersion:number; current:ApiDefinition; items:ApiVersion[]}
