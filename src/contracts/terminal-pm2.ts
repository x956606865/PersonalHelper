import {z} from 'zod';

export interface Pm2Process {
  id:number; name:string; status:string; restarts:number; cpu:number; memory:number;
}
export const pm2Channels={all:'全部日志',out:'标准输出',err:'错误日志'} as const;
export type Pm2Channel=keyof typeof pm2Channels;
const absolute=z.string().startsWith('/').max(4096).refine(value=>!value.includes('\0'));
const name=z.string().trim().min(1).max(255).refine(value=>!value.includes('\0'));
const target={id:z.number().int().nonnegative(),name};
const logTargetSchema=z.object({...target,channel:z.enum(['all','out','err'])});
export type Pm2LogTarget=z.infer<typeof logTargetSchema>;
export const pm2RequestSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('list'),home:absolute.optional(),logs:logTargetSchema.optional()}),
  z.object({kind:z.literal('logs'),home:absolute,...target,channel:z.enum(['all','out','err'])}),
  z.object({kind:z.enum(['restart','stop']),home:absolute,...target}),
  z.object({kind:z.literal('start'),home:absolute,name,cwd:absolute,runtime:z.enum(['node','bash','sh','python3','exec']),script:z.string().trim().min(1).max(4096).refine(value=>!value.includes('\0'))}),
  z.object({kind:z.literal('selectLog'),revision:z.uuid(),line:z.number().int().positive()}),
  z.object({kind:z.literal('trustLog'),revision:z.uuid()}),
]);
export type Pm2Request=z.infer<typeof pm2RequestSchema>;
export type Pm2View =
  | {kind:'missing'|'inactive';home:string}
  | {kind:'list';home:string;processes:Pm2Process[];logs?:{output:string;revision:string}}
  | {kind:'logs';output:string;revision:string}
  | {kind:'logSelection';label:string;trusted:boolean}
  | {kind:'changed'};
