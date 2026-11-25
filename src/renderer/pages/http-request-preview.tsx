import {useEffect,useState} from 'react';
import {parseTree,type Node as JsonNode} from 'jsonc-parser/lib/esm/main';
import type {HttpAuth} from '../../contracts/http-auth';
import type {HttpRequest} from '../../contracts/http-client';
import {maskHttpText,queryParts,restoreHttpPlaceholders,sensitiveKey} from '../../contracts/http-environment';
import {Dialog} from '../components/ui';
import {useHttpProject} from './http-project-context';

type Row={name:string;value:string;source:string};
type Pair=[string,string];
const hidden='••••';
const credentialField=(name:string)=>sensitiveKey(name) || /^(?:(?:proxy-)?authorization|(?:set-)?cookie)$/i.test(name);
const ref=(key:string)=>'{{'+key+'}}';

function authInfo(auth?:HttpAuth){
  switch(auth?.kind){
    case 'basic':return {name:'Basic Auth',value:ref(auth.usernameVariable)+' / '+ref(auth.passwordVariable)};
    case 'bearer':return {name:'Bearer',value:'Bearer '+ref(auth.variable)};
    case 'apiKey':case 'queryApiKey':return {name:'API Key',value:ref(auth.variable)};
    case 'oauth2':return {name:'OAuth 2.0 · 客户端凭据',value:'Bearer（发送时获取）'};
    case 'pkce':return {name:'OAuth 2.0 · 浏览器登录',value:'Bearer（登录会话）'};
    default:return {name:auth?'无需鉴权':'未配置鉴权',value:''};
  }
}

// Replace only sensitive values, retaining the original formatting and numeric precision.
function maskJson(text:string){
  const tree=parseTree(text),ranges:JsonNode[]=[];
  function walk(node:JsonNode){
    if(node.type==='property' && credentialField(String(node.children?.[0]?.value))){
      if(node.children?.[1])ranges.push(node.children[1]);
    }else node.children?.forEach(walk);
  }
  if(tree)walk(tree);
  for(const node of ranges.reverse())text=text.slice(0,node.offset)+'"'+hidden+'"'+text.slice(node.offset+node.length);
  return text;
}

function displayPairs(encoded:string,display:(key:string,value:string)=>string){
  return encoded.split('&').map(part=>{
    const entry=new URLSearchParams(part).entries().next().value;
    if(!entry)return part;
    const [name,value]=entry,safe=display(name,value);
    if(safe===value)return part;
    const encodedSafe=restoreHttpPlaceholders(encodeURIComponent(safe)).replaceAll(encodeURIComponent(hidden),hidden);
    return part.split('=',1)[0]+'='+encodedSafe;
  }).join('&');
}
function Rows({title,rows}:{title:string;rows:Row[]}){
  return <section><h3>{title}</h3>{rows.length?<table className="http-preview-table" aria-label={title}>
    <thead><tr><th>名称</th><th>值</th><th>来源</th></tr></thead><tbody>{rows.map((row,index)=>
      <tr key={index}><th scope="row">{row.name}</th><td>{row.value}</td><td>{row.source}</td></tr>)}</tbody></table>:<span className="http-muted">无</span>}</section>;
}

interface Props {
  request:HttpRequest;proxyUrl?:string;templateUrl:string;envName:string;envId:string|null;auth?:HttpAuth;authSource:string;
  secrets:string[];querySource:(name:string)=>string;headerSource:(name:string)=>string;
  binaryType?:string;close:()=>void;
}

export function RequestPreview({request,proxyUrl,templateUrl,envName,envId,auth,authSource,secrets,querySource,headerSource,binaryType,close}:Props){
  const {client}=useHttpProject();
  const address=new URL(request.url);
  const cookieTarget=address.origin+address.pathname;
  const explicitCookie=request.headers.some(([key])=>key.toLowerCase()==='cookie');
  const [cookie,setCookie]=useState<'loading'|'present'|'absent'|'error'>('loading');
  useEffect(()=>{
    if(explicitCookie)return;
    let active=true;
    client.previewCookies(envId,cookieTarget).then(found=>{if(active)setCookie(found?'present':'absent');},
      ()=>{if(active)setCookie('error');});
    return ()=>{active=false;};
  },[client,envId,cookieTarget,explicitCookie]);

  const info=authInfo(auth),credentialQuery=request.credentialQuery;
  const secretForms=[...new Set(secrets.flatMap(value=>[value,JSON.stringify(value).slice(1,-1),encodeURIComponent(value),new URLSearchParams([['',value]]).toString().slice(1)]))];
  const mask=(text:string)=>maskHttpText(text,secretForms);
  const field=(key:string,value:string)=>value && credentialField(key)?hidden:mask(value);
  const queryValue=(key:string,value:string)=>key===credentialQuery?info.value:field(key,value);
  const encoded=displayPairs(address.search.slice(1),queryValue);
  const target=restoreHttpPlaceholders(mask(address.origin+address.pathname)+(encoded?'?'+mask(encoded):''));
  const query:Row[]=[];
  const templateKeys=[...new URLSearchParams(queryParts(templateUrl).query).keys()];
  const pairs=[...address.searchParams];
  const offset=pairs.length-templateKeys.length-(credentialQuery?1:0);
  pairs.forEach(([key,value],index)=>query.push({name:mask(key),value:queryValue(key,value),
    source:key===credentialQuery?authSource:querySource(templateKeys[index-offset]??key)}));
  const headers:Row[]=[];
  for(const [name,value] of request.headers){
    const key=name.toLowerCase();
    if(key==='content-length' || (request.multipart && key==='content-type'))continue;
    const managed=key===request.credentialHeader?.toLowerCase();
    headers.push({name,value:managed?info.value || hidden:field(name,value),source:managed && auth?authSource:headerSource(name)});
  }
  if(auth?.kind==='oauth2' || auth?.kind==='pkce')headers.push({name:'Authorization',value:info.value,source:authSource});
  if(!explicitCookie && cookie==='present')headers.push({name:'Cookie',value:hidden,source:'环境 Cookie'});
  if(!headers.some(row=>row.name.toLowerCase()==='content-type')){
    const value=request.multipart?'multipart/form-data（发送时生成 boundary）':request.binary?binaryType || 'application/octet-stream':
      request.body || request.method==='POST'?'text/plain;charset=UTF-8':'';
    if(value)headers.push({name:'Content-Type',value,source:'自动'});
  }
  const mime=headers.find(row=>row.name.toLowerCase()==='content-type')?.value.split(';')[0]?.trim().toLowerCase();
  let body=request.body;
  if(mime==='application/x-www-form-urlencoded')body=displayPairs(body,field);
  else if(mime?.endsWith('json') || /^\s*[[{]/.test(body))body=maskJson(body);
  const form:Pair[]=(request.multipart??[]).map(part=>[part.name,part.kind==='file'?'文件 · '+field(part.name,part.hint??''):field(part.name,part.value)]);
  const dynamic=[target,body,...headers.map(row=>row.value),...form.map(pair=>pair[1])].some(value=>/\{\{\s*\$(guid|timestamp)\s*\}\}/.test(value));
  return <Dialog wide title="请求预览" closeLabel="关闭" onClose={close} footer={<button className="btn btn-secondary" onClick={close}>返回编辑</button>}>
    <div className="http-request-preview">
      <div className="http-preview-target"><div><strong>{request.method}</strong><span>{envName}</span></div><code>{target}</code><small>{proxyUrl?'经代理 '+proxyUrl:'直连'}</small></div>
      <div className="http-preview-auth"><h3>鉴权</h3><span>{info.name}</span><small>{authSource}</small></div>
      <Rows title="查询参数" rows={query}/><Rows title="请求头" rows={headers}/>
      {!explicitCookie && (cookie==='error' || cookie==='loading') && <small role="status">{cookie==='error'?'无法读取当前环境的 Cookie':'正在检查环境 Cookie…'}</small>}
      <section><h3>正文</h3>{request.multipart?<dl>{form.map(([key,value],i)=><div key={i}><dt>{mask(key)}</dt><dd>{value}</dd></div>)}</dl>:
        request.binary?<code>文件 · {mask(request.binary.hint??'')}</code>:body?<pre>{mask(body)}</pre>:<span className="http-muted">无正文</span>}</section>
      {dynamic && <small>动态变量在发送时生成。</small>}
    </div>
  </Dialog>;
}
