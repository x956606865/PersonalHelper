import {randomUUID} from 'node:crypto';
import {localNameConflict,remoteNameConflict,type TransferSelection} from '../contracts/terminal';
import type {BackgroundSnapshot,BackgroundTask} from '../contracts/terminal-background';
import type {SshConnection} from './terminal-ssh';
import {setCopyName,type TransferControl} from './terminal-file-transfer';

export type TransferItem=TransferSelection & {send:(remote:SshConnection,control:TransferControl,targetName?:string)=>Promise<void>};
interface Job {
  owner:number;task:BackgroundTask;pending:Map<string,TransferItem>;remote:SshConnection;
  controller?:AbortController;finished?:Promise<void>;
}

export class TransferJobs {
  private jobs=new Map<string,Job>();

  constructor(private readonly reconnect:(owner:number,previous:SshConnection)=>Promise<SshConnection|undefined>|undefined) {}

  private async connection(job:Job) {
    if(await job.remote.transportAvailable())return job.remote;
    job.task.transfer!.disconnected=true;
    const remote=await this.reconnect(job.owner,job.remote);
    if(!remote)throw new Error('请先重新连接 '+job.task.host+'，然后继续未完成项。');
    return remote;
  }

  start(owner:number,remote:SshConnection,cwd:string,direction:'upload'|'download',items:TransferItem[],destination?:string) {
    const id=randomUUID(),verb=direction==='upload'?'上传':'下载';
    const roots=new Set(items.map(item=>item.name.split('/')[0]));
    const command=verb+' '+(roots.size===1?[...roots][0]:items.length+' 项');
    const task:BackgroundTask={id,host:remote.label,cwd,started:Date.now(),command,status:'running',
      transfer:{direction,total:items.length,done:0,file:'',bytes:0,destination}};
    const job:Job={owner,task,remote,pending:new Map(items.map(item=>[item.id,item]))};
    this.jobs.set(id,job);
    this.run(job,items.filter(item=>!item.conflict));
    return id;
  }
  private run(job:Job,items:TransferItem[]){
    const controller=new AbortController(),release=job.remote.retainTransport();
    job.controller=controller;job.task.status='running';
    const progress=job.task.transfer!;
    progress.disconnected=false;
    job.finished=(async()=>{
      try{
        for(const item of items){
          if(controller.signal.aborted)break;
          progress.file=item.name;progress.bytes=0;
          try{
            await item.send(job.remote,{signal:controller.signal,progress:bytes=>{progress.bytes+=bytes;}},item.targetName);
            job.pending.delete(item.id);progress.done++;
          }catch(error){
            if(controller.signal.aborted)break;
            if(!await job.remote.transportAvailable()){
              progress.disconnected=true;
              break;
            }
            item.conflict=error instanceof Error?error.message:String(error);
          }
        }
      }finally{
        job.task.status=!job.pending.size?'succeeded':controller.signal.aborted?'stopped':'failed';
        job.controller=undefined;release();
      }
    })();
  }
  owns(owner:number,id:string){return this.jobs.get(id)?.owner===owner;}
  async setCopyName(owner:number,id:string,item:string,leaf:string|null){
    const job=this.jobs.get(id);
    if(!job || job.owner!==owner || job.controller)throw new Error('请选择已暂停或待重试的传输。');
    const remote=job.task.transfer?.destination ? job.remote : await this.connection(job);
    if(job.controller)throw new Error('传输正在运行。');
    return setCopyName(job.pending,item,leaf,remote,job.task.cwd,job.task.transfer?.destination);
  }
  async retry(owner:number,id:string,item?:string){
    const job=this.jobs.get(id);
    if(!job || job.owner!==owner || job.controller || !job.pending.size)throw new Error('此任务当前无法重试。');
    const remote=await this.connection(job);
    if(job.controller || this.jobs.get(id)!==job)throw new Error('此任务当前无法重试。');
    job.remote=remote;
    if(item===undefined){
      const pending=[...job.pending.values()];
      const eligible=job.task.transfer?.disconnected
        ? pending.filter(file=>file.conflict!==localNameConflict && file.conflict!==remoteNameConflict)
        : pending;
      if(!eligible.length)throw new Error('请先处理同名冲突，再重试对应文件。');
      this.run(job,eligible);return;
    }
    const pending=job.pending.get(item);
    if(!pending)throw new Error('此文件已完成。');
    this.run(job,[pending]);
  }
  stop(owner:number,id:string){
    const job=this.jobs.get(id);
    if(job?.owner!==owner || !job.controller)return;
    job.task.status='stopping';job.controller.abort();
    return job.finished;
  }
  snapshot(owner:number,id?:string):BackgroundSnapshot {
    const jobs=[...this.jobs.values()].filter(job=>job.owner===owner);
    const selected=jobs.find(job=>job.task.id===id);
    return {tasks:jobs.map(job=>job.task),pending:selected && !selected.controller ? [...selected.pending.values()].map(({id,name,kind,conflict,targetName})=>({id,name,kind,conflict,targetName})):undefined};
  }
  summary(){return [...this.jobs.values()].filter(job=>job.controller).map(({task})=>({projectName:task.host,name:task.command,orphan:false}));}
  async clear(owner?:number){
    await Promise.all([...this.jobs.values()].filter(job=>owner===undefined || job.owner===owner).map(async job=>{
      await this.stop(job.owner,job.task.id);this.jobs.delete(job.task.id);
    }));
  }
}
