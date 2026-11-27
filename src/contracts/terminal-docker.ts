import { z } from 'zod';
import { dockerContainerIdSchema, type DockerContainer } from './docker';

export interface DockerTarget { token:string; context:string; directory?:string; engine:string; version:string }
export function containerLabel(host:string, context:string, name:string) {
  return '容器 ' + name + ' · ' + context + ' · ' + host;
}
export type DockerSection = 'containers'|'images'|'usage'|'compose';
export interface ComposeProject {
  name:string;directory:string;status:string;canOpen:boolean;
}
export interface ComposeLogLine {at:string;service:string;replica:string;text:string}
export function filterComposeLogs(lines:ComposeLogLine[],query:string) {
  const keyword=query.trim().toLowerCase();
  return lines.filter(line=>line.text.toLowerCase().includes(keyword));
}
export interface ComposeLink {from:string;to:string}
export interface ComposeDependency extends ComposeLink {
  condition:'service_started'|'service_healthy'|'service_completed_successfully';required:boolean;
}
export interface ComposePort {host_ip?:string;published?:string;target:number;protocol?:string}
export interface ComposePortChange {service:string;index:number;published:number}
export interface ComposeReplicaChange {service:string;count:number}
export interface ComposeImageChange {service:string;tag:string}
export const composeTagPattern=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
export interface ComposeImage {reference:string;repository:string;tag?:string;editable:boolean}
export interface ComposeMount {type:string;source?:string;target:string;readOnly:boolean}
export interface ComposeEnvironmentRow {
  name:string;
  configured:string|null;
  actual:string|null;
  status:'changed'|'same'|'containerOnly'|'noContainer';
}
export interface ComposeContainerImpact {name:string;action:string}
export interface ComposeInstance {
  id:string;service:string;name:string;state:string;exitCode:number;health?:string;
  mounts:ComposeMount[];bindings:string[];imageRef:string;imageId:string;
  check?:{at:string;code:number;output:string};
}
export interface ComposeGraph {
  kind:'composeGraph';files:string[];revision:string;project:string;services:string[];links:ComposeDependency[];
  replicas:Record<string,{count:number;editable:boolean}>;
  mounts:Record<string,ComposeMount[]>;
  images:Record<string,ComposeImage>;
  ports:Record<string,(ComposePort & {editable:boolean})[]>;
}
export type DockerView =
  | ComposeGraph
  | {kind:'composeLogs';revision:string;lines:ComposeLogLine[];errors:string[]}
  | {kind:'composeProjects';projects:ComposeProject[]}
  | {kind:'composeEnvironment';rows:ComposeEnvironmentRow[]}
  | {kind:'composeRuntime';instances:ComposeInstance[]}
  | {kind:'composeApplyPreview';containers:ComposeContainerImpact[];warnings:string[]}
  | {kind:'composePreview';ticket:string;before:string;after:string}
  | {kind:'containers'; containers:DockerContainer[]}
  | {kind:'images'; images:{id:string; name:string; size:string; age:string}[]}
  | {kind:'usage'; stats:{name:string; cpu:string; memory:string; network:string}[]; disk:{type:string; size:string; reclaimable:string}[]}
  | {kind:'composeMissing'}
  | {kind:'compose'; project:string; services:{name:string; status:string}[]}
  | {kind:'logs'; output:string; revision:string}
  | {kind:'composeLogSelection';revision:string;label:string;trusted:boolean;count:number}
  | {kind:'logSelection'; label:string; trusted:boolean};
const image = z.string().max(255).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/);
const service = z.string().max(255).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const dockerRequestSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('read'),section:z.enum(['containers','images','usage','compose'])}),
  z.object({kind:z.literal('composeProjects')}),
  z.object({kind:z.literal('composeGraph'),project:service.optional()}),
  z.object({kind:z.literal('composeRuntime')}),
  z.object({kind:z.literal('composeLogs'),project:service,services:z.array(service)}),
  z.object({kind:z.literal('selectComposeLogs'),project:service,revision:z.uuid(),query:z.string()}),
  z.object({kind:z.literal('composeEnvironment'),service,id:dockerContainerIdSchema.optional()}),
  z.object({kind:z.literal('composePreview'),revision:z.string(),replicas:z.array(z.object({service,count:z.number().int().nonnegative()})).optional(),links:z.array(z.object({from:service,to:service})),images:z.array(z.object({service,tag:z.string().regex(composeTagPattern)})).optional(),ports:z.array(z.object({service,index:z.number().int().nonnegative(),published:z.number().int().min(1).max(65535)})).optional()}),
  z.object({kind:z.literal('composeSave'),ticket:z.uuid()}),
  z.object({kind:z.literal('composeApplyPreview'),revision:z.string(),service:service.optional()}),
  z.object({kind:z.literal('composeApply'),revision:z.string(),service:service.optional()}),
  z.object({kind:z.literal('selectLog'),id:dockerContainerIdSchema,revision:z.uuid(),line:z.number().int().positive()}),
  z.object({kind:z.literal('trustLog'),revision:z.uuid()}),
  z.object({kind:z.literal('logs'),id:dockerContainerIdSchema}),
  z.object({kind:z.literal('container'),action:z.enum(['start','restart','stop','rm']),id:dockerContainerIdSchema}),
  z.object({kind:z.literal('image'),action:z.enum(['pull','rm']),ref:image}),
  z.object({kind:z.literal('compose'),action:z.enum(['up','stop','restart']),service:service.optional()}),
]);
export type DockerRequest = z.infer<typeof dockerRequestSchema>;
