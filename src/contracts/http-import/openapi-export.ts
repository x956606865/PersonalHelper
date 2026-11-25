import type {SavedRequest} from '../http-client';
import {obj,str,type Fields} from './common';

export function exportOpenApi(entries:SavedRequest[],id:string){
  const entry=entries.find(e=>e.id===id);
  if(!entry || entry.kind==='websocket' || !entry.reference)throw new Error('请重新导入来源文档。');
  const collection=entry.openApi?entries.filter(e=>e.kind!=='websocket' && e.openApi?.documentId===entry.openApi!.documentId):[entry];
  const root:Fields=Object.create(null),paths:Fields=Object.create(null);
  function merge(target:Fields,source:Fields,at:string[]=[]){
    for(const [key,value] of Object.entries(source)){
      if(!Object.hasOwn(target,key)){
        Object.defineProperty(target,key,{value,writable:true,enumerable:true,configurable:true});
        continue;
      }
      if(JSON.stringify(target[key])===JSON.stringify(value))continue;
      const route=[...at,key];
      // Different operations contribute paths and components. A definition itself must agree in full.
      const group=route[0]!;
      const container=(group==='paths' || group==='components')?route.length<=2:
        route.length===1 && (['definitions','parameters','responses','securityDefinitions'].includes(group) || group.startsWith('x-rei-imported'));
      if(container && value && typeof value==='object' && !Array.isArray(value)){
        merge(obj(target[key]),obj(value),route);
      }else throw new Error('接口定义 '+route.join(' / ')+' 来自不同文档版本，请用同一份文档更新后再导出。');
    }
  }
  for(const e of collection){
    if(e.kind==='websocket' || !e.reference)throw new Error('请先重新导入文档，补齐接口定义。');
    const {paths:part,info,...metadata}=JSON.parse(e.reference.document);
    merge(root,metadata);merge(paths,obj(part),['paths']);
  }
  const {info}=JSON.parse(entry.reference.document);
  return {content:{...root,info,paths},name:str(obj(info).title)||entry.name,count:collection.length};
}
