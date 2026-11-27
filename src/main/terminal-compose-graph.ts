import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readdir} from 'node:fs/promises';
import {parseDocument,isMap,isSeq} from 'yaml';
import type {ComposeGraph,ComposeLink,ComposeDependency,ComposePort,ComposePortChange} from '../contracts/terminal-docker';
import {portSpans,sourcePort} from './terminal-compose-ports';
import {readHostText,saveHostText,remoteEntries} from './terminal-file-transfer';
import type {SshConnection} from './terminal-ssh';

const defaults=['compose.yaml','compose.yml','docker-compose.yml','docker-compose.yaml'];
interface Model {name:string;services:Record<string,{ports?:ComposePort[];depends_on?:Record<string,Pick<ComposeDependency,'condition'|'required'>>}>}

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

type Run=(args:string[],input?:string)=>Promise<string>;
export class ComposeEditor {
  private pending?:{ticket:string;name:string;revision:string;after:string};
  constructor(private cwd:string,private remote:SshConnection|undefined,private run:Run) {}
  private async source() {
    const env=await this.run(['config','--environment']);
    const configured=/^COMPOSE_FILE=(.*)$/m.exec(env)?.[1]?.trim();
    const names=this.remote ? (await remoteEntries(this.remote,this.cwd)).map(entry=>entry.name) : await readdir(this.cwd);
    let name:string|undefined;
    if(configured){
      const separator=/^COMPOSE_PATH_SEPARATOR=(.+)$/m.exec(env)?.[1]?.trim() || ':';
      const files=configured.split(separator);
      const resolved=path.resolve(this.cwd,files[0]!);
      if(files.length!==1 || path.dirname(resolved)!==this.cwd)throw new Error('画布目前支持工作目录内的单份 Compose 配置。');
      name=path.basename(resolved);
    } else {
      if(names.some(n=>/^(docker-)?compose\.override\.ya?ml$/.test(n)))throw new Error('项目使用多文件覆盖，请在源文件中编辑。');
      name=defaults.find(n=>names.includes(n));
    }
    if(!name)throw new Error('请在 Compose 配置文件所在目录打开画布。');
    return {name,...await readHostText(this.remote,this.cwd,name)};
  }
  private async model(file?:string,input?:string):Promise<Model> {
    return JSON.parse(await this.run([...(file?['-f',file]:[]),'config','--format','json'],input));
  }
  async graph():Promise<ComposeGraph> {
    const {name,revision,text}=await this.source();
    const model=await this.model();
    const spans=portSpans(text,Object.keys(model.services));
    const ports=Object.fromEntries(Object.entries(model.services).map(([name,service])=>[name,(service.ports ?? []).map(port=>({
      host_ip:port.host_ip,target:port.target,published:port.published,protocol:port.protocol,editable:!!sourcePort(spans[name]!,port)
    }))]));
    return {kind:'composeGraph',ports,file:name,revision,project:model.name,services:Object.keys(model.services),
      links:Object.entries(model.services).flatMap(([from,service])=>Object.entries(service.depends_on ?? {}).map(([to,rule])=>({from,to,condition:rule.condition,required:rule.required!==false})))};
  }
  async preview(revision:string,links:ComposeLink[],ports:ComposePortChange[]=[]) {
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
    if(!links.length && !ports.length)throw new Error('没有待保存的修改。');
    const spans=portSpans(after,[...new Set(ports.map(p=>p.service))]);
    const replacements=ports.map(change=>{
      const port=expected.services[change.service]?.ports?.[change.index];
      const span=port && sourcePort(spans[change.service]!,port);
      if(!port || !span)throw new Error('无法对应到配置中的单个固定端口，请核对源文件。');
      port.published=String(change.published);
      return {...span,value:port.published};
    });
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
    if(source.name!==pending.name || source.revision!==pending.revision || await saveHostText(this.remote,this.cwd,pending.name,pending.revision,pending.after)!=='saved')
      throw new Error('配置已变化，请重新打开画布。');
    return this.graph();
  }
  async apply(revision:string,service?:string) {
    if((await this.source()).revision!==revision)throw new Error('配置已变化，请重新打开画布。');
    await this.run(service?['up','-d','--no-deps','--',service]:['up','-d']);
  }
}
