// PostgreSQL quotes and comments can contain statement delimiters.
export function* sqlTokens(sql:string){
  const sqlToken=/(?<comment>--[^\r\n]*|\/\*)|(?<literal>(?:[Ee]'(?:\\[\s\S]|''|[^'\\])*(?:'|$))|'(?:''|[^'])*(?:'|$)|(?<tag>\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$)[\s\S]*?(?:\k<tag>|$))|(?<identifier>"(?:""|[^"])*(?:"|$)|[\p{L}_][\p{L}\p{N}_$]*)|\S/gu;
  let match:RegExpExecArray|null;
  while((match=sqlToken.exec(sql))!==null){
    const start=match.index;
    if(match[0]==='/*'){
      // PostgreSQL permits block comments inside block comments.
      const boundary=/\/\*|\*\//g;
      boundary.lastIndex=sqlToken.lastIndex;
      let depth=1;
      while(depth){
        const next=boundary.exec(sql);
        if(!next)break;
        depth+=next[0]==='/*'?1:-1;
      }
      sqlToken.lastIndex=depth?sql.length:boundary.lastIndex;
    }
    yield {raw:sql.slice(start,sqlToken.lastIndex),start,end:sqlToken.lastIndex,
      comment:!!match.groups?.comment,identifier:!!match.groups?.identifier};
  }
}

interface Range {start:number;end:number}

export function statementRanges(sql:string):Range[]{
  const ranges:Range[]=[];
  let start:number|undefined,hasCode=false,lastDelimiterEnd=0;
  for(const token of sqlTokens(sql)){
    if(token.raw===';'){
      lastDelimiterEnd=token.end;
      if(hasCode)ranges.push({start:start!,end:token.end});
      start=undefined;hasCode=false;
    }else{
      start??=token.start;
      if(!token.comment)hasCode=true;
    }
  }
  if(hasCode)ranges.push({start:start!,end:sql.length});
  // Keep the original indentation and trailing newline for single-statement history.
  if(ranges.length===1){
    const range=ranges[0]!;
    if(!sql.slice(0,range.start).trim())range.start=0;
    if(range.end===lastDelimiterEnd)range.end=sql.length;
  }
  return ranges;
}

export function queryAt(sql:string,ranges:Range[],start:number,end:number){
  if(start!==end)return sql.slice(start,end);
  const range=ranges.find((item,i)=>start<item.end || (start===item.end && ranges[i+1]?.start!==start))??ranges.at(-1);
  return range?sql.slice(range.start,range.end):'';
}
