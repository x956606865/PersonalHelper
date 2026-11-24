import type {HttpStreamEvent} from '../contracts/http-client';

// The decoder supplies UTF-8 text chunks. Only a blank line completes an event.
export function eventStreamParser(mask:(value:string)=>string){
  let partial:string[]=[],name='',data:string[]=[],afterCR=false;
  return (chunk:string):HttpStreamEvent[]=>{
    const events:HttpStreamEvent[]=[];
    if(!chunk)return events;
    if(afterCR && chunk.startsWith('\n'))chunk=chunk.slice(1);
    afterCR=chunk.endsWith('\r');
    let start=0;
    for(const delimiter of chunk.matchAll(/\r\n|[\r\n]/g)){
      const end=delimiter.index!;
      partial.push(chunk.slice(start,end));
      const line=partial.join('');partial=[];
      start=end+delimiter[0].length;
      if(line===''){
        if(data.length)events.push({receivedAt:Date.now(),name:mask(name || 'message'),data:mask(data.join('\n'))});
        name='';data=[];continue;
      }
      const colon=line.indexOf(':');
      const field=colon<0?line:line.slice(0,colon);
      const value=colon<0?'':line.slice(colon+1).replace(/^ /,'');
      if(field==='data')data.push(value);
      if(field==='event')name=value;
    }
    if(start<chunk.length)partial.push(chunk.slice(start));
    return events;
  };
}
