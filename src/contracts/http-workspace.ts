import {z} from 'zod';
import {socketDraft} from './http-websocket';
import {binaryBody} from './http-client';
import {apiRouteSchema} from './project-knowledge-apis';
import {httpMethods} from './http-method';

// Editor rows may be incomplete, unlike a request validated for sending.
const pair=z.tuple([z.string(),z.string()]);
const paused=z.array(z.object({index:z.number().int().nonnegative(),pair,raw:z.string().optional()}));
const upload=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('text'),mediaType:z.literal('application/json').optional(),disabled:z.literal(true).optional(),name:z.string(),value:z.string()}),
  z.object({kind:z.literal('file'),disabled:z.literal(true).optional(),name:z.string(),hint:z.string().optional(),mediaType:z.string().optional()}),
]);
const auth=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('none')}),
  z.object({kind:z.literal('basic'),usernameVariable:z.string(),passwordVariable:z.string()}),
  z.object({kind:z.literal('bearer'),variable:z.string()}),
  z.object({kind:z.literal('pkce'),authorizationUrl:z.string(),tokenUrl:z.string(),clientIdVariable:z.string(),scope:z.string(),redirectUri:z.string()}),
  z.object({kind:z.literal('oauth2'),tokenUrl:z.string(),clientIdVariable:z.string(),clientSecretVariable:z.string(),scope:z.string()}),
  z.object({kind:z.literal('queryApiKey'),variable:z.string(),param:z.string()}),
  z.object({kind:z.literal('apiKey'),variable:z.string(),header:z.string()}),
]);
export const workspaceTab=z.object({
  id:z.uuid(),number:z.number().int().positive(),envId:z.string(),auth:auth.optional(),
  baseRoute:apiRouteSchema.optional(),
  draftCopy:z.object({name:z.string().max(120),folderId:z.uuid().optional()}).optional(),
  exampleId:z.uuid().optional(),ws:socketDraft.optional(),tab:z.enum(['查询参数','请求头','请求体','鉴权']),paused:z.object({query:paused,headers:paused}),
  draft:z.object({baseUrlVariable:z.string().optional(),method:z.enum(httpMethods),url:z.string(),headers:z.array(pair),body:z.string(),pausedForm:paused.optional(),timeoutSeconds:z.number().optional(),followRedirects:z.boolean().optional(),
    pathParams:z.array(pair).optional(),multipart:z.array(upload).optional(),binary:binaryBody.optional()}),
});
export const workspaceLayout=z.object({
  ids:z.array(z.uuid()).min(1),activeId:z.uuid(),
  focus:z.object({label:z.string(),start:z.number().int().nonnegative().nullable(),end:z.number().int().nonnegative().nullable()}).nullable(),
});
export const workspaceEdit=z.object({
  layout:workspaceLayout.refine(({ids,activeId})=>ids.includes(activeId) && new Set(ids).size===ids.length,'标签布局无效。'),
  changed:z.array(workspaceTab),removed:z.array(z.uuid()),
});
export type WorkspaceTab=z.infer<typeof workspaceTab>;
export type WorkspaceLayout=z.infer<typeof workspaceLayout>;
export type WorkspaceEdit=z.infer<typeof workspaceEdit>;
export type HttpWorkspace={
  layout:WorkspaceLayout|null;tabs:WorkspaceTab[];
  skipped:{id:string;position:number}[];layoutDamaged:boolean;
};
