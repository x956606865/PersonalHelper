import {visit} from 'jsonc-parser/lib/esm/main';
import type {HttpAuth} from './http-auth';
import type {HttpFolder,HttpRequest,PausedRows,SavedRequest} from './http-client';
import {encodeHttpPairs,queryParts,sensitiveKey,type HttpEnvironment} from './http-environment';
import {applyExample} from './http-examples';

type Pair=[string,string];
type Row={key:string;value:string;disabled?:boolean};
type Item={name:string;item:Item[];auth?:ReturnType<typeof postmanAuth>} |
  {name:string;request:ReturnType<typeof serializeRequest>;response:object[]};
const ref=(name:string)=>'{{'+name+'}}';
const attribute=(key:string,value:string)=>({key,value,type:'string'});
function postmanAuth(auth?:HttpAuth){
  switch(auth?.kind){
    case 'none':return {type:'noauth'};
    case 'basic':return {type:'basic',basic:[attribute('username',ref(auth.usernameVariable)),attribute('password',ref(auth.passwordVariable))]};
    case 'bearer':return {type:'bearer',bearer:[attribute('token',ref(auth.variable))]};
    case 'apiKey':return {type:'apikey',apikey:[attribute('in','header'),attribute('key',auth.header),attribute('value',ref(auth.variable))]};
  }
}

// Templates are never resolved. An archived payload can already contain an environment credential.
function exportValues(environments:HttpEnvironment[],policies:(HttpAuth|undefined)[]){
  const credentialNames=new Set(policies.flatMap(auth=>auth?.kind==='basic'?[auth.passwordVariable]:
    auth?.kind==='apiKey' || auth?.kind==='bearer'?[auth.variable]:[]));
  const secrets=new Map<string,string>();
  for(const env of environments)for(const variable of env.variables){
    if(variable.value && (variable.secret || sensitiveKey(variable.key) || credentialNames.has(variable.key)))secrets.set(variable.value,ref(variable.key));
  }
  const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const literals=[...secrets.keys()].sort((a,b)=>b.length-a.length);
  const matcher=literals.length?new RegExp('\\{\\{\\s*\\w+\\s*\\}\\}|'+literals.map(value=>value.length>=8?escape(value):'(?<![\\p{L}\\p{N}_])'+escape(value)+'(?![\\p{L}\\p{N}_])').join('|'),'gu'):undefined;
  function text(value:string){return matcher?value.replace(matcher,match=>secrets.get(match)??match):value;}
  function field(key:string,value:string){
    if(!value)return value;
    const auth=/^(?:proxy-)?authorization$/i.test(key);
    if(!auth && !sensitiveKey(key) && !/^(?:set-)?cookie$/i.test(key))return text(value);
    const scheme=auth?value.match(/^(Bearer|Basic)\s+/i)?.[0]??'':'';
    const secret=value.slice(scheme.length);
    if(/^\{\{\s*\w+\s*\}\}$/.test(secret))return value;
    const variable=/^bearer/i.test(scheme)?'token':key.replace(/\W/g,'_').replace(/^(?=\d)/,'_');
    return scheme+(secrets.get(secret)??ref(variable));
  }
  function body(source:string){
    if(!/^\s*[[{]/.test(source))return text(source);
    const pieces:string[]=[];
    let start=0,invalid=false;
    visit(source,{onError:()=>{invalid=true;},onLiteralValue:(value,offset,length,_line,_column,path)=>{
      if(typeof value!=='string')return;
      const key=path().at(-1);
      const safe=typeof key==='string'?field(key,value):text(value);
      if(safe!==value){pieces.push(source.slice(start,offset),JSON.stringify(safe));start=offset+length;}
    }});
    return invalid?text(source):pieces.join('')+source.slice(start);
  }
  return {text,field,body};
}
type Values=ReturnType<typeof exportValues>;
function rows(pairs:Pair[],values:Values,paused:PausedRows['query']=[]):Row[]{
  const result:Row[]=pairs.map(([key,value])=>({key,value:values.field(key,value)}));
  for(const {index,pair:[key,value]} of paused)result.splice(index,0,{key,value:values.field(key,value),disabled:true});
  return result;
}

function serializeRequest(request:HttpRequest,auth:HttpAuth|undefined,paused:PausedRows|undefined,values:Values){
  const {base,query,fragment}=queryParts(request.url);
  const parts=/^(?:(https?):\/\/)?([^/]+)(\/.*)?$/i.exec(values.text(base));
  if(!parts)throw new Error('请检查已保存的请求地址。');
  const [,protocol,authority,pathname='']=parts;
  const [,host,port]=/^(.*?)(?::(\d+))?$/.exec(authority!)!;
  const path=pathname.slice(1).replace(/(^|\/)\{([\w.-]+)\}(?=\/|$)/g,'$1:$2').split('/');
  const queryRows=rows([...new URLSearchParams(query)],values,paused?.query);
  const encoded=encodeHttpPairs(queryRows.filter(r=>!r.disabled).map(r=>[r.key,r.value]));
  const raw=(protocol?protocol+'://':'')+authority+(pathname?'/'+path.join('/'):'')+(encoded?'?'+encoded:'')+values.text(fragment);
  const url={raw,protocol,host,path:pathname?path:undefined,port,hash:values.text(fragment.slice(1))||undefined,query:queryRows,
    variable:rows(request.pathParams??[],values)};
  const header=rows(request.headers,values,paused?.headers);
  const mime=request.headers.find(([k])=>k.toLowerCase()==='content-type')?.[1].split(';')[0]?.trim().toLowerCase();
  let body;
  if(request.binary)body={mode:'file',file:{src:request.binary.hint?.split(/[/\\]/).pop()??''}};
  else if(request.multipart)body={mode:'formdata',formdata:request.multipart.map(p=>p.kind==='file'?
    {key:p.name,type:'file',src:p.hint?.split(/[/\\]/).pop()??'',contentType:p.mediaType}:{key:p.name,type:'text',value:values.field(p.name,p.value)})};
  else if(mime==='application/x-www-form-urlencoded')body={mode:'urlencoded',urlencoded:rows([...new URLSearchParams(request.body)],values)};
  else if(request.body || mime)body={mode:'raw',raw:values.body(request.body),options:mime?.includes('json')?{raw:{language:'json'}}:undefined};
  return {method:request.method,url,header,auth:postmanAuth(auth),body};
}

export function exportPostmanFolder(id:string,folders:HttpFolder[],entries:SavedRequest[],environments:HttpEnvironment[]){
  const byId=new Map(folders.map(f=>[f.id,f]));
  const folder=byId.get(id);
  if(!folder)throw new Error('找不到要导出的文件夹。');
  const values=exportValues(environments,[...folders.map(f=>f.auth),...entries.map(e=>e.auth)]);
  let skipped=0,count=0;
  function branch(folder:HttpFolder):Item{
    const item=folders.filter(f=>f.parentId===folder.id).sort((a,b)=>a.name.localeCompare(b.name)).map(branch);
    for(const entry of entries){
      if(entry.folderId!==folder.id)continue;
      if(entry.kind==='websocket'){skipped++;continue;}
      const request=serializeRequest(entry.request,entry.auth,entry.paused,values);
      const response=(entry.examples??[]).map(example=>{
        const draft=applyExample(entry.request,example);
        const originalRequest=serializeRequest(draft,entry.auth,{query:example.pausedQuery??[],headers:entry.paused?.headers??[]},values);
        const sample=example.response;
        return {name:example.name,originalRequest,code:sample?.status,status:sample?.statusText,
          header:sample?rows(sample.headers,values):undefined,body:sample?values.body(sample.body):undefined};
      });
      item.push({name:entry.name,request,response});count++;
    }
    return {name:folder.name,auth:postmanAuth(folder.auth),item};
  }
  let root=branch(folder);
  // Keep the selected folder's original path and inherited auth, without exporting siblings.
  for(let parent=byId.get(folder.parentId??'');parent;parent=byId.get(parent.parentId??'')){
    root={name:parent.name,auth:postmanAuth(parent.auth),item:[root]};
  }
  return {name:folder.name,count,skipped,collection:{
    info:{name:folder.name,schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:[root],
  }};
}
