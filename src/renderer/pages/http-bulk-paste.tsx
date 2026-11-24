import {useState} from 'react';
import {headerName} from '../../contracts/http-auth';
import {queryParts,sensitiveKey} from '../../contracts/http-environment';
import {Dialog,Notice} from '../components/ui';
import type {PairRow} from './http-pair-rows';

type Pair=[string,string];
type Kind='查询参数'|'请求头';

function parsePaste(text:string,kind:Kind):{pairs:Pair[];error?:string}{
  const pairs:Pair[]=[];
  const lines=text.split(/\r\n?|\n/);
  for(const [index,line] of lines.entries()){
    const trimmed=line.trim();
    if(!trimmed)continue;
    if(kind==='查询参数'){
      const query=/^https?:\/\//i.test(trimmed)?queryParts(trimmed).query:trimmed.split('#',1)[0]!;
      for(const pair of new URLSearchParams(query))pairs.push(pair);
    }else{
      const colon=trimmed.indexOf(':');
      const name=trimmed.slice(0,colon);
      if(colon<1 || !headerName.safeParse(name).success || trimmed.includes('\0')){
        return {pairs:[],error:'第 '+(index+1)+' 行不是有效的「名称: 值」请求头。'};
      }
      pairs.push([name,trimmed.slice(colon+1).trim()]);
    }
  }
  return {pairs};
}

export function BulkPaste({kind,append}:{kind:Kind;append:(rows:PairRow[])=>void}){
  const [source,setSource]=useState<string|null>(null);
  const {pairs,error}=parsePaste(source??'',kind);
  return <>
    <button type="button" className="btn btn-ghost btn-sm" onClick={()=>setSource('')}>批量粘贴</button>
    {source!==null && <Dialog title={'批量粘贴'+kind} onClose={()=>setSource(null)} footer={<>
      <button className="btn btn-secondary" onClick={()=>setSource(null)}>取消</button>
      <button className="btn btn-primary" disabled={!pairs.length} onClick={()=>{
        append(pairs.map(pair=>({pair,enabled:true})));setSource(null);
      }}>{pairs.length?'追加 '+pairs.length+' 项':'追加'}</button>
    </>}>
      <textarea className="input http-code http-paste-input" aria-label={'粘贴'+kind} spellCheck={false}
        value={source} onChange={e=>setSource(e.target.value)}
        placeholder={kind==='查询参数'?'tag=a&tag=b&q=中文':'Content-Type: application/json\nX-Request-ID: demo'}/>
      {error && <Notice tone="error">{error}</Notice>}
      {pairs.length>0 && <div className="http-paste-preview"><table aria-label="追加预览">
        <thead><tr><th scope="col">名称</th><th scope="col">值</th></tr></thead>
        <tbody>{pairs.map(([key,value],i)=><tr key={i}><td>{key}</td><td>{value && (sensitiveKey(key) || /^(?:proxy-authorization|authorization|cookie)$/i.test(key))?'••••••':value}</td></tr>)}</tbody>
      </table></div>}
    </Dialog>}
  </>;
}
