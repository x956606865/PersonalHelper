import {z} from 'zod';

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const domain = z.string().max(253).regex(new RegExp('^'+label+'(?:\\.'+label+')*$','i'),'请输入有效域名。').toLowerCase();
const port = z.number().int().min(1).max(65535);
export {domain as nginxDomainSchema};
const upstream = z.string().max(512)
  .regex(/^https?:\/\/(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d{1,5})?\/?$/i,'请输入 HTTP 或 HTTPS 上游地址，可带端口。')
  .refine(value=>URL.canParse(value),'上游地址或端口无效。')
  .transform(value=>value.replace(/^https?:/i,scheme=>scheme.toLowerCase()));

// Paths are quoted in the host's Nginx configuration. Exclude characters
// interpreted inside a double-quoted Nginx argument.
const hostPath = z.string().max(4096).refine(path=>path.startsWith('/') && !/["\\$\x00-\x1f\x7f]/u.test(path),'请输入目标主机上的绝对路径。');
const routePrefix=z.string().max(512)
  .regex(/^(?:\/[\p{L}\p{N}._~-]+)+\/?$/u,'请输入路径前缀，例如 /api/。')
  .refine(value=>!value.split('/').some(part=>part==='.' || part==='..'),'路径前缀不能包含 . 或 .. 路径段。')
  .transform(value=>value.endsWith('/')?value:value+'/')
  .refine(value=>!value.startsWith('/.well-known/acme-challenge/'),'该路径已用于证书验证。');
const pathProxy=z.object({prefix:routePrefix,upstream:upstream.transform(value=>value.replace(/\/$/,'')),stripPrefix:z.boolean()});
const site = {
  domain,port,upstream:z.union([upstream,z.literal('')]),
  root:hostPath.optional(),spa:z.boolean().optional(),pathProxy:pathProxy.optional(),
  tls:z.object({certificate:hostPath,key:hostPath}).optional(),
};
const availability=z.enum(['enable','disable']).optional();
export const nginxRequestSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('status')}),
  z.object({kind:z.literal('site'),domain}),
  z.object({kind:z.literal('preview'),...site,availability}),
  z.object({kind:z.literal('apply'),...site,availability,expected:z.string().max(65536)}),
  z.object({kind:z.literal('probe'),domain,port}),
  z.object({kind:z.literal('logs'),domain,channel:z.enum(['access','error'])}),
]).superRefine((request,ctx)=>{
  if(request.kind!=='preview' && request.kind!=='apply')return;
  if(request.root ? request.upstream!=='' : !request.upstream || request.spa){
    ctx.addIssue({code:'custom',message:'静态站点需要根目录，反向代理需要上游地址。'});
  }
  if(request.pathProxy && !request.root)ctx.addIssue({code:'custom',message:'路径代理需要静态站点目录。'});
  if(request.spa && request.pathProxy?.prefix==='/index.html/')ctx.addIssue({code:'custom',message:'该路径已用于单页应用入口。'});
  if(request.tls && request.port===80)ctx.addIssue({code:'custom',message:'HTTPS 监听端口不能使用证书验证所需的 HTTP 80 端口。'});
});
export type NginxRequest = z.infer<typeof nginxRequestSchema>;
export type NginxSiteView = {kind:'site';enabled:boolean} & z.infer<z.ZodObject<typeof site>>;
export type NginxView =
  | {kind:'status';installed:boolean;running:boolean;version:string;config:string;sites:string[];disabledSites?:string[];installCommand?:string;managementIssue?:string;initialSite?:NginxSiteView}
  | NginxSiteView
  | {kind:'preview';before:string;after:string}
  | {kind:'sudoRequired'}
  | {kind:'result';output:string};
