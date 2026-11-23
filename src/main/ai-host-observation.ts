import {setTimeout as delay} from 'node:timers/promises';
import type {Tool} from '@earendil-works/pi-ai';
import {z} from 'zod';
import type {ProcessSample,SystemSample} from '../contracts/terminal-performance';

const views=['resources','top_cpu','top_memory'] as const;
const parameters=z.strictObject({view:z.enum(views)});
export const observeHostTool:Tool={
  name:'observe_host',
  description:'只读采样当前主机。resources 为 CPU、内存、磁盘与网络吞吐量，top_cpu 和 top_memory 分别返回当前可见进程的 CPU 或常驻内存前十。按需选择，进程排行不等于完整进程列表。',
  parameters:{type:'object',properties:{view:{type:'string',enum:[...views]}},required:['view'],additionalProperties:false},
};

export function observationSource(host:string,scope:string,source:string,sampledAt=Date.now()) {
  return {host,scope,source,sampledAt:new Date(sampledAt).toISOString()};
}

export interface HostReadings {
  resources:()=>Promise<SystemSample>;
  processes:()=>Promise<ProcessSample>;
}

export async function observeHost(read:HostReadings,args:unknown,host:string,signal:AbortSignal) {
  const {view}=parameters.parse(args);
  signal.throwIfAborted();
  if (view==='resources') {
    let sample=await read.resources();
    if (sample.warming) {
      await delay(1050,undefined,{signal});
      sample=await read.resources();
    }
    const disk=sample.disk;
    const gib=(bytes:number)=>Math.round(bytes/2**30*100)/100;
    const diskVolume=disk && disk.total>0 ? {path:sample.diskPath,totalBytes:disk.total,usedBytes:disk.used,
      remainingBytes:disk.total-disk.used,totalGiB:gib(disk.total),usedGiB:gib(disk.used),
      remainingGiB:gib(disk.total-disk.used),usedPercent:Math.round(disk.used/disk.total*1000)/10} : null;
    return {...observationSource(host,'host','终端性能面板',sample.sampledAt),view,
      cpuPercent:sample.cpu,memoryBytes:sample.memory,diskVolume,networkBytesPerSecond:sample.network};
  }
  let sample=await read.processes();
  if (view==='top_cpu' && sample.warming) {
    await delay(1050,undefined,{signal});
    sample=await read.processes();
  }
  const rows=view==='top_cpu'?sample.cpu.filter(r=>r.cpu!==null):sample.memory;
  return {...observationSource(host,'host','终端进程排行',sample.sampledAt),view,limit:10,
    processes:rows.map(({pid,name,cpu,memory})=>({pid,name,cpuPercent:cpu,rssBytes:memory}))};
}
