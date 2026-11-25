// Index the original tokens so formatting preserves large IDs, duplicate keys and field order.
export interface JsonLine {
  key?:string;
  token:string;
  offset:number;
  parent:number;
  depth:number;
  end?:number;
  opening?:number;
  emptyEnd?:number;
  comma?:boolean;
}

export function jsonLines(source:string):JsonLine[]|undefined {
  try{JSON.parse(source);}catch{return;}
  const lines:JsonLine[]=[];
  const stack:number[]=[];
  let key:string|undefined;
  for(const match of source.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}\[\],]|[^\s{}\[\],:"]+/g)){
    if(match[2]){key=match[1];continue;}
    const token=match[0];
    if(token===','){lines[lines.length-1]!.comma=true;continue;}
    let start:number|undefined;
    if(token==='}' || token===']'){
      start=stack.pop()!;
      const opening=lines[start]!;
      if(start===lines.length-1){opening.token+=token;opening.emptyEnd=match.index!+1;continue;}
      opening.end=lines.length;
    }
    lines.push({key,token,offset:match.index!,parent:stack.at(-1)??-1,depth:stack.length});
    if(start!==undefined)lines[lines.length-1]!.opening=start;
    if(token==='[' || token==='{')stack.push(lines.length-1);
    key=undefined;
  }
  return lines;
}

export interface ResponseField {key:string;path:string;value:string}

export function responseField(source:string,lines:JsonLine[],index:number):ResponseField{
  const line=lines[index]!;
  const segments:string[]=[];
  for(let i=index;i>=0;i=lines[i]!.parent){
    const node=lines[i]!;
    if(node.key!==undefined){
      const key:string=JSON.parse(node.key);
      segments.push(/^[A-Za-z_$][\w$]*$/.test(key)?'.'+key:'['+node.key+']');
    }else if(node.parent>=0){
      let child=0;
      for(let j=node.parent+1;j<i;j=(lines[j]!.end??j)+1)child++;
      segments.push('['+child+']');
    }
  }
  const key=line.key===undefined?'':JSON.parse(line.key) as string;
  const value=line.token.startsWith('"')?JSON.parse(line.token) as string
    :source.slice(line.offset,line.end!==undefined?lines[line.end]!.offset+1:line.emptyEnd??line.offset+line.token.length);
  return {key,path:segments.reverse().join('').replace(/^\./,''),value};
}

interface Hit {line:number;field:'key'|'token';start:number;end:number}

export function findJson(lines:JsonLine[],query:string){
  const hits:Hit[]=[];
  if(!query)return hits;
  const pattern=new RegExp(query.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&'),'giu');
  for(const [line,entry] of lines.entries()){
    for(const field of ['key','token'] as const){
      const value=entry[field];
      if(!value || (field==='token' && /^[{}\[\]]+$/.test(value)))continue;
      for(const match of value.matchAll(pattern))
        hits.push({line,field,start:match.index!,end:match.index!+match[0].length});
    }
  }
  return hits;
}
