import {ImportPreview,draft} from './common';

const startLine=/^([A-Z]+)\s+(\S+?)(?:\s+HTTP\/[\d.]+)?\s*$/;
export function looksLikeHttpFile(text:string){
  const first=text.split(/\r?\n/).map(line=>line.trim()).find(line=>line && !/^(?:#|\/\/|@)/.test(line));
  return first!==undefined && startLine.test(first);
}
export function readHttpFile(source:string){
  const preview=new ImportPreview('HTTP 文件');
  const variables=new Map<string,string>();
  let title='',lines:string[]=[];
  function emit(){
    if(!lines.length)return;
    let at=0,name=title;
    while(at<lines.length && !startLine.test(lines[at]!.trim())){
      const line=lines[at++]!.trim();
      const assign=/^@([\w]+)\s*=\s*(.*)$/.exec(line);
      const label=/^(?:#|\/\/)\s*@name\s+(.+)$/.exec(line);
      if(assign)variables.set(assign[1]!,assign[2]!);
      else if(label)name=label[1]!;
      else if(line && !/^(#|\/\/)/.test(line))preview.warnings.add('未识别请求前的内容：'+line.slice(0,64));
    }
    if(at===lines.length)return;
    const [,method,url]=startLine.exec(lines[at++]!.trim())!;
    // Keep unresolved placeholders available to the workbench environment.
    const expand=(s:string)=>s.replace(/\{\{\s*(\w+)\s*\}\}/g,(match,key)=>variables.get(key)??match);
    preview.add(name||method+' '+url,[],()=>{
      const request=draft(method,expand(url!));
      while(at<lines.length && lines[at]!.trim()){
        const header=lines[at++]!;
        const colon=header.indexOf(':');
        if(colon<1)throw new Error('请求头应采用 名称: 值 格式');
        request.headers.push([header.slice(0,colon).trim(),expand(header.slice(colon+1).trim())]);
      }
      const body=lines.slice(at+1).join('\n').trimEnd();
      if(/^\s*(?:<\s|[<>]\s*\{%|>>)/m.test(body))throw new Error('包含脚本或外部文件引用，请移除后导入');
      request.body=expand(body);
      return request;
    });
  }
  for(const line of source.split(/\r?\n/)){
    if(/^###(?:\s|$)/.test(line)){emit();lines=[];title=line.slice(3).trim();}
    else lines.push(line);
  }
  emit();
  return preview;
}
