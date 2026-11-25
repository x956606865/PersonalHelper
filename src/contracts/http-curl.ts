import {httpTemplate,httpTimeout,type HttpRequest} from './http-client';

import {queryParts,restoreHttpPlaceholders} from './http-environment';
import {httpMethods,allowsHttpBody} from './http-method';

import {curlFormParts,type MultipartPart} from './http-multipart';

// Tokenize the literal arguments of a single POSIX-style cURL command.
function argumentsOf(command:string){
  const text=command.trim().replace(/\r\n/g,'\n');
  const words:string[]=[];
  let word='',quote='',started=false;
  for(let i=0;i<text.length;i++){
    const c=text[i]!;
    if(!quote && c==='$' && text[i+1]==="'"){quote="ansi";started=true;i++;continue;}
    if(quote==='ansi'){
      if(c==="'"){quote='';continue;}
      if(c==='\\'){
        const escaped=text[++i];
        if(escaped==='x'){
          const sequence=/^(?:\\x[0-9a-fA-F]{1,2})+/.exec(text.slice(i-1))?.[0];
          if(!sequence)throw new Error('请检查 cURL 中的十六进制字节。');
          const bytes=Uint8Array.from(sequence.slice(2).split('\\x'),hex=>parseInt(hex,16));
          try{word+=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
          catch{throw new Error('cURL 包含非 UTF-8 字节，请使用二进制文件作为请求体。');}
          i+=sequence.length-2;continue;
        }
        if(escaped==='u' || escaped==='U'){
          const hex=(escaped==='u'?/^[0-9a-f]{1,4}/i:/^[0-9a-f]{1,8}/i).exec(text.slice(i+1))?.[0];
          if(!hex || parseInt(hex,16)>0x10ffff)throw new Error('请检查 cURL 中的 Unicode 转义。');
          word+=String.fromCodePoint(parseInt(hex,16));i+=hex.length;continue;
        }
        const decoded:Record<string,string>={n:'\n',r:'\r',t:'\t',"'":"'",'"':'"','\\':'\\'};
        if(!escaped || !(escaped in decoded))throw new Error('请求包含未支持的 shell 转义，请直接填入内容。');
        word+=decoded[escaped];continue;
      }
      word+=c;continue;
    }
    if(c==='\\' && quote!=="'"){
      const next=text[++i];
      if(next===undefined)throw new Error('反斜杠后缺少内容。');
      if(next==='\n')continue;
      word+=quote==='"' && !['"','\\','$','`'].includes(next)?'\\'+next:next;
      started=true;continue;
    }
    if(quote && c===quote){quote='';continue;}
    if(!quote && (c==='"' || c==="'")){quote=c;started=true;continue;}
    if(quote!=="'" && (c==='$' || c==='`'))throw new Error('请先将 shell 变量或表达式替换为实际值。');
    if(!quote && /[;&|<>\n()]/.test(c))throw new Error('请粘贴单条 cURL 命令，并用引号包住含特殊字符的参数。');
    if(!quote && /\s/.test(c)){
      if(started){words.push(word);word='';started=false;}
    }else{word+=c;started=true;}
  }
  if(quote)throw new Error('命令中的引号未闭合。');
  if(started)words.push(word);
  return words;
}

export function importCurl(command:string):HttpRequest{
  const [executable,...args]=argumentsOf(command);
  if(executable!=='curl' && executable!=='/usr/bin/curl')throw new Error('请粘贴以 curl 开头的命令。');
  let method='',url:string|undefined,json=false,head=false,queryData=false,followRedirects=false;
  let timeoutSeconds:number|undefined;
  const multipart:MultipartPart[]=[];
  const data:string[]=[],headers:HttpRequest['headers']=[];
  function address(value:string){
    if(url!==undefined)throw new Error('每个请求只支持一个 URL。');
    url=value;
  }
  for(let i=0;i<args.length;i++){
    let arg=args[i]!;
    if(!arg.startsWith('-')){address(arg);continue;}
    const switches=/^-([sSgiIGLv]+)(.*)$/s.exec(arg);
    if(switches){
      const flags=switches[1]!;
      followRedirects ||= flags.includes('L');
      head ||= flags.includes('I');queryData ||= flags.includes('G');
      if(!switches[2])continue;
      arg='-'+switches[2];
    }
    if(arg==='--location' || arg==='--follow'){followRedirects=true;continue;}
    if(arg==='--no-location'){followRedirects=false;continue;}
    if(arg==='--head'){head=true;continue;}
    if(arg==='--get'){queryData=true;continue;}
    if(['--disable','--include','--show-headers','--compressed','--silent','--show-error','--globoff','--verbose'].includes(arg))continue;
    const split=arg.startsWith('--')?arg.indexOf('='):arg.length>2?2:-1;
    const flag=split<0?arg:arg.slice(0,split);
    if(!['-m','--max-time','-X','--request','--url','-H','--header','-b','--cookie','-d','--data','--data-raw','--data-binary','--data-urlencode','--json','-F','--form','--form-string'].includes(flag))
      throw new Error('此 cURL 选项暂不支持：'+flag);
    const value=split<0?args[++i]:arg.slice(split+(arg.startsWith('--')?1:0));
    if(value===undefined)throw new Error('cURL 选项缺少参数：'+flag);
    if(flag==='-m' || flag==='--max-time'){
      timeoutSeconds=Number(value);
      if(!httpTimeout.safeParse(timeoutSeconds).success)throw new Error('请求超时需要填写有效的正整数秒数。');
      continue;
    }
    if(['-F','--form','--form-string'].includes(flag)){multipart.push(...curlFormParts(value,flag==='--form-string'));continue;}
    if(flag==='--url'){address(value);continue;}
    if(flag==='-X' || flag==='--request'){method=value.toUpperCase();continue;}
    if(flag==='-H' || flag==='--header'){
      const colon=value.indexOf(':');
      if(colon<1 || !value.slice(colon+1).trim())throw new Error('请求头需包含名称和值。');
      headers.push([value.slice(0,colon),value.slice(colon+1).trim()]);continue;
    }
    if(flag==='-b' || flag==='--cookie'){
      if(!value.includes('='))throw new Error('请填写 Cookie 的实际值。');
      headers.push(['Cookie',value]);continue;
    }
    if(flag!=='--data-raw' && value.startsWith('@'))throw new Error('请将文件内容直接填入请求体。');
    if(flag==='--data-urlencode'){
      const equals=value.indexOf('=');
      if(equals<0 && value.includes('@'))throw new Error('请将文件内容直接填入参数。');
      const encoded=restoreHttpPlaceholders(encodeURIComponent(value.slice(equals+1)).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase()));
      data.push((equals>0?value.slice(0,equals+1):'')+encoded);continue;
    }
    if(flag==='--json')json=true;
    data.push(value);
  }
  if(head && method && method!=='HEAD')throw new Error('--head 和显式请求方法冲突。');
  if(multipart.length && (data.length || queryData || head))throw new Error('文件表单不能与 --data、--get 或 --head 混用。');
  const chosen=httpMethods.find(m=>m===(method || (head?'HEAD':(multipart.length || data.length) && !queryData?'POST':'GET')));
  if(!chosen)throw new Error('不支持此 HTTP 方法。');
  if(queryData && url && data.length){
    const {base,query,fragment}=queryParts(url);
    url=base+'?'+[query,...data].filter(Boolean).join('&')+fragment;
    data.length=0;
  }
  if((data.length || multipart.length) && !allowsHttpBody(chosen))throw new Error(chosen+' 请求不能携带请求体。');
  const has=(name:string)=>headers.some(([key])=>key.toLowerCase()===name);
  if(data.length && !has('content-type'))headers.push(['Content-Type',json?'application/json':'application/x-www-form-urlencoded']);
  if(json && !has('accept'))headers.push(['Accept','application/json']);
  const parsed=httpTemplate.safeParse({method:chosen,url,...(timeoutSeconds===undefined?{}:{timeoutSeconds}),...(followRedirects?{followRedirects}:{}),headers:multipart.length?headers.filter(([key])=>key.toLowerCase()!=='content-type'):headers,multipart:multipart.length?multipart:undefined,body:data.join(json?'':'&')});
  if(!parsed.success)throw new Error('请检查 HTTP 地址、请求头和请求体。');
  return parsed.data;
}
