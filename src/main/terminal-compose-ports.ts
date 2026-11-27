import {isMap,isSeq,isScalar,parseDocument} from 'yaml';
import type {ComposePort} from '../contracts/terminal-docker';

interface PortSpan extends ComposePort {start:number;end:number}

// Match the resolved port to a literal in the source. Compose may sort or expand
// entries, so its array index alone cannot identify which YAML line to edit.
export function portSpans(text:string,services:string[]){
  const doc=parseDocument(text);
  return Object.fromEntries(services.map(name=>{
    const ports=doc.getIn(['services',name,'ports'],true);
    const spans:PortSpan[]=[];
    if(isSeq(ports) && !ports.anchor)for(const entry of ports.items){
      const value=isMap(entry)?entry.get('published',true):entry;
      if(!isScalar(value) || !value.range || value.anchor)continue;
      const raw=text.slice(value.range[0],value.range[1]);
      const literal=raw.replace(/^(['"])(.*)\1$/,'$2');
      const start=value.range[0]+(literal===raw?0:1);
      if(isMap(entry)){
        if(!/^\d+$/.test(literal) || entry.anchor)continue;
        spans.push({host_ip:String(entry.get('host_ip') ?? ''),target:Number(entry.get('target')),protocol:String(entry.get('protocol') ?? 'tcp'),
          published:literal,start,end:start+literal.length});
      }else{
        const m=/^(?:(\[[^\]]+\]|[^:]+):)?(\d+):(\d+)(?:\/(\w+))?$/.exec(literal);
        if(!m)continue;
        const offset=start+(m[1]?m[1].length+1:0);
        spans.push({host_ip:m[1]?.replace(/^\[|\]$/g,''),target:Number(m[3]),protocol:m[4] ?? 'tcp',published:m[2],start:offset,end:offset+m[2]!.length});
      }
    }
    return [name,spans];
  })) as Record<string,PortSpan[]>;
}

export function sourcePort(spans:PortSpan[],port:ComposePort){
  const matches=spans.filter(s=>(s.host_ip || '')===(port.host_ip || '') && s.target===port.target &&
    s.protocol===(port.protocol ?? 'tcp') && s.published===String(port.published));
  return matches.length===1?matches[0]:undefined;
}
