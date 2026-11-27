import {ComposeEditor} from './terminal-compose-graph';
import {discoverProjects,type Deployment} from './terminal-compose-projects';
import {readProjectLogs} from './terminal-compose-logs';
import {compareEnvironment} from './terminal-compose-environment';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { dockerContainerIdSchema } from '../contracts/docker';
import { filterComposeLogs,type ComposeLogLine,containerLabel, dockerRequestSchema, type DockerRequest, type DockerTarget, type DockerView,type ComposeInstance } from '../contracts/terminal-docker';
import { parseDockerPs } from './docker-host';
import { localToolEnvironment } from './terminal-agent-tools';
import { RemoteShell } from './terminal-remote-shell';
import type { SshConnection } from './terminal-ssh';

const exec = promisify(execFile);
const namedContext = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,254}$/;
function rows(output:string):Record<string,string>[] {
  return output.trim() ? output.trim().split('\n').map(line=>JSON.parse(line)) : [];
}
export class PaneDocker {
  readonly token=randomUUID();
  private context?:string;
  private editor?:ComposeEditor;
  private projects=new Map<string,Deployment>();
  private graphProject?:string;
  private names = new Map<string,string>();
  private recentLogs:{id:string;revision:string;output:string}[]=[];
  private recentProjectLogs:{project:string;revision:string;lines:ComposeLogLine[]}[]=[];
  private selectedLog?:{id:string;revision:string;label:string;line:number;lines:string[];project?:string};
  private trustedLogs=new Set<string>();
  logEvidence(revision:string) {
    const log=this.selectedLog;
    if(!log || log.revision!==revision || !this.trustedLogs.has(log.id)) throw new Error('请先信任选中的容器日志。');
    return log;
  }
  constructor(private remote:SshConnection|undefined,private directory:string|undefined) {
    if (directory!==undefined && (!path.isAbsolute(directory) || directory.includes('\0'))) throw new Error('工作目录无效。');
  }
  private launch(args:string[],tty=false,merge=false) {
    const options=this.context ? ['--context',this.context,...args] : args;
    const script='exec docker "$@"'+(merge?' 2>&1':'');
    if (this.remote) {
      if(args[0]==='compose' && args[1]==='--project-directory')
        return {file:'/usr/bin/ssh',args:this.remote.transferArgs('cd "$1" || exit 1\nshift\n'+script,[args[2]!,...options],tty)};
      return {file:'/usr/bin/ssh',args:this.remote.transferArgs(script,options,tty)};
    }
    return merge ? {file:'/bin/sh',args:['-c',script,'docker',...options]} : {file:'docker',args:options};
  }
  private async run(args:string[],options:{merge?:boolean;change?:boolean;input?:string}={}) {
    const cmd=this.launch(args,false,options.merge);
    try {
      const env=this.remote ? process.env : await localToolEnvironment();
      const cwd=!this.remote && args[0]==='compose' && args[1]==='--project-directory' ? args[2] : undefined;
      const task=exec(cmd.file,cmd.args,{env,cwd,timeout:options.change ? 0 : 30000,maxBuffer:8*1024*1024});
      task.child.stdin?.on('error',()=>{}).end(options.input);
      return (await task).stdout;
    } catch (e) {
      const err=e as NodeJS.ErrnoException & {stderr?:string;stdout?:string};
      if(err.code==='ENOENT' || /docker: (not found|command not found)/i.test(err.stderr??'')) throw new Error('当前主机没有安装 Docker CLI。');
      throw new Error((err.stderr?.trim() || err.stdout?.trim() || err.message).slice(0,1000));
    }
  }
  async open(override?:string):Promise<DockerTarget> {
    const context=override || (await this.run(['context','show'])).trim();
    if (!namedContext.test(context)) throw new Error('当前 Docker context 无效，或使用了面板尚未支持的临时 Docker 环境变量。');
    this.context=context;
    const [engine,version]=(await this.run(['info','--format','{{.Name}}\t{{.ServerVersion}}'])).trim().split('\t');
    return {token:this.token,context,directory:this.directory,engine:engine??'',version:version??''};
  }
  connection(id:string,hook:string,env:NodeJS.ProcessEnv) {
    const container = dockerContainerIdSchema.parse(id);
    const command = (script:string,tty=false) => this.launch(['exec',tty ? '-it' : '-i',container,'/bin/sh','-c',script],tty);
    if (!this.context) throw new Error('请先打开容器工作区。');
    const label = containerLabel(this.remote?.label ?? '本机 Mac',this.context,this.names.get(container) ?? container);
    return new ContainerConnection(label,hook,this.remote ? '/usr/bin/ssh' : 'docker',env,command,this.remote);
  }
  private compose() {
    if(!this.directory) throw new Error('等待当前窗格报告工作目录后再打开 Compose。');
    return ['compose','--project-directory',this.directory];
  }
  private async composeRuntime():Promise<DockerView> {
    if(!this.graphProject)throw new Error('请先打开 Compose 画布。');
    const ids=(await this.run(['ps','--all','--quiet','--no-trunc','--filter','label=com.docker.compose.project='+this.graphProject])).trim();
    if(!ids)return {kind:'composeRuntime',instances:[]};
    const format=[
      '{{json .ID}}','{{json (index .Config.Labels "com.docker.compose.service")}}','{{json .Name}}','{{json .State.Status}}','{{.State.ExitCode}}',
      '{{json (index .Config.Labels "com.docker.compose.oneoff")}}','{{if .State.Health}}{{json .State.Health}}{{else}}null{{end}}',
      '{{json .NetworkSettings.Ports}}','{{json .Config.Image}}','{{json .Image}}','{{json .Mounts}}',
    ].join('\t');
    const output=await this.run(['container','inspect','--format',format,...ids.split(/\s+/)]);
    const instances:ComposeInstance[]=[];
    for(const line of output.trim().split('\n')){
      const [id,service,name,state,exitCode,oneoff,health,ports,imageRef,imageId,mountPoints]=line.split('\t').map(field=>JSON.parse(field));
      if(String(oneoff).toLowerCase()==='true')continue;
      const last=health?.Log?.at(-1);
      const bindings=Object.entries((ports ?? {}) as Record<string,{HostIp:string;HostPort:string}[]|null>).flatMap(([target,rows])=>
        (rows ?? []).map(row=>(row.HostIp.includes(':')?'['+row.HostIp+']':row.HostIp)+':'+row.HostPort+' → '+target));
      const mounts=(mountPoints ?? []).map((mount:{Type:string;Name?:string;Source?:string;Destination:string;RW:boolean})=>({
        type:mount.Type,source:mount.Type==='volume'?mount.Name:mount.Source,target:mount.Destination,readOnly:!mount.RW
      }));
      const containerName=name.replace(/^\//,'');
      this.names.set(id,containerName);
      instances.push({id,service,mounts,bindings,imageRef,imageId,name:containerName,state,exitCode,health:health?.Status,
        check:last && {at:last.End,code:last.ExitCode,output:last.Output}});
    }
    return {kind:'composeRuntime',instances};
  }
  async request(input:DockerRequest):Promise<DockerView|null> {
    const req=dockerRequestSchema.parse(input);
    if(req.kind==='composeProjects'){
      const projects=await discoverProjects(args=>this.run(args));
      this.projects=new Map(projects.map(project=>[project.name,project]));
      return {kind:'composeProjects',projects:projects.map(({files,...project})=>project)};
    }
    if(req.kind==='composeGraph'){
      const deployment=req.project ? this.projects.get(req.project) : undefined;
      if(req.project && !deployment?.canOpen)throw new Error('无法定位该部署的 Compose 配置，请刷新项目列表。');
      const directory=deployment?.directory ?? this.directory;
      if(!directory)throw new Error('工作目录未知。');
      const base=['compose','--project-directory',directory];
      if(deployment)base.push('-p',deployment.name);
      const files=deployment?.files.map(file=>path.relative(directory,path.resolve(directory,file)));
      const fileArgs=(files ?? []).flatMap(file=>['-f',file]);
      const editor=new ComposeEditor(directory,this.remote,(args,input)=>
        this.run([...base,...(args[0]==='-f'?[]:fileArgs),...args],{input,change:args[0]==='up',merge:args[0]==='--dry-run'}),files);
      const graph=await editor.graph();
      this.editor=editor;
      this.graphProject=graph.project;
      return graph;
    }
    if(req.kind==='composePreview' || req.kind==='composeSave' || req.kind==='composeApplyPreview' || req.kind==='composeApply'){
      if(!this.editor)throw new Error('请先打开 Compose 画布。');
      switch(req.kind){
        case 'composePreview': return this.editor.preview(req.revision,req.links,req.ports,req.images,req.replicas);
        case 'composeSave': return this.editor.save(req.ticket);
        case 'composeApplyPreview': return this.editor.apply(req.revision,req.service,true);
        case 'composeApply': return this.editor.apply(req.revision,req.service);
      }
    }
    switch(req.kind) {
      case 'composeEnvironment': {
        const projectName=this.graphProject;
        if(!projectName || !this.editor)throw new Error('请先打开 Compose 画布。');
        const configured=await this.editor.environment(projectName,req.service);
        let entries:string[]|undefined;
        if(req.id){
          const format=['{{json (index .Config.Labels "com.docker.compose.project")}}','{{json (index .Config.Labels "com.docker.compose.service")}}','{{json .Config.Env}}'].join('\t');
          const result=await this.run(['container','inspect','--format',format,req.id])
            .catch(()=>{throw new Error('无法读取所选容器，请刷新运行状态。');});
          const [project,service,env]=result.trim().split('\t').map(field=>JSON.parse(field));
          if(project!==projectName || service!==req.service)throw new Error('所选容器不属于当前服务，请刷新运行状态。');
          entries=env ?? [];
        }
        return {kind:'composeEnvironment',rows:compareEnvironment(configured,entries)};
      }
      case 'composeLogs': {
        if(this.graphProject!==req.project)throw new Error('项目已切换，请重新打开项目日志。');
        const frame=await readProjectLogs(req.project,req.services,(args,merge)=>this.run(args,{merge}));
        this.recentProjectLogs=[...this.recentProjectLogs.slice(-1),{project:req.project,revision:frame.revision,lines:frame.lines}];
        return frame;
      }
      case 'selectComposeLogs': {
        const frame=this.recentProjectLogs.find(f=>f.project===req.project && f.revision===req.revision);
        if(this.graphProject!==req.project || !frame)throw new Error('日志已更新，请重新选择筛选结果。');
        const lines=filterComposeLogs(frame.lines,req.query).map(l=>[l.at,l.service+' '+l.replica,l.text].join('  '));
        if(!lines.length)throw new Error('当前筛选没有日志。');
        const revision=randomUUID(),id='compose:'+req.project;
        const label=[req.project,this.context,this.remote?.label ?? '本机 Mac'].join(' · ');
        this.selectedLog={id,revision,label,line:1,lines,project:req.project};
        return {kind:'composeLogSelection',revision,label,trusted:this.trustedLogs.has(id),count:lines.length};
      }
      case 'composeRuntime': return this.composeRuntime();
      case 'logs': {
        const output=await this.run(['logs','--tail','300','--timestamps',req.id],{merge:true});
        const revision=randomUUID();
        // A final poll can finish while the user selects a line in the preceding frame.
        this.recentLogs=[...this.recentLogs.slice(-1),{id:req.id,revision,output}];
        return {kind:'logs',output,revision};
      }
      case 'selectLog': {
        const log=this.recentLogs.find(log=>log.id===req.id && log.revision===req.revision);
        if(!log) throw new Error('日志已更新，请重新选择一行。');
        const lines=log.output.replace(/\n$/,'').split('\n');
        if(!log.output || req.line>lines.length) throw new Error('选中的日志行不存在。');
        const label=containerLabel(this.remote?.label ?? '本机 Mac',this.context!,this.names.get(req.id) ?? req.id);
        this.selectedLog={id:req.id,revision:req.revision,label,line:req.line,lines};
        return {kind:'logSelection',label,trusted:this.trustedLogs.has(req.id)};
      }
      case 'trustLog': {
        if(this.selectedLog?.revision!==req.revision) throw new Error('请重新选择要信任的容器日志。');
        this.trustedLogs.add(this.selectedLog.id);
        return {kind:'logSelection',label:this.selectedLog.label,trusted:true};
      }
      case 'container': await this.run([req.action,req.id],{change:true}); return null;
      case 'image': await this.run(['image',req.action,req.ref],{change:true}); return null;
      case 'compose': await this.run([...this.compose(),req.action,...(req.action==='up'?['-d']:[]),...(req.service?[req.service]:[])],{change:true}); return null;
    }
    switch(req.section) {
      case 'containers': {
        const containers = parseDockerPs(await this.run(['ps','-a','--format','json']));
        this.names = new Map(containers.map(c=>[c.id,c.name]));
        return {kind:'containers',containers};
      }
      case 'images': return {kind:'images',images:rows(await this.run(['image','ls','--format','json'])).map(r=>({
        id:r.ID!,name:r.Repository==='<none>' || r.Tag==='<none>' ? r.ID! : r.Repository+':'+r.Tag,size:r.Size!,age:r.CreatedSince!}))};
      case 'usage': {
        const [stats,disk]=await Promise.all([this.run(['stats','--no-stream','--format','json']),this.run(['system','df','--format','json'])]);
        return {kind:'usage',stats:rows(stats).map(r=>({name:r.Name!,cpu:r.CPUPerc!,memory:r.MemUsage!,network:r.NetIO!})),
          disk:rows(disk).map(r=>({type:r.Type!,size:r.Size!,reclaimable:r.Reclaimable!}))};
      }
      case 'compose': {
        const base=this.compose();
        let names:string;
        try {
          names=await this.run([...base,'config','--services']);
        } catch (error) {
          if (error instanceof Error && error.message==='no configuration file provided: not found') return {kind:'composeMissing'};
          throw error;
        }
        const listing=await this.run([...base,'ps','--all','--format','json']);
        const services=listing.trim().startsWith('[') ? JSON.parse(listing) as Record<string,string>[] : rows(listing);
        return {kind:'compose',project:services[0]?.Project || '',services:names.trim().split('\n').filter(Boolean).map(name=>({
          name,status:services.filter(r=>r.Service===name).map(r=>r.Status || r.State).join(' · ') || '未创建'}))};
      }
    }
  }
}

type ContainerCommand = (script:string,tty?:boolean) => {file:string;args:string[]};

export class ContainerConnection extends RemoteShell {
  constructor(label:string,hook:string,binary:string,env:NodeJS.ProcessEnv,private command:ContainerCommand,private readonly host?:SshConnection) {
    super(label,hook,binary,env,'container');
  }
  retainTransport(){return this.host?.retainTransport();}
  protected channel(command:string,tty=false) { return this.command(command,tty).args; }
  shell(cwd?:string) { return this.command(this.integration(cwd),true); }
}
