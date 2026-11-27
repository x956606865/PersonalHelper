import {insomniaEnvironments} from './environments';
import {defaultOAuthCallback} from '../http-oauth';
import {httpAuth,type HttpAuth} from '../http-auth';
import type {HttpRequest,RequestExample} from '../http-client';
import {allowsHttpBody} from '../http-method';
import {httpEnvironment,variableKey,queryParts,type HttpEnvironment} from '../http-environment';
import {active,appendQuery,draft,ImportPreview,literal,obj,pairs,pausedQueryRows,rows,setForm,setHeader,str,type Fields} from './common';

function colonParams(url:string){
  const {base,query,fragment}=queryParts(url);
  return base.replace(/\/:([\w.-]+)(?=\/|$)/g,'/{$1}')+(query?'?'+query:'')+fragment;
}
function bearer(request:HttpRequest,auth:Fields,preview:ImportPreview){
  const kind=str(auth.type);
  if(kind==='bearer'){
    const token=str(auth.token)||str(rows(auth.bearer).find(x=>x.key==='token')?.value)||'{{token}}';
    setHeader(request,'Authorization','Bearer '+token);
  }else if(kind && !['none','noauth','inherit'].includes(kind))preview.warnings.add('请在发送前配置 '+kind+' 鉴权。');
}

function postmanAuth(data:Fields):HttpAuth|undefined{
  const type=str(data.type);
  const attributes=new Map(pairs(data[type]));
  const variable=(key:string)=>/^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(attributes.get(key)??'')?.[1];
  const value=type==='noauth'?{kind:'none'}:type==='bearer'?{kind:'bearer',variable:variable('token')}:
    type==='oauth2' && attributes.get('grant_type')==='authorization_code_with_pkce'?
      {kind:'pkce',authorizationUrl:attributes.get('authUrl'),tokenUrl:attributes.get('accessTokenUrl'),clientIdVariable:variable('clientId'),
        scope:attributes.get('scope')??'',redirectUri:attributes.get('redirect_uri')||defaultOAuthCallback}:
    type==='oauth2' && attributes.get('grant_type')==='client_credentials' && (attributes.get('client_authentication')??'header')==='header'?
      {kind:'oauth2',tokenUrl:attributes.get('accessTokenUrl'),clientIdVariable:variable('clientId'),clientSecretVariable:variable('clientSecret'),scope:attributes.get('scope')??''}:
    type==='basic'?{kind:'basic',usernameVariable:variable('username'),passwordVariable:variable('password')}:
    type==='apikey' && attributes.get('in')==='query'?{kind:'queryApiKey',param:attributes.get('key'),variable:variable('value')}:
    type==='apikey' && attributes.get('in')==='header'?{kind:'apiKey',header:attributes.get('key'),variable:variable('value')}:undefined;
  return httpAuth.safeParse(value).data;
}

function postmanRequest(raw:unknown,inherited:Fields,preview:ImportPreview){
  const data=obj(raw),url=obj(data.url);
  const hosts=Array.isArray(url.host)?url.host.join('.'):str(url.host);
  const pathname=Array.isArray(url.path)?url.path.join('/'):str(url.path);
  let address=str(data.url)||str(url.raw);
  if(!address && hosts)address=(url.protocol?url.protocol+'://':'')+hosts+(url.port?':'+url.port:'')+(pathname?'/'+pathname:'');
  if(Array.isArray(url.query)){
    const {base,fragment}=queryParts(address);
    address=appendQuery(base+fragment,pairs(url.query));
  }
  const request=draft(data.method??'GET',colonParams(typeof raw==='string'?raw:address));
  request.headers=pairs(data.header);request.pathParams=pairs(url.variable);
  const auth=obj(data.auth??inherited);
  if(!postmanAuth(auth))bearer(request,auth,preview);
  const body=obj(data.body);
  if(body.mode==='raw'){
    request.body=str(body.raw);
    if(obj(obj(body.options).raw).language==='json')setHeader(request,'Content-Type','application/json');
  }else if(body.mode==='urlencoded' || body.mode==='formdata'){
    setForm(request,body[body.mode],body.mode==='formdata'?'multipart/form-data':'application/x-www-form-urlencoded');
  }else if(body.mode==='file'){
    request.binary={hint:str(obj(body.file).src).split(/[/\\]/).pop()||undefined};
  }else if(body.mode && body.mode!=='none')throw new Error('未支持的正文格式 '+body.mode);
  return request;
}

export function readPostman(doc:Fields){
  const preview=new ImportPreview('Postman Collection');
  if(rows(doc.variable).length)preview.warnings.add('集合变量需在工作台环境中配置。');
  function visit(items:unknown,path:string[],inherited:Fields){
    for(const item of rows(items)){
      const name=str(item.name);
      if(rows(item.event).length)preview.warnings.add('集合脚本不会导入。');
      if(Array.isArray(item.item)){
        const groups=[...path,name],policy=postmanAuth(obj(item.auth));
        if(policy)preview.folderAuth.set(JSON.stringify(groups),policy);
        if(!item.item.length && groups.every(g=>g.trim() && g.length<=120))preview.emptyFolders.push(groups);
        visit(item.item,groups,obj(item.auth??inherited));continue;
      }
      const candidate=preview.add(name,path,()=>postmanRequest(item.request,inherited,preview));
      if(!candidate)continue;
      const data=obj(item.request);
      candidate.auth=postmanAuth(obj(data.auth));
      candidate.inheritedAuth=postmanAuth(inherited);
      const paused={query:pausedQueryRows(obj(data.url).query),headers:pausedQueryRows(data.header)};
      if(paused.query.length || paused.headers.length)candidate.paused=paused;
      for(const row of rows(item.response)){
        const hasResponse=['code','status','header','body'].some(key=>row[key]!=null);
        const response=hasResponse?{status:typeof row.code==='number'?row.code:undefined,statusText:str(row.status),
          headers:pairs(row.header),body:str(row.body)}:undefined;
        let source:RequestExample['source'];
        const example=preview.addExample(candidate,str(row.name),()=>{
          const original=row.originalRequest?postmanRequest(row.originalRequest,inherited,preview):candidate.request;
          const endpoint=queryParts(candidate.request.url),actual=queryParts(original.url);
          const path=endpoint.base.split('/'),segments=actual.base.split('/');
          const values=new Map(original.pathParams);
          const sameRoute=original.method===candidate.request.method && path.length===segments.length && path.every((segment,i)=>{
            if(segment===segments[i])return true;
            const key=/^\{([\w.-]+)\}$/.exec(segment)?.[1];
            if(!key)return false;
            values.set(key,decodeURIComponent(segments[i]!));return true;
          });
          if(row.originalRequest && (!sameRoute || obj(row.originalRequest).auth)){
            const auth=postmanAuth(obj(obj(row.originalRequest).auth??data.auth??inherited));
            source={method:original.method,url:(sameRoute?endpoint.base:actual.base)+actual.fragment,headers:original.headers,auth};
          }
          return sameRoute?{...original,pathParams:[...values]}:original;
        },response,pausedQueryRows(obj(obj(row.originalRequest??item.request).url).query));
        if(example && source)example.source=source;
      }
    }
  }
  visit(doc.item,[],obj(doc.auth));
  return preview;
}

export function readHar(doc:Fields){
  const preview=new ImportPreview('HAR');
  for(const entry of rows(obj(doc.log).entries)){
    const r=obj(entry.request),url=str(r.url),location=URL.parse(url);
    preview.add(location?.pathname??url,[location?.host??''],()=>{
      const request=draft(r.method,url);
      request.headers=pairs(r.headers).filter(([key])=>!key.startsWith(':') && !/^(content-length|host)$/i.test(key));
      setHeader(request,'Cookie',pairs(r.cookies).map(([key,value])=>key+'='+value).join('; '));
      const post=obj(r.postData);
      const mime=str(post.mimeType);
      if(Array.isArray(post.params))setForm(request,post.params,mime);
      else if(allowsHttpBody(request.method)){request.body=str(post.text);setHeader(request,'Content-Type',mime);}
      return request;
    });
  }
  return preview;
}

const insomniaVars=(value:string)=>value.replace(/\{\{\s*_\.([\w]+)\s*\}\}/g,'{{$1}}');
export function readInsomnia(doc:Fields){
  const preview=new ImportPreview('Insomnia');
  insomniaEnvironments(preview,doc);
  function add(item:Fields,path:string[]){
    preview.add(str(item.name),path,()=>{
      if(item.method===undefined)throw new Error('仅支持 HTTP 请求');
      const request=draft(item.method,colonParams(insomniaVars(str(item.url))));
      request.url=appendQuery(request.url,pairs(item.parameters).map(([k,v])=>[k,insomniaVars(v)]));
      request.pathParams=pairs(item.pathParameters);
      request.headers=pairs(item.headers).map(([k,v])=>[k,insomniaVars(v)]);
      const body=obj(item.body),mime=str(body.mimeType);
      if(Array.isArray(body.params))setForm(request,body.params,mime);
      else{request.body=str(body.text);setHeader(request,'Content-Type',mime);}
      request.body=insomniaVars(request.body);
      bearer(request,obj(item.authentication),preview);
      request.headers=request.headers.map(([k,v])=>[k,insomniaVars(v)]);
      return request;
    });
  }
  if(Array.isArray(doc.resources)){
    const resources=rows(doc.resources),groups=new Map(resources.filter(r=>r._type==='request_group').map(r=>[r._id,r]));
    for(const item of resources.filter(r=>r._type==='request')){
      const path:string[]=[],seen=new Set<unknown>();
      let parent=groups.get(item.parentId);
      while(parent && !seen.has(parent._id)){seen.add(parent._id);path.unshift(str(parent.name));parent=groups.get(parent.parentId);}
      add(item,path);
    }
  }else{
    function visit(items:unknown,path:string[]){
      for(const item of rows(items)){
        if(Array.isArray(item.children))visit(item.children,[...path,str(item.name)]);
        else add(item,path);
      }
    }
    visit(doc.collection,[]);
  }
  return preview;
}

export function readApifox(doc:Fields){
  const preview=new ImportPreview('Apifox');
  const environments=rows(doc.environments);
  const serviceKeys=new Map<string,string>();
  const names=new Set(environments.flatMap(env=>rows(env.variables).map(v=>str(v.name??v.key))));
  function serviceKey(id:string){
    if(!id || id==='default')return 'baseUrl';
    let key=serviceKeys.get(id);
    if(!key){
      key='baseUrl_'+id.replace(/[^A-Za-z0-9_]/g,'_');
      while(names.has(key))key+='_';
      names.add(key);serviceKeys.set(id,key);
    }
    return key;
  }
  const servers=rows(obj(doc.projectSetting).servers);
  function visit(items:unknown,path:string[],parentServer=''){
    for(const item of rows(items)){
      const server=String(item.serverId || parentServer);
      if(item.api){
        const api=obj(item.api),params=obj(api.parameters),body=obj(api.requestBody);
        function requestFor(p:Fields,payload:Fields){
          const route=str(api.path);
          const key=serviceKey(String(api.serverId || server));
          const request=draft(api.method,appendQuery(route,pairs(p.query)));
          if(route.startsWith('/'))request.baseUrlVariable=key;
          request.pathParams=pairs(p.path);request.headers=pairs(p.header);
          const mime=payload.type==='json'?'application/json':str(payload.type);
          if(mime==='multipart/form-data' || mime==='application/x-www-form-urlencoded')setForm(request,payload.parameters,mime);
          else if(mime && mime!=='none'){
            setHeader(request,'Content-Type',mime);
            const first=rows(payload.examples)[0];
            request.body=literal(payload.data??payload.sampleValue??payload.example??first?.value??first?.data??obj(payload.jsonSchema).example);
          }
          return request;
        }
        const candidate=preview.add(str(api.name??item.name),path,()=>requestFor(params,body));
        if(candidate){
          for(const row of rows(api.cases??item.cases)){
            preview.addExample(candidate,str(row.name),()=>requestFor({...params,...obj(row.parameters)},
              row.requestBody?{...body,...obj(row.requestBody)}:body),undefined,pausedQueryRows(obj(row.parameters).query??params.query));
          }
          for(const row of rows(api.responseExamples)){
            const definition=rows(api.responses).find(r=>r.id===row.responseId);
            const code=Number(definition?.code);
            preview.addExample(candidate,str(row.name??row.oasKey),()=>candidate.request,{headers:[],
              status:Number.isInteger(code)?code:undefined,body:literal(row.data)});
          }
          for(const row of rows(body.examples)){
            preview.addExample(candidate,str(row.name??row.summary??row.oasKey??row.key),()=>({...candidate.request,body:literal(row.value??row.data)}));
          }
        }
      }
      if(Array.isArray(item.items))visit(item.items,[...path,str(item.name)],server);
    }
  }
  visit(doc.apiCollection,[]);
  const defaultModule=String(servers.find(s=>s.id==='default')?.moduleId??'');
  for(const env of environments){
    const urls=obj(env.baseUrls);
    for(const [id,url] of Object.entries(urls)){
      if(id!==defaultModule && !(url===env.baseUrl && !servers.length))serviceKey(id);
    }
  }
  for(const env of environments){
    const name=str(env.name).trim();
    const urls=obj(env.baseUrls);
    const address=str(env.baseUrl)||str(urls.default)||str(urls[defaultModule])||(Object.keys(urls).length===1?str(Object.values(urls)[0]):'');
    const variables=new Map<string,HttpEnvironment['variables'][number]>();
    for(const row of rows(env.variables)){
      const key=str(row.name??row.key);
      if(!variableKey.safeParse(key).success){
        preview.warnings.add('环境「'+name+'」含有不支持的变量名，已跳过该变量。');continue;
      }
      const value=literal(row.value??'') || literal(row.initialValue);
      variables.set(key,{key,value,secret:[row.securityType,row.type].some(type=>str(type).toLowerCase()==='secret'),enabled:row.enabled!==false});
    }
    if(address || !variables.has('baseUrl'))variables.set('baseUrl',{key:'baseUrl',value:address,secret:false});
    for(const [id,key] of serviceKeys){
      variables.set(key,{key,value:str(urls[id]),secret:false});
      if(!urls[id])preview.warnings.add('环境「'+name+'」缺少服务 '+id+' 的地址，请补充 '+key+'。');
    }
    const result=httpEnvironment.safeParse({id:crypto.randomUUID(),name,variables:[...variables.values()]});
    if(result.success)preview.environments.push(result.data);
    else preview.warnings.add('环境「'+name+'」未导入，请检查环境名称、变量数量和长度。');
  }
  return preview;
}

export function readYapi(groups:unknown[]){
  const preview=new ImportPreview('YApi');
  for(const group of rows(groups))for(const api of rows(group.list)){
    preview.add(str(api.title),[str(group.name)],()=>{
      const request=draft(api.method,appendQuery('{{baseUrl}}'+str(api.path),pairs(api.req_query)));
      request.headers=pairs(api.req_headers);request.pathParams=pairs(api.req_params);
      if(api.req_body_type==='form'){
        const file=active(api.req_body_form).some(p=>p.type==='file');
        setForm(request,api.req_body_form,file?'multipart/form-data':'application/x-www-form-urlencoded');
      }else if(!api.req_body_is_json_schema){
        request.body=str(api.req_body_other);
        if(api.req_body_type==='json')setHeader(request,'Content-Type','application/json');
      }else preview.warnings.add('YApi JSON Schema 需在发送前填写实际正文。');
      return request;
    });
  }
  return preview;
}
