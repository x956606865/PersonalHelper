import type {Fields,Pair} from './common';
import {appendQuery,draft,ImportPreview,literal,obj,rows,setHeader,str} from './common';

export function readOpenApi(doc:Fields,documentUrl?:string){
  const swagger=doc.swagger==='2.0';
  const preview=new ImportPreview(swagger?'Swagger 2.0':'OpenAPI '+str(doc.openapi));
  function resolve(input:unknown):Fields{
    let item=obj(input);
    const seen=new Set<string>();
    while(typeof item.$ref==='string'){
      const ref=item.$ref;
      if(!ref.startsWith('#/') || seen.has(ref))throw new Error('无法解析引用 '+ref);
      seen.add(ref);
      let node:unknown=doc;
      for(const key of ref.slice(2).split('/'))node=obj(node)[key.replace(/~1/g,'/').replace(/~0/g,'~')];
      if(!node)throw new Error('找不到引用 '+ref);
      item=obj(node);
    }
    return item;
  }
  function example(item:Fields){
    const schema=resolve(item.schema);
    return item.example??resolve(Object.values(obj(item.examples))[0]).value??schema.example??item.default??schema.default??(Array.isArray(schema.examples)?schema.examples[0]:undefined);
  }
  function server(operation:Fields,path:Fields){
    const location=documentUrl?new URL(documentUrl):undefined;
    if(swagger){
      const host=str(doc.host)||location?.host;
      const scheme=(Array.isArray(doc.schemes)?str(doc.schemes[0]):'')||location?.protocol.slice(0,-1)||'https';
      return (host?scheme+'://'+host:'{{baseUrl}}')+str(doc.basePath);
    }
    const server=rows(operation.servers??path.servers??doc.servers)[0]??{};
    const url=str(server.url).replace(/\{([^{}]+)\}/g,(_,key:string)=>str(obj(obj(server.variables)[key]).default)||'{{'+key+'}}');
    if(/^https?:\/\//i.test(url))return url;
    if(location && !url.includes('{{'))return new URL(url||'/',location).href;
    return '{{baseUrl}}'+(url && !url.startsWith('/')?'/':'')+url;
  }
  for(const [url,value] of Object.entries(obj(doc.paths))){
    let path:Fields;
    try{path=resolve(value);}catch(error){preview.warnings.add(url+'：'+String(error));continue;}
    for(const [method,raw] of Object.entries(path)){
      if(!/^(get|post|head|options|delete|put|patch|trace)$/i.test(method))continue;
      const op=obj(raw),name=str(op.summary??op.operationId)||method.toUpperCase()+' '+url;
      const folder=str(op['x-apifox-folder']);
      const groups=folder?(folder.match(/(?:\\.|[^/])+/g)??[]).map(s=>s.replace(/\\(.)/g,'$1')):Array.isArray(op.tags)?[str(op.tags[0])]:[];
      preview.add(name,groups,()=>{
        const request=draft(method,server(op,path).replace(/\/$/,'')+url);
        const params=new Map<string,Fields>(),query:Pair[]=[];
        for(const data of [...rows(path.parameters),...rows(op.parameters)]){
          const p=resolve(data);params.set(p.in+':'+p.name,p);
        }
        for(const p of params.values()){
          const key=str(p.name),val=example(p);
          if(p.in==='path')(request.pathParams??=[]).push([key,literal(val)]);
          if(p.in==='query')query.push([key,literal(val)]);
          if(p.in==='header')request.headers.push([key,literal(val)]);
          if(p.in==='body'){
            const consumes=op.consumes??doc.consumes;
            setHeader(request,'Content-Type',(Array.isArray(consumes)?str(consumes[0]):'')||'application/json');
            if(val!==undefined)request.body=JSON.stringify(val,null,2);
          }
          if(p.in==='formData' || p.in==='cookie')preview.warnings.add(name+'：请核对 '+p.in+' 参数');
        }
        request.url=appendQuery(request.url,query);
        const content=obj(resolve(op.requestBody).content);
        const mime=Object.keys(content).find(k=>k.includes('json'))??Object.keys(content)[0];
        if(mime){
          const val=example(obj(content[mime]));
          setHeader(request,'Content-Type',mime);
          if(val!==undefined)request.body=mime.includes('json')?JSON.stringify(val,null,2):literal(val);
          else preview.warnings.add(name+'：正文未提供示例，请在发送前填写');
        }
        const security=op.security??doc.security;
        if(Array.isArray(security) && security.length)preview.warnings.add('请在发送前配置文档所需的鉴权。');
        return request;
      });
    }
  }
  return preview;
}
