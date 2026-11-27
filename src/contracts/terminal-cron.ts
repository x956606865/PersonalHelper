import {z} from 'zod';
import {CronExpressionParser} from 'cron-parser';

const line=z.number().int().nonnegative();
const revision=z.string().regex(/^[a-f0-9]{64}$/);
const singleLine=z.string().min(1).regex(/^[^\r\n\0]+$/);
export const cronRequest=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('list')}),
  z.object({kind:z.literal('save'),revision,line:line.optional(),schedule:singleLine.max(160),command:singleLine.refine(text=>Boolean(text.trim()))}),
  z.object({kind:z.literal('toggle'),revision,line}),
]);
export type CronRequest=z.infer<typeof cronRequest>;
export interface CronJob {line:number;schedule:string;command:string;enabled:boolean;zone:string}
export interface CronTable {user:string;zone:string;appendZone:string;now:number;revision:string;jobs:CronJob[]}

const aliases:Record<string,string>={'@yearly':'0 0 1 1 *','@annually':'0 0 1 1 *','@monthly':'0 0 1 * *','@weekly':'0 0 * * 0','@daily':'0 0 * * *','@midnight':'0 0 * * *','@hourly':'0 * * * *'};
export function nextCronRuns(schedule:string,zone:string,now:number):number[]|null {
  schedule=schedule.trim();
  if(schedule==='@reboot')return [];
  const fields=(Object.hasOwn(aliases,schedule)?aliases[schedule]!:schedule.trim()).split(/\s+/);
  const normalized=fields.map((part,index)=>{
    if(index===3)return part.replace(/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/gi,'1');
    if(index===4)return part.replace(/sun|mon|tue|wed|thu|fri|sat/gi,'1');
    return part;
  });
  const range=/^(?:\d+|(?:\*|\d+-\d+)(?:\/[1-9]\d*)?)$/;
  if(fields.length!==5 || !normalized.every(field=>field.split(',').every(part=>range.test(part))))throw new Error('请输入五段 cron 表达式，例如 0 2 * * *。');
  let knownZone=!!zone;
  if(knownZone){
    try {new Intl.DateTimeFormat('en',{timeZone:zone});} catch {knownZone=false;}
  }
  try {
    const expression=CronExpressionParser.parse(fields.join(' '),{tz:knownZone?zone:'UTC',currentDate:now});
    const times=Array.from({length:3},()=>expression.next().getTime());
    return knownZone?times:null;
  } catch {throw new Error('执行计划无效，请检查取值范围和日期。');}
}
