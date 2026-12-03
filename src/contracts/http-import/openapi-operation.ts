import {defaultOAuthCallback} from '../http-oauth';
import {httpAuth,type HttpAuth} from '../http-auth';
import {obj,rows,str,type Fields} from './common';

export type Resolve=(value:unknown)=>Fields;

export function operationPurpose(operation:Fields):string {
  const summary=str(operation.summary).trim(), description=str(operation.description).trim();
  return [summary,description].filter((value,i,all)=>value && all.indexOf(value)===i).join(' — ').slice(0,2000);
}

// Stored operation documents contain a single route and method.
export function storedOperation(doc:Fields) {
  const paths=obj(doc.paths), path=Object.keys(paths)[0] ?? '';
  const item=obj(paths[path]), method=Object.keys(item).find(key=>/^(get|put|post|delete|options|head|patch|trace)$/i.test(key)) ?? '';
  return {path,method,operation:obj(item[method])};
}

export function resolvePointer(doc:Fields,ref:string):unknown{
  if(!ref.startsWith('#/'))throw new Error('外部引用需先合并到文档：'+ref);
  let node:unknown=doc;
  for(const segment of decodeURIComponent(ref.slice(2)).split('/')){
    const key=segment.replace(/~1/g,'/').replace(/~0/g,'~');
    if(!node || typeof node!=='object' || !Object.hasOwn(node,key))throw new Error('找不到引用 '+ref);
    node=(node as Fields)[key];
  }
  return node;
}

export function resolver(doc:Fields):Resolve{
  return value=>{
    let entry=obj(value);
    const seen=new Set<string>();
    while(typeof entry.$ref==='string'){
      const ref=entry.$ref;
      if(seen.has(ref))throw new Error('循环引用 '+ref);
      seen.add(ref);
      entry=obj(resolvePointer(doc,ref));
    }
    return entry;
  };
}

// Keep each operation portable without duplicating unrelated paths and components.
export function operationDocument(doc:Fields,path:Fields,url:string,method:string,op:Fields,warn:(s:string)=>void){
  const result:Fields={};
  for(const key of ['openapi','swagger','info','jsonSchemaDialect','servers','host','basePath','schemes','consumes','produces','security']){
    if(doc[key]!==undefined)result[key]=doc[key];
  }
  if(op.security!==undefined)delete result.security;
  const item:Fields={};
  for(const key of ['summary','description','parameters','servers'])if(path[key]!==undefined)item[key]=path[key];
  item[method]=op;result.paths={[url]:item};
  const pending:unknown[]=[item],seen=new Set<string>();
  function include(keys:string[]){
    const id=JSON.stringify(keys);
    if(seen.has(id))return;
    seen.add(id);
    let from=doc,to=result;
    for(const [i,key] of keys.entries()){
      if(!Object.hasOwn(from,key))return;
      if(i===keys.length-1){Object.defineProperty(to,key,{value:from[key],enumerable:true,configurable:true});pending.push(from[key]);}
      else{
        if(!Object.hasOwn(to,key))Object.defineProperty(to,key,{value:Object.create(null),enumerable:true});
        to=obj(to[key]);from=obj(from[key]);
      }
    }
  }
  for(const requirement of rows(op.security??doc.security))for(const name of Object.keys(requirement)){
    include(doc.swagger?['securityDefinitions',name]:['components','securitySchemes',name]);
  }
  const walked=new WeakSet<object>();
  while(pending.length){
    const node=pending.pop();
    if(!node || typeof node!=='object' || walked.has(node))continue;
    walked.add(node);
    const ref=obj(node).$ref;
    if(typeof ref==='string'){
      try{
        resolvePointer(doc,ref);
        const keys=decodeURIComponent(ref.slice(2)).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'));
        if(keys[0]?.startsWith('x-') || ['components','definitions','parameters','responses','securityDefinitions'].includes(keys[0]!))
          include(keys.slice(0,keys[0]==='components'?3:2));
        else warn('此引用需要完整来源文档：'+ref);
      }catch(e){warn(e instanceof Error?e.message:String(e));}
    }
    for(const child of Object.values(node))pending.push(child);
  }
  return JSON.stringify(result);
}

export function authOptions(doc:Fields,op:Fields,resolve:Resolve,base:string){
  const schemes=obj(doc.swagger?doc.securityDefinitions:obj(doc.components).securitySchemes);
  const security=op.security??doc.security;
  type Option={label:string;auth?:HttpAuth};
  if(!Array.isArray(security))return [] as Option[];
  if(!security.length)return [{label:'无需鉴权',auth:{kind:'none'}}] as Option[];
  return rows(security).flatMap((rule):Option|Option[]=>{
    const names=Object.keys(rule);
    if(!names.length)return {label:'无需鉴权',auth:{kind:'none'}};
    if(names.length!==1)return {label:names.join(' + ')};
    const label=names[0]!,variable=label.replace(/\W/g,'_').replace(/^(?=\d)/,'_')||'apiKey';
    const s=resolve(schemes[label]);
    const kind=str(s.scheme).toLowerCase();
    let auth:HttpAuth|undefined;
    if(s.type==='basic' || (s.type==='http' && kind==='basic'))auth={kind:'basic',usernameVariable:'apiUsername',passwordVariable:'apiPassword'};
    if(s.type==='http' && kind==='bearer')auth={kind:'bearer',variable};
    if(s.type==='apiKey' && s.in==='query')auth={kind:'queryApiKey',param:str(s.name),variable};
    if(s.type==='apiKey' && s.in==='header')auth={kind:'apiKey',header:str(s.name),variable};
    if(s.type==='oauth2'){
      const flows=obj(s.flows),cc=s.flow==='application'?s:obj(flows.clientCredentials),code=s.flow==='accessCode'?s:obj(flows.authorizationCode);
      const scope=Array.isArray(rule[label])?rule[label].join(' '):'';
      function endpoint(raw:unknown){
        const value=str(raw);
        if(value.includes('{{') || value.includes('://'))return value;
        return URL.canParse(value,base)?new URL(value,base).href:base.replace(/\/$/,'')+'/'+value.replace(/^\//,'');
      }
      const options:Option[]=[];
      if(cc.tokenUrl)options.push({label,auth:httpAuth.safeParse({kind:'oauth2',tokenUrl:endpoint(cc.tokenUrl),clientIdVariable:'clientId',clientSecretVariable:'clientSecret',scope}).data});
      if(code.authorizationUrl && code.tokenUrl)options.push({label:options.length?label+' · 浏览器登录':label,
        auth:httpAuth.safeParse({kind:'pkce',authorizationUrl:endpoint(code.authorizationUrl),tokenUrl:endpoint(code.tokenUrl),clientIdVariable:'clientId',redirectUri:defaultOAuthCallback,scope}).data});
      if(options.length)return options;
    }
    const parsed=httpAuth.safeParse(auth);
    return {label,auth:parsed.success?parsed.data:undefined};
  });
}
