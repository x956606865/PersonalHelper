import {readBodyDefinition,type BodyDefinition} from '../http-body-definition';
import type {OpenApiParameter} from '../http-client';
import type {Fields,Pair} from './common';
import {appendQuery,draft,ImportPreview,literal,obj,rows,setHeader,str} from './common';

export function readOpenApi(doc:Fields,documentUrl?:string){
  const swagger=doc.swagger==='2.0';
  const preview=new ImportPreview(swagger?'Swagger 2.0':'OpenAPI '+str(doc.openapi));
  preview.openApiTitle=str(obj(doc.info).title).trim() || '未命名文档';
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
    if(Object.hasOwn(item,'example'))return item.example;
    for(const raw of Object.values(obj(item.examples))){
      try{const entry=resolve(raw);if(Object.hasOwn(entry,'value'))return entry.value;}catch{/* Try the next inline example for the default draft. */}
    }
    return schema.example??item.default??schema.default??(Array.isArray(schema.examples)?schema.examples[0]:undefined);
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
      const examples=new Map<string,{label:string;key:string;mime?:string}>();
      function readExample(item:Fields,key?:string){
        const named=obj(item.examples);
        if(key!==undefined && Object.hasOwn(named,key)){
          const entry=resolve(named[key]);
          if(!Object.hasOwn(entry,'value'))throw new Error('示例缺少内联值');
          return entry.value;
        }
        return example(item);
      }
      const definitions:OpenApiParameter[]=[];
      let bodyDefinition:BodyDefinition|undefined;
      function captureBody(schema:unknown){
        if(!schema)return;
        try{bodyDefinition=readBodyDefinition(schema,resolve);}
        catch{preview.warnings.add(name+'：此 JSON 结构暂不支持生成草稿，可手动填写正文。');}
      }
      function build(key?:string,chosenMime?:string){
        const request=draft(method,server(op,path).replace(/\/$/,'')+url);
        const params=new Map<string,Fields>(),query:Pair[]=[];
        for(const data of [...rows(path.parameters),...rows(op.parameters)]){
          const p=resolve(data);params.set(p.in+':'+p.name,p);
        }
        for(const p of params.values()){
          const paramName=str(p.name),val=readExample(p,key);
          if(key===undefined && (p.in==='path' || p.in==='query')){
            const schema=swagger?p:resolve(p.schema);
            const type=Array.isArray(schema.type)?schema.type.filter(t=>typeof t==='string').join(' | '):str(schema.type);
            const choices=Array.isArray(schema.enum)?[...new Set(schema.enum.map(v=>typeof v==='string'?v:JSON.stringify(v)))]:undefined;
            definitions.push({location:p.in,name:paramName,required:p.in==='path' || p.required===true,type:type||undefined,
              description:str(p.description)||str(schema.description)||undefined,choices});
          }
          if(key===undefined)for(const [id,raw] of Object.entries(obj(p.examples))){
            examples.set(id,{label:str(obj(raw).summary)||id,key:id});
          }
          if(p.in==='path')(request.pathParams??=[]).push([paramName,literal(val)]);
          if(p.in==='query')query.push([paramName,literal(val)]);
          if(p.in==='header')request.headers.push([paramName,literal(val)]);
          if(p.in==='body'){
            const consumes=op.consumes??doc.consumes;
            const mime=(Array.isArray(consumes)?str(consumes[0]):'')||'application/json';
            setHeader(request,'Content-Type',mime);
            if(key===undefined && mime.includes('json'))captureBody(p.schema);
            if(val!==undefined)request.body=JSON.stringify(val,null,2);
          }
          if(p.in==='formData' || p.in==='cookie')preview.warnings.add(name+'：请核对 '+p.in+' 参数');
        }
        request.url=appendQuery(request.url,query);
        const content=obj(resolve(op.requestBody).content);
        if(key===undefined)for(const [type,media] of Object.entries(content)){
          for(const [id,raw] of Object.entries(obj(obj(media).examples))){
            let entry:Fields;
            try{entry=resolve(raw);}catch{preview.warnings.add(name+' / '+id+'：正文示例的引用无法解析。');continue;}
            examples.set(examples.get(id)?.mime?type+' '+id:id,{label:str(entry.summary)||id,key:id,mime:type});
          }
        }
        const mime=chosenMime??Object.keys(content).find(k=>k.includes('json'))??Object.keys(content)[0];
        if(mime){
          const media=obj(content[mime]);
          if(key===undefined && mime.includes('json'))captureBody(media.schema);
          const val=readExample(media,key);
          setHeader(request,'Content-Type',mime);
          if(val!==undefined)request.body=mime.includes('json')?JSON.stringify(val,null,2):literal(val);
          else if(!bodyDefinition)preview.warnings.add(name+'：正文未提供示例，请在发送前填写');
        }
        const security=op.security??doc.security;
        if(Array.isArray(security) && security.length)preview.warnings.add('请在发送前配置文档所需的鉴权。');
        return request;
      }
      const item=preview.add(name,groups,()=>build());
      if(!item)continue;
      item.openApiPath=url;
      if(bodyDefinition)item.bodyDefinition=bodyDefinition;
      if(definitions.length)item.parameters=definitions;
      for(const [id,ex] of examples){
        const added=preview.addExample(item,ex.label,()=>build(ex.key,ex.mime));
        if(added)added.importKey=JSON.stringify(['request',id]);
      }
      for(const [code,raw] of Object.entries(obj(op.responses))){
        try{
          for(const [mime,media] of Object.entries(obj(resolve(raw).content))){
            for(const [key,data] of Object.entries(obj(obj(media).examples))){
              const entry=resolve(data);
              if(!Object.hasOwn(entry,'value')){preview.warnings.add(name+' / '+key+'：响应示例缺少内联值。');continue;}
              const added=preview.addExample(item,str(entry.summary)||key,()=>item.request,{status:/^\d{3}$/.test(code)?Number(code):undefined,
                headers:[['Content-Type',mime]],body:mime.includes('json')?JSON.stringify(entry.value,null,2):literal(entry.value)});
              if(added)added.importKey=JSON.stringify(['response',code,mime,key]);
            }
          }
        }catch{preview.warnings.add(name+'：部分响应示例的引用无法解析。');}
      }
    }
  }
  return preview;
}
