import {readBodyDefinition,type BodyDefinition} from '../http-body-definition';
import type {OpenApiParameter} from '../http-client';
import {formBody,queryValues} from './openapi-form';
import {resolver,authOptions,operationDocument,operationPurpose} from './openapi-operation';
import type {Fields,Pair} from './common';
import {appendQuery,draft,ImportPreview,literal,obj,rows,setHeader,str} from './common';

export function readOpenApi(doc:Fields,documentUrl?:string){
  const swagger=doc.swagger==='2.0';
  const preview=new ImportPreview(swagger?'Swagger 2.0':'OpenAPI '+str(doc.openapi));
  preview.openApiTitle=str(obj(doc.info).title).trim() || '未命名文档';
  const resolve=resolver(doc);
  if(doc.webhooks)preview.warnings.add('webhooks 是反向调用定义，未生成客户端请求。');
  function example(item:Fields){
    const schema=resolve(item.schema);
    if(Object.hasOwn(item,'example'))return item.example;
    for(const raw of Object.values(obj(item.examples))){
      try{const entry=resolve(raw);if(Object.hasOwn(entry,'value'))return entry.value;}catch{/* Try the next inline example for the default draft. */}
    }
    return schema.example??item.default??schema.default??(Array.isArray(schema.examples)?schema.examples[0]:undefined);
  }
  function server(server:Fields,scheme?:string){
    const location=documentUrl?new URL(documentUrl):undefined;
    if(swagger){
      const host=str(doc.host)||location?.host;
      scheme=scheme||location?.protocol.slice(0,-1)||'https';
      return (host?scheme+'://'+host:'{{baseUrl}}')+str(doc.basePath);
    }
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
      const schemes=op.schemes??doc.schemes;
      const servers=swagger?(Array.isArray(schemes)?schemes:[undefined]).map(s=>server({},s)):
        rows(op.servers??path.servers??doc.servers).map(s=>server(s));
      if(!servers.length)servers.push(server({}));
      const base=servers[0]!.replace(/\/$/,'');
      const warn=(message:string)=>preview.warnings.add(name+'：'+message);
      if(op.callbacks)warn('回调定义保留在原文中，需要自行提供回调接收端。');
      let security:ReturnType<typeof authOptions>=[];
      try{security=authOptions(doc,op,resolve,base);}catch(e){warn(String(e));}
      for(const option of security)if(!option.auth)warn(option.label+' 需要手动配置鉴权。');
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
      function parameter(location:OpenApiParameter['location'],name:string,p:Fields,schema:Fields,required:boolean,mime?:string){
        const type=Array.isArray(schema.type)?schema.type.filter(t=>typeof t==='string').join(' | '):str(schema.type);
        const choices=Array.isArray(schema.enum)?[...new Set(schema.enum.map(literal))]:undefined;
        definitions.push({location,name,required,type:type||undefined,mime,description:str(p.description)||str(schema.description)||undefined,choices});
      }
      function build(key?:string,chosenMime?:string){
        const request=draft(method,base+url);
        const params=new Map<string,Fields>(),query:Pair[]=[];
        for(const data of [...rows(path.parameters),...rows(op.parameters)]){
          const p=resolve(data);params.set(p.in+':'+p.name,p);
        }
        const cookies:string[]=[],formFields:Fields[]=[],consumes=op.consumes??doc.consumes;
        for(const p of params.values()){
          const paramName=str(p.name),val=readExample(p,key);
          if(key===undefined && !chosenMime && ['path','query','header','cookie'].includes(str(p.in))){
            parameter(p.in as OpenApiParameter['location'],paramName,p,swagger?p:resolve(p.schema),p.in==='path' || p.required===true);
          }
          if(key===undefined && !chosenMime)for(const [id,raw] of Object.entries(obj(p.examples))){
            examples.set(id,{label:str(obj(raw).summary)||id,key:id});
          }
          if(p.in==='path')(request.pathParams??=[]).push([paramName,literal(val)]);
          if(p.in==='query')query.push(...queryValues(paramName,val,swagger?{collectionFormat:'csv',...p}:p));
          if(p.in==='header')request.headers.push([paramName,Array.isArray(val)?val.map(literal).join(','):literal(val)]);
          if(p.in==='cookie')cookies.push(paramName+'='+encodeURIComponent(literal(val)));
          if(p.in==='formData')formFields.push(p);
          if(p.in==='body'){
            const mime=(Array.isArray(consumes)?str(consumes[0]):'')||'application/json';
            setHeader(request,'Content-Type',mime);
            if(key===undefined && mime.includes('json'))captureBody(p.schema);
            if(val!==undefined)request.body=JSON.stringify(val,null,2);
          }
        }
        if(cookies.length)setHeader(request,'Cookie',cookies.join('; '));
        if(formFields.length){
          const mime=chosenMime??(Array.isArray(consumes)?str(consumes[0]):'');
          const format=mime || (formFields.some(p=>p.type==='file')?'multipart/form-data':'application/x-www-form-urlencoded');
          const schema={properties:Object.fromEntries(formFields.map(p=>[str(p.name),p])),required:formFields.filter(p=>p.required).map(p=>p.name)};
          if(key===undefined && !chosenMime)for(const p of formFields)parameter('form',str(p.name),p,p,p.required===true,format);
          if(format!=='multipart/form-data')setHeader(request,'Content-Type',format);
          formBody(request,format,schema,undefined,{},resolve);
        }
        request.url=appendQuery(request.url,query);
        const content=obj(resolve(op.requestBody).content);
        if(key===undefined && !chosenMime)for(const [type,media] of Object.entries(content)){
          for(const [id,raw] of Object.entries(obj(obj(media).examples))){
            let entry:Fields;
            try{entry=resolve(raw);}catch{preview.warnings.add(name+' / '+id+'：正文示例的引用无法解析。');continue;}
            examples.set(examples.get(id)?.mime?type+' '+id:id,{label:str(entry.summary)||id,key:id,mime:type});
          }
        }
        const mime=chosenMime??Object.keys(content).find(k=>k.includes('json'))??Object.keys(content)[0];
        if(mime){
          const media=obj(content[mime]);
          if(key===undefined && !chosenMime && mime.includes('json'))captureBody(media.schema);
          const val=readExample(media,key);
          const schema=resolve(media.schema);
          if(mime!=='multipart/form-data')setHeader(request,'Content-Type',mime);
          if(mime==='multipart/form-data' || mime==='application/x-www-form-urlencoded'){
            if(key===undefined)for(const [name,raw] of Object.entries(obj(schema.properties))){
              const field=resolve(raw);
              if(!field.readOnly && !definitions.some(p=>p.location==='form' && p.name===name && p.mime===mime))
                parameter('form',name,field,field,Array.isArray(schema.required) && schema.required.includes(name),mime);
            }
            formBody(request,mime,schema,val, obj(media.encoding),resolve);
          }else if(mime==='application/octet-stream' || schema.format==='binary')request.binary={};
          else if(val!==undefined)request.body=mime.includes('json')?JSON.stringify(val,null,2):literal(val);
          else if(!bodyDefinition)preview.warnings.add(name+'：正文未提供示例，请在发送前填写');
        }
        return request;
      }
      const item=preview.add(name,groups,()=>build());
      if(!item)continue;
      item.openApiPath=url;
      if(bodyDefinition)item.bodyDefinition=bodyDefinition;
      const mediaTypes=Object.keys(obj(resolve(op.requestBody).content));
      const defaultType=mediaTypes.find(k=>k.includes('json'))??mediaTypes[0];
      for(const mime of mediaTypes.filter(m=>m!==defaultType)){
        const added=preview.addExample(item,mime,()=>build(undefined,mime));
        if(added)added.importKey=JSON.stringify(['media',mime]);
      }
      if(definitions.length)item.parameters=definitions;
      item.reference={purpose:operationPurpose(op),document:operationDocument(doc,path,url,method,op,warn),servers,security};
      item.auth=security.find(option=>option.auth)?.auth;
      for(const [id,ex] of examples){
        const added=preview.addExample(item,ex.label,()=>build(ex.key,ex.mime));
        if(added)added.importKey=JSON.stringify(['request',id]);
      }
      for(const [code,raw] of Object.entries(obj(op.responses))){
        try{
          const response=resolve(raw),content=obj(response.content);
          const single=swagger?obj(response.examples):Object.fromEntries(Object.entries(content)
            .filter(([,m])=>Object.hasOwn(obj(m),'example')).map(([mime,m])=>[mime,obj(m).example]));
          for(const [mime,value] of Object.entries(single)){
            const added=preview.addExample(item,code+' · '+mime,()=>item.request,{status:/^\d{3}$/.test(code)?Number(code):undefined,
              headers:[['Content-Type',mime]],body:mime.includes('json')?JSON.stringify(value,null,2):literal(value)});
            if(added)added.importKey=JSON.stringify(['response',code,mime]);
          }
          for(const [mime,media] of Object.entries(content)){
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
