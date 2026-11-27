import type {AuthDraft} from './http-auth';
import {httpRequest} from './http-client';
import {isEnvironmentPath,queryParts,resolveHttpDraft,sensitiveKey,type DynamicKey,type HttpEnvironment} from './http-environment';
import {quoteShellArgument as quote} from './terminal-shell-argument';

type Upload={path:string;type:string};
type Encoding=''|'url'|'json';

export function copyableCurl(draft:AuthDraft,env?:HttpEnvironment,uploads:Upload[]=[],hasSessionCookie=false){
  const actual=resolveHttpDraft(draft,env);
  if(actual.authError)throw new Error(actual.authError);
  if(actual.pathError)throw new Error(actual.pathError);
  if(actual.missing.length || !httpRequest.safeParse(actual.request).success)throw new Error('请检查请求地址、变量和请求头。');
  const prefix='reicurl'+crypto.randomUUID().replaceAll('-','');
  const bindings=new Map<string,string>();
  const markers=new Map<string,{name:string;encoding:Encoding}>();
  function bindingName(key:string,identity=key){
    let name=bindings.get(identity);
    if(!name){
      const base=key.toLowerCase()==='token'?'API_TOKEN':key.replace(/[^A-Za-z0-9_]/g,'_').toUpperCase();
      name=/^[0-9]/.test(base)?'HTTP_'+base:base;
      const used=new Set(bindings.values());
      while(used.has(name))name+='_';
      bindings.set(identity,name);
    }
    return name;
  }
  function reference(key:string,encoding:Encoding='',identity=key){
    const name=bindingName(key,identity);
    const marker=prefix+'x'+markers.size+'z';
    markers.set(marker,{name,encoding});return marker;
  }
  // Use opaque text until credential redaction is finished. Only non-secret arguments
  // become shell references, so a mixed literal credential is still redacted in full.
  const dynamicMarkers=new Map<string,DynamicKey>();
  const generated=new Map<string,DynamicKey>();
  function dynamicMarker(key:DynamicKey){
    const marker='reidynamic'+prefix.slice('reicurl'.length)+key.slice(1);
    dynamicMarkers.set(marker,key);
    return marker;
  }
  const {basicAuth,oauthAuth,pkceAuth,...template}=draft;
  const {request}=resolveHttpDraft(template,env,(v,encoded,identity)=>{
    if(!v.secret && !sensitiveKey(v.key) && v.key!==basicAuth?.passwordVariable && v.key!==oauthAuth?.clientSecretVariable)return;
    return reference(v.key,encoded?'url':'',identity);
  },dynamicMarker);
  if(oauthAuth || pkceAuth)request.headers.push(['Authorization','Bearer '+reference('ACCESS_TOKEN')]);
  function credential(value:string,key:string){
    return !value || value.includes(prefix)?value:reference(key,'',key+'='+value);
  }
  function protectPairs(pairs:string){
    return pairs.split('&').map(pair=>{
      const entry=new URLSearchParams(pair).entries().next().value;
      const index=pair.indexOf('=');
      if(!entry || index<0 || !sensitiveKey(entry[0]) || !entry[1] || pair.includes(prefix))return pair;
      return pair.slice(0,index+1)+reference(entry[0],'url',entry[0]+'='+entry[1]);
    }).join('&');
  }
  function protectJson(body:string){
    // Replace only the string value so all surrounding JSON whitespace stays verbatim.
    return body.replace(/("(?:[^"\\]|\\.)*")(\s*:\s*)("(?:[^"\\]|\\.)*")/g,(pair,keyText:string,separator:string,valueText:string)=>{
      const key:string=JSON.parse(keyText);
      if(!sensitiveKey(key) || valueText==='""' || valueText.includes(prefix))return pair;
      const marker=reference(key,'json',key+'='+JSON.parse(valueText));
      return keyText+separator+'"'+marker+'"';
    });
  }
  const args=['curl','--disable','--globoff'];
  if(env?.proxyUrl)args.push('--proxy',quote(env.proxyUrl),'--noproxy',quote(''));
  const imports=new Set<string>();
  function argument(option:string,value:string,quotedFormValue=false){
    if(value.includes('\0'))throw new Error('命令行参数无法包含 NUL 字符。');
    for(const [marker,key] of dynamicMarkers){
      if(!value.includes(marker))continue;
      const variable='REI_'+key.slice(1).toUpperCase();
      generated.set(bindingName(variable,key),key);
      value=value.replaceAll(marker,reference(variable,'',key));
    }
    const pieces=value.split(new RegExp('('+prefix+'x[0-9]+z)','g'));
    const encoded=pieces.some(piece=>markers.has(piece) && (quotedFormValue || markers.get(piece)?.encoding));
    if(encoded){
      // curl imports the variable from the executing shell and applies the requested encoding there.
      args.push('--expand-'+option,quote(pieces.map(piece=>{
        const ref=markers.get(piece);
        if(!ref)return piece.replaceAll('{{','\\{{');
        imports.add(ref.name);return '{{'+ref.name+(ref.encoding?':'+ref.encoding:'')+(quotedFormValue?':json':'')+'}}';
      }).join('')));
    }else{
      args.push('--'+option,pieces.filter(Boolean).map(piece=>{
        const ref=markers.get(piece);
        return ref?'"${'+ref.name+':?请先设置 '+ref.name+'}"':quote(piece);
      }).join('') || "''");
    }
  }
  if(basicAuth){
    // Let curl construct the header at runtime. A defined empty password is valid.
    const userName=bindingName(basicAuth.usernameVariable),passwordName=bindingName(basicAuth.passwordVariable);
    args.push('--user','"${'+userName+':?请先设置 '+userName+'}:${'+passwordName+'?请先设置 '+passwordName+'}"');
  }
  const implicitMethod=['GET','POST','HEAD'].includes(request.method);
  if(request.followRedirects){
    if(request.headers.some(([key])=>sensitiveKey(key) || /^proxy-authorization$/i.test(key) || (key.toLowerCase()===request.credentialHeader?.toLowerCase() && !/^authorization$/i.test(key))))
      throw new Error('cURL 会把自定义凭据头转发给重定向站点。请关闭跟随重定向后复制。');
    args.push(implicitMethod?'--location':'--follow','--max-redirs','20','--proto-redir','=http,https');
  }
  if(request.timeoutSeconds!==undefined)args.push('--max-time',String(request.timeoutSeconds));
  if(request.method==='HEAD')args.push('--head');
  else if(!request.followRedirects || !implicitMethod)args.push('--request',request.method);
  const {base,query,fragment}=queryParts(request.url);
  const address=base+(query?'?'+protectPairs(query):'')+fragment;
  const baseMarker=isEnvironmentPath(template.url)?[...markers.keys()].find(marker=>base.startsWith(marker+'/')):undefined;
  if(baseMarker){
    // Serialize the path without embedding the protected environment base in the command.
    const origin='https://example.invalid';
    argument('url',baseMarker+new URL(origin+address.slice(baseMarker.length)).href.slice(origin.length));
  }else argument('url',new URL(address).href);
  let formEncoded=false,hasType=false;
  for(const [key,raw] of request.headers){
    if(/^content-length$/i.test(key) || (request.multipart && /^content-type$/i.test(key)))continue;
    let value=raw;
    if(/^(?:proxy-)?authorization$/i.test(key)){
      const [,scheme='',secret='']=/^((?:Bearer|Basic)\s+)?(.*)$/i.exec(raw)!;
      value=scheme+credential(secret,/^Bearer/i.test(scheme)?'token':key);
    }else if(sensitiveKey(key) || key.toLowerCase()===request.credentialHeader?.toLowerCase() || /^cookie$/i.test(key))value=credential(raw,key);
    if(/^content-type$/i.test(key)){hasType=true;formEncoded=/^application\/x-www-form-urlencoded(?:;|$)/i.test(value);}
    argument('header',value?key+': '+value:key+';');
  }
  if(hasSessionCookie)argument('header','Cookie: '+reference('COOKIE'));
  if(request.binary){
    const file=uploads[0];
    if(!file?.path)throw new Error('请先选择请求体文件。');
    if(!hasType)argument('header','Content-Type: '+(file.type || 'application/octet-stream'));
    argument('data-binary','@'+file.path);
  }else if(request.multipart){
    let fileIndex=0;
    for(const part of request.multipart){
      if(part.name.includes('='))throw new Error('cURL 表单字段名无法包含等号。');
      if(part.kind==='text'){
        if(part.mediaType){
          const json=sensitiveKey(part.name)?credential(part.value,part.name):protectJson(part.value);
          argument('form',part.name+'="'+json.replace(/["\\]/g,'\\$&')+'";type='+part.mediaType,true);
        }else argument('form-string',part.name+'='+(sensitiveKey(part.name)?credential(part.value,part.name):part.value));
        continue;
      }
      const file=uploads[fileIndex++];
      if(!file?.path)throw new Error('请先选择要上传的文件。');
      argument('form',part.name+'=@"'+file.path.replace(/["\\]/g,'\\$&')+'";type='+(part.mediaType || file.type || 'application/octet-stream'));
    }
    if(!request.multipart.length)throw new Error('请先添加表单字段。');
  }else if(request.body || request.method==='POST'){
    if(!hasType)argument('header','Content-Type: text/plain;charset=UTF-8');
    let body=request.body;
    if(formEncoded)body=protectPairs(body);
    else if(request.headers.some(([key,type])=>/^content-type$/i.test(key) && /[/+]json(?:\s*;|$)/i.test(type))){
      body=protectJson(body);
    }
    argument('data-raw',body);
  }
  args.splice(2,0,...[...imports].flatMap(name=>['--variable',quote('%'+name)]));
  const init=[...generated].map(([name,key])=>name+'="'+(key==='$guid'?'$(uuidgen)':'$(date +%s)')+'" && export '+name);
  if(baseMarker){
    const name=markers.get(baseMarker)!.name;
    init.unshift('while [ "${'+name+'%/}" != "$'+name+'" ]; do '+name+'="${'+name+'%/}"; done');
  }
  const command=init.length?'('+[...init,args.join(' ')].join(' && ')+')':args.join(' ');
  const minimumVersion=request.followRedirects && !implicitMethod?'8.16.0':imports.size?'8.3.0':undefined;
  return {command,variables:[...new Set(bindings.values())].filter(name=>!generated.has(name)),minimumVersion};
}
