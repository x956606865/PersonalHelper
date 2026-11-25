import {parse} from 'yaml';
import {obj,type Fields} from './common';
import {resolvePointer} from './openapi-operation';

type Input={path:string;text:string};
const address=(path:string)=>new URL(path.replaceAll('\\','/').split('/').map(encodeURIComponent).join('/'),'file:///').href;

// Resolve only the files selected in the picker. No filesystem reads or network requests.
export function bundleOpenApiFiles(inputs:Input[]){
  const docs=new Map(inputs.map(input=>[address(input.path),obj(parse(input.text))]));
  const roots=[...docs].filter(([,doc])=>(doc.swagger==='2.0' || typeof doc.openapi==='string') && doc.paths);
  if(roots.length!==1)throw new Error('请选择一份含 paths 的主文档及其引用文件。');
  const [origin,source]=roots[0]!;
  const result=structuredClone(source),included:Fields=Object.create(null);
  let extension='x-rei-imported';
  while(Object.hasOwn(source,extension))extension+='-refs';
  const aliases=new Map<string,string>();
  function visit(raw:unknown,from:string){
    if(!raw || typeof raw!=='object')return;
    const node=raw as Fields;
    if(typeof node.$ref==='string' && (from!==origin || !node.$ref.startsWith('#'))){
      const target=new URL(node.$ref,from);
      const pointer=target.hash;
      target.hash='';
      const targetDoc=docs.get(target.href);
      if(!targetDoc)throw new Error('请同时选择引用文件：'+node.$ref);
      if(target.href===origin){node.$ref=pointer||'#';return;}
      const key=target.href+pointer;
      let alias=aliases.get(key);
      if(!alias){
        alias='ref'+(aliases.size+1);aliases.set(key,alias);
        const value=structuredClone(pointer?resolvePointer(targetDoc,pointer):targetDoc);
        included[alias]=value;visit(value,target.href);
      }
      node.$ref='#/'+extension+'/'+alias;
    }
    for(const value of Object.values(node))visit(value,from);
  }
  visit(result,origin);
  if(aliases.size)result[extension]=included;
  return {text:JSON.stringify(result),path:inputs.find(i=>address(i.path)===origin)!.path};
}
