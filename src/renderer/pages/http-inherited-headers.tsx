import {useLayoutEffect,useRef} from 'react';
import type {OpenApiParameter} from '../../contracts/http-client';
import type {FolderHeader} from '../../contracts/http-folder-headers';
import {Icon} from '../components/icon';
import {pairsEditor,secretPair} from './http-pairs';
import type {PairRow} from './http-pair-rows';

export function InheritedHeaders({defaults,paths,rows,update,preview,parameters,label='请求头'}:{label?:string;parameters?:OpenApiParameter[];preview?:(pair:[string,string])=>string|undefined;defaults:FolderHeader[];paths:Map<string,string>;rows:PairRow[];update:(rows:PairRow[])=>void}){
  const root=useRef<HTMLDivElement>(null),edit=useRef<number>(0);
  useLayoutEffect(()=>{
    if(edit.current){
      root.current?.querySelector<HTMLInputElement>('[aria-label="'+label+'值 '+edit.current+'"]')?.select();
      edit.current=0;
    }
  },[rows,label]);
  const supplied=new Set(rows.map(({pair})=>pair[0].toLowerCase()));
  const byName=new Map(defaults.map(header=>[header.pair[0].toLowerCase(),header]));
  function local(pair:[string,string],enabled:boolean){
    if(enabled)edit.current=rows.length+1;
    update([...rows,{pair,enabled}]);
  }
  function source(key:string){
    const header=byName.get(key.toLowerCase());
    if(!header)return null;
    return <div className="http-header-source"><span><Icon name="folder" size={12}/>{header.folderId?paths.get(header.folderId):'项目'} · 默认值 <code>{header.disabled?'已停用':shown(header.pair)}</code></span>
      <button className="btn btn-ghost btn-sm" aria-label={'恢复继承 '+key} onClick={()=>update(rows.filter(row=>row.pair[0].toLowerCase()!==key.toLowerCase()))}>恢复继承</button></div>;
  }
  function shown([key,value]:[string,string]){return secretPair(key,value)?'••••':value;}
  return <div ref={root} className="http-header-editor">
    {defaults.filter(({pair})=>!supplied.has(pair[0].toLowerCase())).map(({pair,folderId,disabled})=>
      <div key={pair[0]} className="http-inherited-row"><div className="http-header-origin"><strong>{pair[0]}</strong>
        <small><Icon name="folder" size={12}/>{folderId?paths.get(folderId):'项目'}</small></div><div className="http-header-value"><code>{disabled?'已停用':shown(pair)}</code><small>{!disabled && preview?.(pair)}</small></div>
        <div className="http-header-actions"><button className="btn btn-secondary btn-sm" aria-label={'覆盖 '+pair[0]} onClick={()=>local(pair,true)}>覆盖</button>
          {!disabled && <button className="btn btn-ghost btn-sm" aria-label={'停用 '+pair[0]} onClick={()=>local(pair,false)}>停用</button>}</div></div>)}
    {pairsEditor(rows,update,label,true,{source,parameters,focusHeaderValue:index=>{edit.current=index+1;}})}
  </div>;
}
