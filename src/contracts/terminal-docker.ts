import { z } from 'zod';
import { dockerContainerIdSchema, type DockerContainer } from './docker';

export interface DockerTarget { token:string; context:string; directory?:string; engine:string; version:string }
export function containerLabel(host:string, context:string, name:string) {
  return '容器 ' + name + ' · ' + context + ' · ' + host;
}
export type DockerSection = 'containers'|'images'|'usage'|'compose';
export interface ComposeLink {from:string;to:string}
export interface ComposeDependency extends ComposeLink {
  condition:'service_started'|'service_healthy'|'service_completed_successfully';required:boolean;
}
export interface ComposeInstance {
  service:string;name:string;state:string;exitCode:number;health?:string;
  check?:{at:string;code:number;output:string};
}
export interface ComposeGraph {
  kind:'composeGraph';file:string;revision:string;project:string;services:string[];links:ComposeDependency[];
}
export type DockerView =
  | ComposeGraph
  | {kind:'composeRuntime';instances:ComposeInstance[]}
  | {kind:'composePreview';ticket:string;before:string;after:string}
  | {kind:'containers'; containers:DockerContainer[]}
  | {kind:'images'; images:{id:string; name:string; size:string; age:string}[]}
  | {kind:'usage'; stats:{name:string; cpu:string; memory:string; network:string}[]; disk:{type:string; size:string; reclaimable:string}[]}
  | {kind:'composeMissing'}
  | {kind:'compose'; project:string; services:{name:string; status:string}[]}
  | {kind:'logs'; output:string; revision:string}
  | {kind:'logSelection'; label:string; trusted:boolean};
const image = z.string().max(255).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/);
const service = z.string().max(255).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const dockerRequestSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('read'),section:z.enum(['containers','images','usage','compose'])}),
  z.object({kind:z.literal('composeGraph')}),
  z.object({kind:z.literal('composeRuntime')}),
  z.object({kind:z.literal('composePreview'),revision:z.string(),links:z.array(z.object({from:service,to:service})).min(1)}),
  z.object({kind:z.literal('composeSave'),ticket:z.uuid()}),
  z.object({kind:z.literal('composeApply'),revision:z.string()}),
  z.object({kind:z.literal('selectLog'),id:dockerContainerIdSchema,revision:z.uuid(),line:z.number().int().positive()}),
  z.object({kind:z.literal('trustLog'),revision:z.uuid()}),
  z.object({kind:z.literal('logs'),id:dockerContainerIdSchema}),
  z.object({kind:z.literal('container'),action:z.enum(['start','restart','stop','rm']),id:dockerContainerIdSchema}),
  z.object({kind:z.literal('image'),action:z.enum(['pull','rm']),ref:image}),
  z.object({kind:z.literal('compose'),action:z.enum(['up','stop','restart']),service:service.optional()}),
]);
export type DockerRequest = z.infer<typeof dockerRequestSchema>;
