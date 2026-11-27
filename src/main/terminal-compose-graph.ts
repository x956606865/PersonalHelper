import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readdir} from 'node:fs/promises';
import {parseDocument,isMap,isSeq,isScalar} from 'yaml';
import type {ComposeGraph,ComposeReplicaChange,ComposeLink,ComposeDependency,ComposePort,ComposePortChange,ComposeImageChange,ComposeImage} from '../contracts/terminal-docker';
import {composeContainerImpact} from './terminal-compose-impact';
import {replicaEdits,type ReplicaSettings} from './terminal-compose-replicas';
import {portSpans,sourcePort} from './terminal-compose-ports';
import {readHostText,saveHostText,remoteEntries} from './terminal-file-transfer';
import type {SshConnection} from './terminal-ssh';

const defaults=['compose.yaml','compose.yml','docker-compose.yml','docker-compose.yaml'];
const overrides=['compose.override.yml','compose.override.yaml','docker-compose.override.yml','docker-compose.override.yaml'];
interface Model {name:string;services:Record<string,ReplicaSettings & {image?:string;environment?:Record<string,string|null>;volumes?:{type:string;source?:string;target:string;read_only?:boolean}[];ports?:ComposePort[];depends_on?:Record<string,Pick<ComposeDependency,'condition'|'required'>>}>}

// Insert only at a collection boundary. Serializing the whole document would also
// change unrelated quotes, comments, anchors and scalar formatting.
export function addComposeDependency(text:string,{from,to}:ComposeLink) {
  const doc=parseDocument(text);
  const service=doc.getIn(['services',from],true);
  if(doc.errors.length || !isMap(service))throw new Error('该服务没有可直接编辑的 YAML 映射。');
  const deps=service.get('depends_on',true);
  if(service.has('depends_on') && !isMap(deps) && !isSeq(deps))throw new Error('请在源文件中编辑此 depends_on 声明。');
  const collection=isMap(deps) || isSeq(deps) ? deps : service;
  if(!collection.range || collection.anchor)throw new Error('该配置由 YAML 锚点共享，请在源文件中编辑。');
  const token=/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(to) && !/^(true|false|null)$/i.test(to) ? to : JSON.stringify(to);
  const offset=collection.range[0];
  if(collection.flow) {
    const entry=!deps ? 'depends_on: ['+token+']' : isSeq(deps) ? token : token+': {condition: service_started}';
    return text.slice(0,offset+1)+entry+(collection.items.length?', ':'')+text.slice(offset+1);
  }
  const eol=text.includes('\r\n')?'\r\n':'\n';
  const start=text.lastIndexOf('\n',offset-1)+1, indent=text.slice(start,offset);
  if(!/^ *$/.test(indent))throw new Error('无法独立修改这一段 YAML。');
  const entry=!deps?'depends_on:'+eol+indent+'  - '+token : isSeq(deps)?'- '+token : token+':'+eol+indent+'  condition: service_started';
  return text.slice(0,start)+indent+entry+eol+text.slice(start);
}

function imageField(doc:ReturnType<typeof parseDocument>|undefined,text:string,name:string,reference:string){
  const colon=reference.lastIndexOf(':');
  const pinned=reference.includes('@');
  const hasTag=!pinned && colon>reference.lastIndexOf('/');
  const repository=hasTag?reference.slice(0,colon):reference;
  const tag=pinned?undefined:hasTag?reference.slice(colon+1):'latest';
  const node=doc?.getIn(['services',name,'image'],true);
  let span:{start:number;end:number}|undefined;
  if(!pinned && isScalar(node) && !node.anchor && node.range && node.value===reference){
    const raw=text.slice(node.range[0],node.range[1]);
    const quoted=raw==='"'+reference+'"' || raw==="'"+reference+"'";
    if(quoted || raw===reference){
      const start=node.range[0]+Number(quoted)+repository.length;
      span={start,end:start+reference.length-repository.length};
    }
  }
  const image:ComposeImage={reference,repository,tag,editable:!!span};
  return {image,span};
}

type Run=(args:string[],input?:string)=>Promise<string>;
export class ComposeEditor {
  private pending?:{ticket:string;name:string;revision:string;after:string};
  constructor(private cwd:string,private remote:SshConnection|undefined,private run:Run,private deploymentFiles?:string[]) {}
  private async files():Promise<string[]> {
    if(this.deploymentFiles)return this.deploymentFiles;
    const env=await this.run(['config','--environment']);
    const configured=/^COMPOSE_FILE=(.*)$/m.exec(env)?.[1]?.trim();
    if(configured){
      const separator=/^COMPOSE_PATH_SEPARATOR=(.+)$/m.exec(env)?.[1]?.trim() || ':';
      return configured.split(separator).map(file=>path.relative(this.cwd,path.resolve(this.cwd,file)));
    }
    const names=this.remote ? (await remoteEntries(this.remote,this.cwd)).map(entry=>entry.name) : await readdir(this.cwd);
    const base=defaults.find(name=>names.includes(name));
    if(!base)throw new Error('请在 Compose 配置文件所在目录打开画布。');
    const override=overrides.find(name=>names.includes(name));
    return override?[base,override]:[base];
  }
  private async source(files?:string[]) {
    const names=files ?? await this.files();
    if(names.length!==1)throw new Error('多文件 Compose 画布为只读。');
    const name=names[0]!;
    if(!this.deploymentFiles && path.basename(name)!==name)throw new Error('请在 Compose 配置文件所在目录打开画布。');
    const file=path.resolve(this.cwd,name);
    return {name,...await readHostText(this.remote,path.dirname(file),path.basename(file))};
  }
  private async model(file?:string,input?:string):Promise<Model> {
    return JSON.parse(await this.run([...(file?['-f',file]:[]),'config','--format','json'],input));
  }
  async environment(project:string,service:string) {
    const config:Model=JSON.parse(await this.run(['config','--format','json',service])
      .catch(()=>{throw new Error('无法解析服务配置，请检查 Compose 文件和环境文件。');}));
    if(config.name!==project || !Object.hasOwn(config.services,service))throw new Error('项目或服务已变化，请重新打开画布。');
    return config.services[service]!.environment ?? {};
  }
  async graph():Promise<ComposeGraph> {
    const files=await this.files();
    const source=files.length===1 ? await this.source(files) : undefined;
    const text=source?.text ?? '';
    const model=await this.model();
    const spans=source ? portSpans(text,Object.keys(model.services)) : {};
    const ports=Object.fromEntries(Object.entries(model.services).map(([name,service])=>[name,(service.ports ?? []).map(port=>({
      host_ip:port.host_ip,target:port.target,published:port.published,protocol:port.protocol,editable:!!source && !!sourcePort(spans[name]!,port)
    }))]));
    const doc=source ? parseDocument(text) : undefined;
    const images=Object.fromEntries(Object.entries(model.services).flatMap(([name,service])=>
      service.image?[[name,imageField(doc,text,name,service.image).image]]:[]));
    const mounts=Object.fromEntries(Object.entries(model.services).map(([service,config])=>[service,
      (config.volumes ?? []).map(({type,source,target,read_only})=>({type,source,target,readOnly:read_only===true}))]));
    const replicas=Object.fromEntries(Object.entries(model.services).map(([name,settings])=>{
      const count=settings.scale ?? settings.deploy?.replicas ?? 1;
      return [name,{count,editable:!!doc && !!replicaEdits(doc,text,name,settings,count)}];
    }));
    return {kind:'composeGraph',replicas,mounts,images,ports,files,revision:source?.revision ?? '',project:model.name,services:Object.keys(model.services),
      links:Object.entries(model.services).flatMap(([from,service])=>Object.entries(service.depends_on ?? {}).map(([to,rule])=>({from,to,condition:rule.condition,required:rule.required!==false})))};
  }
  async preview(revision:string,links:ComposeLink[],ports:ComposePortChange[]=[],images:ComposeImageChange[]=[],replicas:ComposeReplicaChange[]=[]) {
    const source=await this.source();
    if(source.revision!==revision)throw new Error('配置已变化，请重新打开画布。');
    const expected=await this.model();
    let after=source.text;
    for(const link of links){
      const service=expected.services[link.from];
      if(!Object.hasOwn(expected.services,link.from) || !Object.hasOwn(expected.services,link.to) || link.from===link.to || Object.hasOwn(service!.depends_on ?? {},link.to))
        throw new Error('请选择两个不同服务之间尚未建立的依赖。');
      after=addComposeDependency(after,link);
      (service!.depends_on ??= {})[link.to]={condition:'service_started',required:true};
    }
    if(!links.length && !ports.length && !images.length && !replicas.length)throw new Error('没有待保存的修改。');
    const spans=portSpans(after,[...new Set(ports.map(p=>p.service))]);
    const replacements:{start:number;end:number;value:string}[]=ports.map(change=>{
      const port=expected.services[change.service]?.ports?.[change.index];
      const span=port && sourcePort(spans[change.service]!,port);
      if(!port || !span)throw new Error('无法对应到配置中的单个固定端口，请核对源文件。');
      port.published=String(change.published);
      return {...span,value:port.published};
    });
    if(images.length){
      const doc=parseDocument(after);
      for(const change of images){
        const service=expected.services[change.service];
        if(!service?.image)throw new Error('该服务没有已配置的镜像。');
        const {image,span}=imageField(doc,after,change.service,service.image);
        if(!span)throw new Error('请在源文件中修改此镜像引用。');
        replacements.push({...span,value:':'+change.tag});
        service.image=image.repository+':'+change.tag;
      }
    }
    if(replicas.length){
      const doc=parseDocument(after);
      for(const {service,count} of replicas){
        const settings=expected.services[service];
        const edits=settings && replicaEdits(doc,after,service,settings,count);
        if(!edits)throw new Error('请在源文件中修改此服务的副本数。');
        replacements.push(...edits);
        if(settings.deploy?.replicas===undefined || settings.scale!==undefined)settings.scale=count;
        if(settings.deploy?.replicas!==undefined)settings.deploy.replicas=count;
      }
    }
    for(const edit of replacements.sort((a,b)=>b.start-a.start))after=after.slice(0,edit.start)+edit.value+after.slice(edit.end);
    // Compose validates cycles and resolves includes, merge keys and interpolation.
    // Reject edits whose actual effect differs from the links the user drew.
    const actual=await this.model('-',after);
    // Changing a published port can change Compose's normalized list order.
    for(const model of [expected,actual])for(const name of new Set(ports.map(p=>p.service))){
      model.services[name]?.ports?.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    if(!isDeepStrictEqual(expected,actual))throw new Error('预览与所选修改不一致，请核对源文件。');
    const ticket=randomUUID();
    this.pending={ticket,name:source.name,revision,after};
    return {kind:'composePreview' as const,ticket,before:source.text,after};
  }
  async save(ticket:string) {
    const pending=this.pending;
    if(!pending || pending.ticket!==ticket)throw new Error('请重新预览修改。');
    this.pending=undefined;
    const source=await this.source();
    const file=path.resolve(this.cwd,source.name);
    if(source.name!==pending.name || source.revision!==pending.revision || await saveHostText(this.remote,path.dirname(file),path.basename(file),pending.revision,pending.after)!=='saved')
      throw new Error('配置已变化，请重新打开画布。');
    return this.graph();
  }
  async apply(revision:string,service?:string,preview=false) {
    if((await this.source()).revision!==revision)throw new Error('配置已变化，请重新打开画布。');
    const args=service?['up','-d','--no-deps','--',service]:['up','-d'];
    if(preview){
      const output=await this.run(['--dry-run','--progress','json',...args]);
      return {kind:'composeApplyPreview' as const,...composeContainerImpact(output)};
    }
    await this.run(args);
    return null;
  }
}
