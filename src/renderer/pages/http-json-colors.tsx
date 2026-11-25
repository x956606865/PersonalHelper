import type {ReactNode} from 'react';

// Render original lexemes, including partial strings while typing. Never deserialize numbers.
export function coloredDraft(source:string){
  const tokens=/("(?:\\[^\r\n]?|[^"\\\r\n])*"?)(\s*:)?|\{\{\s*(?:[A-Za-z_][A-Za-z0-9_]*|\$guid|\$timestamp)\s*\}\}|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g;
  const pieces:ReactNode[]=[];
  let end=0;
  for(const match of source.matchAll(tokens)){
    const start=match.index!;
    pieces.push(source.slice(end,start));
    const token=match[1]??match[0];
    const kind=match[1]?(match[2]?'key':'string'):token.startsWith('{{')?'variable':/^[tfn]/.test(token)?'literal':'number';
    const parts=match[1] && token.includes('{{')?token.split(/(\{\{\s*(?:[A-Za-z_][A-Za-z0-9_]*|\$guid|\$timestamp)\s*\}\})/g):[token];
    pieces.push(<span key={start} className={'http-json-'+kind}>{parts.map((part,i)=>
      i%2===1?<span key={i} className="http-json-variable">{part}</span>:part)}</span>);
    end=start+token.length;
  }
  pieces.push(source.slice(end));
  return pieces;
}
