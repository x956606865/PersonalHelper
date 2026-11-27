import {httpProxyUrl} from './http-proxy';
import {z} from 'zod';
import {browserGrant,oauthEndpoint,type OAuthCredentials} from './http-oauth';
import {allowsHttpBody} from './http-method';
import type {AuthDraft} from './http-auth';
import type {HttpFolder,HttpRequest} from './http-client';

export const variableKey=z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const httpEnvironment=z.object({
  id:z.uuid(),name:z.string().trim().min(1).max(120),proxyUrl:httpProxyUrl.optional(),
  variables:z.array(z.object({key:variableKey,value:z.string().max(32768),secret:z.boolean(),enabled:z.boolean().optional()})).max(128),
}).refine(env=>new Set(env.variables.map(v=>v.key)).size===env.variables.length);
export type HttpEnvironment=z.infer<typeof httpEnvironment>;
export const sensitiveKey=(key:string)=>/token|password|secret|api[_-]?key/i.test(key);
export function protectEnvironment(env:HttpEnvironment,credentialKeys:ReadonlySet<string>):HttpEnvironment{
  const needsProtection=(v:HttpEnvironment['variables'][number])=>!v.secret && (credentialKeys.has(v.key) || sensitiveKey(v.key));
  if(!env.variables.some(needsProtection))return env;
  return {...env,variables:env.variables.map(v=>needsProtection(v)?{...v,secret:true}:v)};
}
export const credentialCookieName=(key:string)=>sensitiveKey(key) || /session|sid$|auth|csrf|xsrf|jwt|ticket/i.test(key);
export const dynamicKeys=['$guid','$timestamp'] as const;
export type DynamicKey=typeof dynamicKeys[number];

export function requestDynamicValues(){
  const values=new Map<DynamicKey,string>();
  return (key:DynamicKey)=>{
    let value=values.get(key);
    if(value===undefined){
      value=key==='$guid'?crypto.randomUUID():String(Math.floor(Date.now()/1000));
      values.set(key,value);
    }
    return value;
  };
}
const placeholder=/\{\{\s*([A-Za-z_][A-Za-z0-9_]*|\$guid|\$timestamp)\s*\}\}/g;

// Environment references can stand in for an address or a saved credential.
export function hasVariables(value:string){return /\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}/.test(value);}

export function isEnvironmentPath(url:string){
  return url.startsWith('/') && !url.startsWith('//');
}

export function inheritedBaseUrl(folderId:string|null|undefined,folders:Map<string,HttpFolder>,projectVariable?:string){
  for(let folder=folders.get(folderId??'');folder;folder=folders.get(folder.parentId??'')){
    if(folder.baseUrlVariable)return {variable:folder.baseUrlVariable,folder};
  }
  return {variable:projectVariable??'baseUrl',folder:undefined};
}

export function queryParts(value:string){
  const hash=value.indexOf('#');
  const fragment=hash<0?'':value.slice(hash);
  const address=hash<0?value:value.slice(0,hash);
  const mark=address.indexOf('?');
  return {base:mark<0?address:address.slice(0,mark),query:mark<0?'':address.slice(mark+1),fragment};
}

// Keep the raw encoding, order and multiplicity of all other query parameters.
export function withoutQueryParameters(url:string,names:string[]){
  if(!names.length)return url;
  const {base,query,fragment}=queryParts(url);
  if(!query)return url;
  const kept=query.split('&').filter(pair=>!names.includes(new URLSearchParams(pair).keys().next().value??'')).join('&');
  return base+(kept?'?'+kept:'')+fragment;
}

// Include the wire spelling when a response echoes a credential-bearing URL.
export function queryCredentialForms(url:string,name?:string){
  if(!name)return [];
  const parsed=URL.parse(url);
  if(!parsed)return [];
  return parsed.search.slice(1).split('&').flatMap(pair=>{
    const entry=new URLSearchParams(pair).entries().next().value;
    if(entry?.[0]!==name || !entry[1])return [];
    return [pair.slice(pair.indexOf('=')+1),new URLSearchParams([['',entry[1]]]).toString().slice(1)];
  });
}

export function encodeHttpPairs(pairs:[string,string][]){
  return restoreHttpPlaceholders(new URLSearchParams(pairs).toString());
}

export function restoreHttpPlaceholders(encoded:string){
  return encoded.replace(/%7B%7B(?:\+|%20)*([A-Za-z_][A-Za-z0-9_]*|%24(?:guid|timestamp))(?:\+|%20)*%7D%7D/gi,
    (_,key:string)=>'{{'+decodeURIComponent(key)+'}}');
}

export function withQuery(value:string,pairs:[string,string][]){
  const {base,fragment}=queryParts(value);
  const query=encodeHttpPairs(pairs);
  return base+(query?'?'+query:'')+fragment;
}

export function resolveHttpDraft(draft:AuthDraft,env?:HttpEnvironment,
  format?:(variable:HttpEnvironment['variables'][number],encoded:boolean,identity?:string)=>string|undefined,
  dynamic?:(key:DynamicKey)=>string){
  const variables=new Map(env?.variables.filter(v=>v.enabled!==false).map(v=>[v.key,v]));
  const missing=new Set<string>();
  const secrets=new Set<string>();
  function expand(text:string,query=false,credential=false,formatEncoded=query){
    return text.replace(placeholder,(token,key:string)=>{
      if(key.startsWith('$')){
        if(!dynamic)return token;
        const value=dynamic(key as DynamicKey);
        if(credential)secrets.add(value);
        return value;
      }
      const variable=variables.get(key);
      const protectedValue=credential || key===queryAuth?.variable || key===oauthAuth?.clientSecretVariable;
      const required=protectedValue || variable?.secret || sensitiveKey(key) || key===oauthAuth?.clientIdVariable || key===pkceAuth?.clientIdVariable;
      if(!variable || (!variable.value && required)){missing.add(key);return '';}
      const value=variable.value;
      if(protectedValue || variable.secret || sensitiveKey(key))secrets.add(value);
      return format?.(protectedValue?{...variable,secret:true}:variable,formatEncoded) ?? (query?encodeURIComponent(value):value);
    });
  }
  const {base,query,fragment}=queryParts(draft.url);
  // Match single braces only in the draft's path. The authority and {{environment}} have their own syntax.
  const {pausedForm:_pausedForm,pathParams,basicAuth,queryAuth,oauthAuth,pkceAuth,baseUrlVariable='baseUrl',...template}=draft;
  const values=new Map(pathParams),pathFields=new Map<string,string>();
  const prefix=base.match(/^(?:[^/]*:\/\/)?[^/]*/)?.[0]??'';
  let pathError='';
  const pathname=base.slice(prefix.length).split('/').map(segment=>{
    const filled=segment.replace(/(?<!\{)\{([A-Za-z_][\w.-]*)\}(?!\})/g,(token,key:string)=>{
      const value=values.get(key)??'';
      pathFields.set(key,value);
      if(!value){
        pathError ||= '请填写路径参数 '+key+'。';
        return token;
      }
      // Encode the complete segment after expanding its parts. cURL references
      // must apply URL encoding at execution time, when their value is available.
      const secret=sensitiveKey(key);
      if(secret && format){
        // Keep named credentials and generated values independent. A literal credential
        // fragment needs its own shell variable so it never travels in the clipboard.
        const parts=value.split(placeholder);
        if(parts.length===1)return format({key,value,secret},true,'path:'+key+':'+value)??encodeURIComponent(value);
        return parts.map((part,index)=>{
          if(index%2){
            if(variables.get(part)?.value==='')return '';
            return encodeURIComponent(expand('{{'+part+'}}',false,true,true));
          }
          if(/^(?:[-._~]|v\d+(?:\.\d+)*)*$/.test(part))return encodeURIComponent(part);
          const suffix=index===0?'prefix':index===parts.length-1?'suffix':'part_'+(index/2);
          return format({key:key+'_'+suffix,value:part,secret},true,'path:'+key+':'+index+':'+part)??encodeURIComponent(part);
        }).join('');
      }
      const materialized=expand(value,false,false,true);
      if(!materialized && !missing.size)pathError ||= '请填写路径参数 '+key+'。';
      const encoded=encodeURIComponent(materialized);
      if(secret){secrets.add(materialized);secrets.add(encoded);return encoded;}
      return format?.({key,value:materialized,secret},true)??encoded;
    });
    if(filled!==segment && (filled==='.' || filled==='..'))pathError='路径参数不能形成单独的 . 或 .. 路径段。';
    return filled;
  }).join('/');
  let address=expand(prefix+pathname);
  const relative=isEnvironmentPath(draft.url);
  if(relative){
    const raw=variables.get(baseUrlVariable)?.value?.trim();
    if(!raw)missing.add(baseUrlVariable);
    const baseUrl=raw && URL.parse(raw);
    if(raw && (!baseUrl || !/^https?:\/\//i.test(raw) || baseUrl.username || baseUrl.password || /[?#]/.test(raw))){
      pathError='请将当前环境的 '+baseUrlVariable+' 设为 HTTP 或 HTTPS 基址，可带路径前缀。';
    }
    const basePrefix=expand('{{'+baseUrlVariable+'}}').trim().replace(/\/+$/,'');
    if(variables.get(baseUrlVariable)?.secret && basePrefix)secrets.add(basePrefix);
    address=basePrefix+address;
  }
  const incompleteAddress=missing.size>0;
  const queryText=expand(query,true);
  let url=address+(query?'?'+queryText:'')+expand(fragment);
  if(queryAuth){
    const parts=queryParts(withoutQueryParameters(url,[queryAuth.param]));
    const value=expand('{{'+queryAuth.variable+'}}',true,true);
    url=parts.base+'?'+(parts.query?parts.query+'&':'')+encodeURIComponent(queryAuth.param)+'='+value+parts.fragment;
  }
  let target='',preview='';
  try{
    const parsed=new URL(url);
    if(!incompleteAddress && !parsed.username && !parsed.password && ['http:','https:'].includes(parsed.protocol)){
      target=parsed.host;
      if((pathFields.size || relative) && !pathError && !missing.size){
        parsed.hash='';
        preview=parsed.href;
        // Preserve query order and escaping while masking credential values in the preview.
        const mark=preview.indexOf('?');
        if(mark>=0)preview=preview.slice(0,mark+1)+preview.slice(mark+1).split('&').map(pair=>{
          const key=new URLSearchParams(pair).keys().next().value;
          return key && (key===queryAuth?.param || sensitiveKey(key))?pair.split('=',1)[0]+'=••••':pair;
        }).join('&');
        preview=maskHttpText(preview,[...secrets].flatMap(value=>[value,encodeURIComponent(value)]));
      }
    }
  }catch{/* The URL may still be under edit. */}
  const headers:HttpRequest['headers']=draft.headers.filter(([key,value])=>key || value).map(([key,value])=>{
    if(key.toLowerCase()==='cookie'){
      const parts=value.split(';').map(part=>{
        const equals=part.indexOf('=');
        return expand(part,false,equals<0 || credentialCookieName(part.slice(0,equals).trim()));
      });
      return [key,parts.join(';')];
    }
    return [key,expand(value,false,key.toLowerCase()===draft.credentialHeader?.toLowerCase() || sensitiveKey(key) || /^(?:proxy-)?authorization$/i.test(key))];
  });
  let authError='';
  let oauth:OAuthCredentials|undefined;
  if(oauthAuth){
    oauth={tokenUrl:expand(oauthAuth.tokenUrl),scope:expand(oauthAuth.scope).trim(),
      clientId:expand('{{'+oauthAuth.clientIdVariable+'}}'),clientSecret:expand('{{'+oauthAuth.clientSecretVariable+'}}',false,true)};
    if(!missing.size && !oauthEndpoint(oauth.tokenUrl))authError='Token URL 需要 HTTPS 地址，本机调试也可使用回环 HTTP 地址。';
  }
  const browser=pkceAuth?browserGrant.safeParse({authorizationUrl:expand(pkceAuth.authorizationUrl),tokenUrl:expand(pkceAuth.tokenUrl),
    clientId:expand('{{'+pkceAuth.clientIdVariable+'}}'),scope:expand(pkceAuth.scope).trim(),redirectUri:pkceAuth.redirectUri}):undefined;
  if(browser && !browser.success && !missing.size)authError='请检查授权地址、Token URL 和本机回调地址。';
  if(basicAuth){
    const user=variables.get(basicAuth.usernameVariable),password=variables.get(basicAuth.passwordVariable);
    if(!user?.value)missing.add(basicAuth.usernameVariable);
    if(!password)missing.add(basicAuth.passwordVariable);
    if(user?.value && password){
      if(user.value.includes(':'))authError='Basic Auth 用户名不能含有冒号。';
      else if(/[\x00-\x1f\x7f]/.test(user.value+password.value))authError='Basic Auth 凭据不能含有控制字符。';
      else{
        const bytes=new TextEncoder().encode(user.value+':'+password.value);
        const encoded=btoa(Array.from(bytes,byte=>String.fromCharCode(byte)).join(''));
        headers.push(['Authorization','Basic '+encoded]);
        if(password.value)secrets.add(password.value);
        if(user.secret)secrets.add(user.value);
      }
    }
  }
  const form=headers.some(([key,value])=>key.toLowerCase()==='content-type' && value.split(';')[0]?.trim().toLowerCase()==='application/x-www-form-urlencoded');
  const body=allowsHttpBody(draft.method)?expand(draft.body,form):'';
  const multipart=allowsHttpBody(draft.method)?draft.multipart?.filter(part=>!part.disabled).map(part=>part.kind==='text'
    ?{kind:part.kind,name:part.name,mediaType:part.mediaType,value:expand(part.value)}
    :{kind:part.kind,name:part.name,hint:part.hint,mediaType:part.mediaType}):undefined;
  const binary=allowsHttpBody(draft.method) && draft.binary?{hint:draft.binary.hint}:undefined;
  return {request:{...template,url,headers,body,multipart,binary,credentialQuery:queryAuth?.param},oauth,browserGrant:browser?.data,pathFields,pathError,authError,preview,target,missing:[...missing],secrets:[...secrets]};
}

export function maskHttpText(text:string,secrets:string[]){
  for(const value of [...secrets].sort((a,b)=>b.length-a.length)){
    if(value)text=text.replaceAll(value,'••••');
  }
  return text;
}
