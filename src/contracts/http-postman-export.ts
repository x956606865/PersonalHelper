import {inheritedQuery,withQueryDefaults,type QueryDefault} from './http-query-defaults';
import {archiveValues,credentialVariables} from './http-archive-values';
import {folderAuthChain,authHeaderName,managedQueryNames,type HttpAuth} from './http-auth';
import type {HttpFolder,HttpRequest,PausedRows,SavedRequest,ProjectPolicy} from './http-client';
import {encodeHttpPairs,inheritedBaseUrl,isEnvironmentPath,queryParts,type HttpEnvironment} from './http-environment';
import {folderHeaders,withFolderHeaders} from './http-folder-headers';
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
    case 'pkce':return {type:'oauth2',oauth2:[attribute('grant_type','authorization_code_with_pkce'),attribute('authUrl',auth.authorizationUrl),
      attribute('accessTokenUrl',auth.tokenUrl),attribute('clientId',ref(auth.clientIdVariable)),attribute('redirect_uri',auth.redirectUri),attribute('scope',auth.scope),attribute('challengeAlgorithm','S256')]};
    case 'oauth2':return {type:'oauth2',oauth2:[attribute('grant_type','client_credentials'),attribute('accessTokenUrl',auth.tokenUrl),
      attribute('clientId',ref(auth.clientIdVariable)),attribute('clientSecret',ref(auth.clientSecretVariable)),attribute('scope',auth.scope),attribute('client_authentication','header')]};
    case 'basic':return {type:'basic',basic:[attribute('username',ref(auth.usernameVariable)),attribute('password',ref(auth.passwordVariable))]};
    case 'bearer':return {type:'bearer',bearer:[attribute('token',ref(auth.variable))]};
    case 'queryApiKey':return {type:'apikey',apikey:[attribute('in','query'),attribute('key',auth.param),attribute('value',ref(auth.variable))]};
    case 'apiKey':return {type:'apikey',apikey:[attribute('in','header'),attribute('key',auth.header),attribute('value',ref(auth.variable))]};
  }
}

type Values=ReturnType<typeof archiveValues>;
function rows(pairs:Pair[],values:Values,paused:PausedRows['query']=[]):Row[]{
  const result:Row[]=pairs.map(([key,value])=>({key,value:values.field(key,value)}));
  for(const {index,pair:[key,value]} of paused)result.splice(index,0,{key,value:values.field(key,value),disabled:true});
  return result;
}

function serializeRequest(request:HttpRequest,auth:HttpAuth|undefined,paused:PausedRows|undefined,values:Values,policies:(HttpAuth|undefined)[]){
  const {base,query,fragment}=queryParts(request.url);
  const parts=/^(?:(https?):\/\/)?([^/]+)(\/.*)?$/i.exec(values.text(isEnvironmentPath(base)?ref(request.baseUrlVariable??'baseUrl')+base:base));
  if(!parts)throw new Error('请检查已保存的请求地址。');
  const [,protocol,authority,pathname='']=parts;
  const [,host,port]=/^(.*?)(?::(\d+))?$/.exec(authority!)!;
  const path=pathname.slice(1).replace(/(^|\/)\{([\w.-]+)\}(?=\/|$)/g,'$1:$2').split('/');
  const managed=managedQueryNames(policies);
  const queryRows=rows([...new URLSearchParams(query)],values,paused?.query).filter(row=>!managed.includes(row.key));
  const encoded=encodeHttpPairs(queryRows.filter(r=>!r.disabled).map(r=>[r.key,r.value]));
  const raw=(protocol?protocol+'://':'')+authority+(pathname?'/'+path.join('/'):'')+(encoded?'?'+encoded:'')+values.text(fragment);
  const url={raw,protocol,host,path:pathname?path:undefined,port,hash:values.text(fragment.slice(1))||undefined,query:queryRows,
    variable:rows(request.pathParams??[],values)};
  const managedHeader=authHeaderName(policies.find(policy=>policy!==undefined))?.toLowerCase();
  const header=rows(request.headers,values,paused?.headers).filter(row=>row.key.toLowerCase()!==managedHeader);
  const mime=request.headers.find(([k])=>k.toLowerCase()==='content-type')?.[1].split(';')[0]?.trim().toLowerCase();
  let body;
  if(request.binary)body={mode:'file',file:{src:request.binary.hint?.split(/[/\\]/).pop()??''}};
  else if(request.multipart)body={mode:'formdata',formdata:request.multipart.map(p=>p.kind==='file'?
    {disabled:p.disabled,key:p.name,type:'file',src:p.hint?.split(/[/\\]/).pop()??'',contentType:p.mediaType}:{disabled:p.disabled,key:p.name,type:'text',contentType:p.mediaType,value:values.field(p.name,p.mediaType?values.body(p.value):p.value)})};
  else if(mime==='application/x-www-form-urlencoded')body={mode:'urlencoded',urlencoded:rows([...new URLSearchParams(request.body)],values,request.pausedForm)};
  else if(request.body || mime)body={mode:'raw',raw:values.body(request.body),options:mime?.includes('json')?{raw:{language:'json'}}:undefined};
  return {method:request.method,url,header,auth:postmanAuth(auth),body};
}

export function exportPostmanFolder(id:string,folders:HttpFolder[],entries:SavedRequest[],environments:HttpEnvironment[],projectQuery:QueryDefault[]=[],project:ProjectPolicy={}){
  const byId=new Map(folders.map(f=>[f.id,f]));
  const folder=byId.get(id);
  if(!folder)throw new Error('找不到要导出的文件夹。');
  const values=archiveValues(credentialVariables(environments,[project.auth,...folders.map(f=>f.auth),...entries.map(e=>e.auth)]));
  let skipped=0,count=0;
  function branch(folder:HttpFolder):Item{
    const item=folders.filter(f=>f.parentId===folder.id).sort((a,b)=>a.name.localeCompare(b.name)).map(branch);
    const inherited=[...folderAuthChain(folder.id,byId).map(f=>f.auth),project.auth];
    const query=inheritedQuery(projectQuery,folder.id,byId);
    const baseUrlVariable=inheritedBaseUrl(folder.id,byId,project.baseUrlVariable).variable;
    const defaults=folderHeaders(folder.id,byId,project);
    for(const entry of entries){
      if(entry.folderId!==folder.id)continue;
      if(entry.kind==='websocket'){skipped++;continue;}
      const template={...entry.request,baseUrlVariable:entry.request.baseUrlVariable??baseUrlVariable};
      const request=serializeRequest(withFolderHeaders(withQueryDefaults(template,entry.paused?.query??[],query),entry.paused?.headers??[],defaults),entry.auth,entry.paused,values,[entry.auth,...inherited]);
      const response=(entry.examples??[]).map(example=>{
        const draft=applyExample(template,example);
        const originalRequest=serializeRequest(withFolderHeaders(withQueryDefaults(draft,example.pausedQuery??[],query),example.source?[]:entry.paused?.headers??[],defaults),example.source?example.source.auth:entry.auth,{query:example.pausedQuery??[],headers:example.source?[]:entry.paused?.headers??[]},values,[example.source?.auth,entry.auth,...inherited]);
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
    auth:postmanAuth(project.auth),info:{name:folder.name,schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:[root],
  }};
}
