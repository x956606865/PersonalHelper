import {httpTemplate,type HttpRequest} from './http-client';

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
  let method='',url:string|undefined,json=false;
  const data:string[]=[],headers:HttpRequest['headers']=[];
  function address(value:string){
    if(url!==undefined)throw new Error('每个请求只支持一个 URL。');
    url=value;
  }
  for(let i=0;i<args.length;i++){
    const arg=args[i]!;
    if(!arg.startsWith('-')){address(arg);continue;}
    if(['--compressed','-s','--silent','-S','--show-error','-sS','-g','--globoff'].includes(arg))continue;
    const split=arg.startsWith('--')?arg.indexOf('='):arg.length>2?2:-1;
    const flag=split<0?arg:arg.slice(0,split);
    if(!['-X','--request','--url','-H','--header','-b','--cookie','-d','--data','--data-raw','--data-binary','--json'].includes(flag))
      throw new Error('此 cURL 选项暂不支持：'+flag);
    const value=split<0?args[++i]:arg.slice(split+(arg.startsWith('--')?1:0));
    if(value===undefined)throw new Error('cURL 选项缺少参数：'+flag);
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
    if(flag==='--json')json=true;
    data.push(value);
  }
  if(method && method!=='GET' && method!=='POST')throw new Error('首版支持 GET 和 POST。');
  if(data.length && method==='GET')throw new Error('首版 GET 仅支持 URL 查询参数。');
  const has=(name:string)=>headers.some(([key])=>key.toLowerCase()===name);
  if(data.length && !has('content-type'))headers.push(['Content-Type',json?'application/json':'application/x-www-form-urlencoded']);
  if(json && !has('accept'))headers.push(['Accept','application/json']);
  const parsed=httpTemplate.safeParse({method:method || (data.length?'POST':'GET'),url,headers,body:data.join(json?'':'&')});
  if(!parsed.success)throw new Error('请检查 HTTP 地址、请求头和请求体。');
  return parsed.data;
}
