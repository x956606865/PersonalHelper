import {z} from 'zod';
import type {Tool} from '@earendil-works/pi-ai';
import type {HistoryQuery,HistoryRow,HistorySource} from '../contracts/runtime-history';
import {historyLimit} from '../contracts/runtime-history';
import type {CommandOutputs} from './ai-command-output';

const sources=['block','agent','service'] as const;
const args=z.strictObject({source:z.enum(sources).optional(),minutes:z.number().positive().optional(),
  from:z.iso.datetime({offset:true}).optional(),to:z.iso.datetime({offset:true}).optional(),keyword:z.string().max(256).default('')});
export const historyTool:Tool={name:'search_runtime_history',description:'查询工作台保留的历史记录。默认最近15分钟、所有可用来源，可按来源、时间、关键词缩小范围。block 为当前窗格同目录的命令块（时间为块结束时刻），agent 为本对话的命令输出（接收时刻），service 为本机同目录的工作台服务日志（接收时刻）。',parameters:{type:'object',properties:{
  source:{type:'string',enum:[...sources]},minutes:{type:'number',exclusiveMinimum:0},from:{type:'string',description:'含时区 ISO 起点'},to:{type:'string',description:'含时区 ISO 终点'},keyword:{type:'string',description:'单个字面子串，可省略'}},additionalProperties:false}};
export const serviceStateTool:Tool={name:'observe_workspace_services',description:'读取已信任目录内本机工作台管理的服务当前运行状态与 PID，并实际探测已配置的回环 TCP 端口。仅证明进程或监听层面的状态。',parameters:{type:'object',properties:{},additionalProperties:false}};
export interface RuntimeReaders {
  blocks:(cwd:string,q:HistoryQuery,signal:AbortSignal)=>Promise<HistoryRow[]>;
  services?:(cwd:string,q:HistoryQuery)=>HistoryRow[];
  state?:(cwd:string)=>Promise<HistoryRow[]>;
}
export async function searchRuntimeHistory(input:unknown,cwd:string,read:RuntimeReaders,outputs:CommandOutputs,signal:AbortSignal,host='mac') {
  const {source,minutes,from,to,keyword}=args.parse(input);
  const end=to?Date.parse(to):Date.now(), start=from?Date.parse(from):end-(minutes??15)*60000;
  if (start>end || (minutes!==undefined && from!==undefined)) throw new Error('请核对时间范围，from 和 minutes 二选一。');
  const q={from:start,to:end,keyword}, available:HistorySource[]=read.services?['block','agent','service']:['block','agent'];
  if (source && !available.includes(source)) throw new Error('当前 SSH 窗格没有工作台托管的远端服务日志。');
  const selected=source?[source]:available;
  const rows=(await Promise.all(selected.map(s=>s==='block'?read.blocks(cwd,q,signal):s==='agent'?outputs.history(q,host):read.services!(cwd,q)))).flat().sort((a,b)=>b.at-a.at);
  return {from:new Date(start).toISOString(),to:new Date(end).toISOString(),sources:selected,more:rows.length>historyLimit,rows:rows.slice(0,historyLimit)};
}

const logParams=z.strictObject({source:z.enum(['macOS','journal']),subject:z.string().regex(/^[\w@][\w.@:+ -]{0,126}$/),minutes:z.number().int().positive().max(1440)});
export const systemLogTool:Tool={name:'read_system_log',description:'扩大到主机系统日志时单独申请读取。指定 macOS 进程名或 systemd 单元名，以及最近多少分钟。返回最后 120 行，结果进入本次对话。',parameters:{type:'object',properties:{
  source:{type:'string',enum:['macOS','journal']},subject:{type:'string'},minutes:{type:'integer',minimum:1,maximum:1440}},required:['source','subject','minutes'],additionalProperties:false}};
export function systemLogCommand(input:unknown) {
  const {source,subject,minutes}=logParams.parse(input);
  const command=source==='journal'
    ? `journalctl --no-pager --unit='${subject}' --since='${minutes} minutes ago' -n 120`
    : `set -o pipefail; /usr/bin/log show --style compact --last ${minutes}m --predicate 'process == "${subject}"' | /usr/bin/tail -n 120`;
  return {command,scope:(source==='journal'?'systemd 日志':'macOS 统一日志')+' · '+subject+' · 最近 '+minutes+' 分钟 · 最后 120 行'};
}
