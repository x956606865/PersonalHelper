import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {nginxRequestSchema,type NginxRequest,type NginxView} from '../contracts/terminal-nginx';
import {localToolEnvironment} from './terminal-agent-tools';
import {nginxShell} from './terminal-nginx-script';
import type {RemoteShell} from './terminal-remote-shell';

const run=promisify(execFile);

export class PaneNginx {
  constructor(private readonly remote?:RemoteShell) {}

  private async launch(req:NginxRequest,tty:boolean,password=false) {
    const route='pathProxy' in req?req.pathProxy:undefined;
    const values=[req.kind,'domain' in req?req.domain:'',
      'port' in req?String(req.port):req.kind==='logs'?req.channel:'',
      'upstream' in req?req.upstream:'',req.kind==='apply'?req.expected:'',tty?'tty':password?'password':'batch',
      'root' in req?req.root??'':'','spa' in req && req.spa?'true':'false',
      'tls' in req?req.tls?.certificate??'':'','tls' in req?req.tls?.key??'':'','availability' in req?req.availability??'':'',
      route?.prefix??'',route?.upstream??'',route?.stripPrefix?'strip':'keep'];
    if(req.kind==='apply')values.push(nginxShell);
    return {file:this.remote?.binary ?? '/bin/sh',
      args:this.remote?this.remote.transferArgs(nginxShell,values,tty):['-c',nginxShell,'--',...values],
      env:this.remote?.env ?? await localToolEnvironment()};
  }

  async elevatedApply(input:Extract<NginxRequest,{kind:'apply'}>) {
    const request=nginxRequestSchema.parse(input);
    if(request.kind!=='apply')throw new Error('只有应用站点配置需要授权。');
    return this.launch(request,true);
  }

  async request(input:NginxRequest,password?:string):Promise<NginxView> {
    const parsed=nginxRequestSchema.safeParse(input);
    if(!parsed.success)throw new Error(parsed.error.issues[0]?.message || 'Nginx 参数无效。');
    const request=parsed.data;
    if(password!==undefined && (request.kind!=='logs' || typeof password!=='string' || /[\r\n\0]/.test(password)))throw new Error('日志读取密码无效。');
    const {file,args,env}=await this.launch(request,false,password!==undefined);
    let stdout:string;
    try{
      const task=run(file,args,{env,timeout:45000,maxBuffer:256*1024});
      task.child.stdin?.on('error',()=>{}).end(password===undefined?undefined:password+'\n');
      ({stdout}=await task);
    }catch(error){
      const e=error as {stderr?:string;signal?:string;code?:number};
      const message=e.stderr?.trim().slice(-2400);
      if(request.kind==='logs' && password===undefined && /sudo: .*password is required/i.test(message??''))return {kind:'sudoRequired'};
      if(request.kind==='logs' && /tail: .*No such file or directory/i.test(message??''))throw new Error('当前站点尚未生成此日志。');
      if(e.signal && request.kind==='apply')throw new Error('与主机的操作连接已中断，请刷新并核对站点。');
      throw new Error(message || 'Nginx 操作失败，请核对主机连接和权限。');
    }
    const [tag,first,second,third,fourth,sites]=stdout.split('\0');
    if(request.kind==='status'){
      if(tag==='missing')return {kind:'status',installed:false,running:false,version:'',config:'',sites:[],installCommand:first || undefined};
      if(tag!=='installed' || !second || !third)throw new Error('未能识别此主机的 Nginx 安装信息。');
      const entries=(sites || '').trimEnd().split('\n').filter(Boolean).map(line=>line.split('\t'));
      return {kind:'status',installed:true,running:first==='true',version:second,config:third,managementIssue:fourth || undefined,sites:entries.map(([domain])=>domain!),
        disabledSites:entries.filter(([,state])=>state==='disabled').map(([domain])=>domain!)};
    }
    if(request.kind==='preview'){
      if(first===undefined)throw new Error('未能读取配置预览。');
      return {kind:'preview',before:tag!,after:first};
    }
    if(request.kind==='site'){
      const [port,upstream,root,spa,certificate,key,state,prefix,target,prefixMode]=stdout.split('\n');
      const site=nginxRequestSchema.safeParse({kind:'preview',domain:request.domain,port:Number(port),upstream,
        ...(root?{root,spa:spa==='true'}:{}),...(prefix?{pathProxy:{prefix,upstream:target,stripPrefix:prefixMode==='strip'}}:{}),...(certificate||key?{tls:{certificate,key}}:{})});
      if(!site.success || site.data.kind!=='preview')throw new Error('站点配置已在面板外修改，无法识别站点参数。');
      return {...site.data,kind:'site',enabled:state!=='disabled'};
    }
    if(request.kind==='apply'){
      if(tag==='sudoRequired')return {kind:'sudoRequired'};
      if(tag!=='ok')throw new Error('未能确认站点配置已应用，请刷新并测试。');
      return {kind:'result',output:first ?? ''};
    }
    return {kind:'result',output:stdout.trimEnd()};
  }
}
