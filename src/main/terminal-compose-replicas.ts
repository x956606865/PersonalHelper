import {isMap,isScalar,parseDocument} from 'yaml';

export interface ReplicaSettings {scale?:number;deploy?:{replicas?:number;mode?:string}}
type Document=ReturnType<typeof parseDocument>;
type Edit={start:number;end:number;value:string};

// Keep the existing spelling (scale or deploy.replicas) and all surrounding YAML.
export function replicaEdits(doc:Document,text:string,name:string,settings:ReplicaSettings,count:number):Edit[]|undefined {
  const service=doc.getIn(['services',name],true);
  if(!isMap(service) || !service.range || service.anchor || (settings.deploy?.mode && settings.deploy.mode!=='replicated'))return;
  const values=[];
  if(settings.scale!==undefined)values.push(service.get('scale',true));
  if(settings.deploy?.replicas!==undefined){
    const deploy=service.get('deploy',true);
    if(!isMap(deploy) || deploy.anchor)return;
    values.push(deploy.get('replicas',true));
  }
  if(values.length){
    const edits:Edit[]=[];
    for(const node of values){
      if(!isScalar(node) || !node.range || node.anchor)return;
      const [start,end]=node.range,raw=text.slice(start,end);
      const digits=/^(["']?)(\d+)\1$/.exec(raw);
      if(!digits)return;
      edits.push({start:start+digits[1]!.length,end:end-digits[1]!.length,value:String(count)});
    }
    return edits;
  }
  const offset=service.range[0];
  if(service.flow)return [{start:offset+1,end:offset+1,value:'scale: '+count+(service.items.length?', ':'')}];
  const start=text.lastIndexOf('\n',offset-1)+1,indent=text.slice(start,offset);
  if(!/^ +$/.test(indent))return;
  return [{start,end:start,value:indent+'scale: '+count+(text.includes('\r\n')?'\r\n':'\n')}];
}
