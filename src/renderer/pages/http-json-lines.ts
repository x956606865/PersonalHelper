// Index the original tokens so formatting preserves large IDs, duplicate keys and field order.
export interface JsonLine {
  key?:string;
  token:string;
  parent:number;
  depth:number;
  end?:number;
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
    if(token==='}' || token===']'){
      const start=stack.pop()!;
      const opening=lines[start]!;
      if(start===lines.length-1){opening.token+=token;continue;}
      opening.end=lines.length;
    }
    lines.push({key,token,parent:stack.at(-1)??-1,depth:stack.length});
    if(token==='[' || token==='{')stack.push(lines.length-1);
    key=undefined;
  }
  return lines;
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
