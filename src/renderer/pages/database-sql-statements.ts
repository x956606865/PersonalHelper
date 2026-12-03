import {sqlTokens} from '../../contracts/sql-tokens';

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
