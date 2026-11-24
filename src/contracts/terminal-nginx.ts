import {z} from 'zod';

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const domain = z.string().max(253).regex(new RegExp('^'+label+'(?:\\.'+label+')*$','i'),'请输入有效域名。').toLowerCase();
const port = z.number().int().min(1).max(65535);
const upstream = z.string().max(512)
  .regex(/^https?:\/\/(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d{1,5})?\/?$/i,'请输入 HTTP 或 HTTPS 上游地址，可带端口。')
  .refine(value=>URL.canParse(value),'上游地址或端口无效。')
  .transform(value=>value.replace(/^https?:/i,scheme=>scheme.toLowerCase()));

const site = {domain,port,upstream};
export const nginxRequestSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('status')}),
  z.object({kind:z.literal('site'),domain}),
  z.object({kind:z.literal('preview'),...site}),
  z.object({kind:z.literal('apply'),...site,expected:z.string().max(65536)}),
  z.object({kind:z.literal('probe'),domain,port}),
  z.object({kind:z.literal('logs'),domain,channel:z.enum(['access','error'])}),
]);
export type NginxRequest = z.infer<typeof nginxRequestSchema>;
export type NginxView =
  | {kind:'status';installed:boolean;running:boolean;version:string;config:string;sites:string[];installCommand?:string;managementIssue?:string}
  | {kind:'site';domain:string;upstream:string;port:number}
  | {kind:'preview';before:string;after:string}
  | {kind:'sudoRequired'}
  | {kind:'result';output:string};
