import {useLayoutEffect,useRef} from 'react';
import type {OpenApiParameter} from '../../contracts/http-client';
import type {FolderHeader} from '../../contracts/http-folder-headers';
import {Icon} from '../components/icon';
import {pairsEditor,secretPair} from './http-pairs';
import type {PairRow} from './http-pair-rows';

export function InheritedHeaders({defaults,paths,rows,update,preview,parameters}:{parameters?:OpenApiParameter[];preview:(pair:[string,string])=>string|undefined;defaults:FolderHeader[];paths:Map<string,string>;rows:PairRow[];update:(rows:PairRow[])=>void}){
  const root=useRef<HTMLDivElement>(null),edit=useRef<number>(0);
  useLayoutEffect(()=>{
    if(edit.current){
      root.current?.querySelector<HTMLInputElement>('[aria-label="请求头值 '+edit.current+'"]')?.select();
      edit.current=0;
    }
  },[rows]);
  const supplied=new Set(rows.map(({pair})=>pair[0].toLowerCase()));
  const byName=new Map(defaults.map(header=>[header.pair[0].toLowerCase(),header]));
  function local(pair:[string,string],enabled:boolean){
    if(enabled)edit.current=rows.length+1;
    update([...rows,{pair,enabled}]);
  }
  function source(key:string){
    const header=byName.get(key.toLowerCase());
    if(!header)return null;
    return <div className="http-header-source"><span><Icon name="folder" size={12}/>{paths.get(header.folderId)} · 默认值 <code>{shown(header.pair)}</code></span>
      <button className="btn btn-ghost btn-sm" aria-label={'恢复继承 '+key} onClick={()=>update(rows.filter(row=>row.pair[0].toLowerCase()!==key.toLowerCase()))}>恢复继承</button></div>;
  }
  function shown([key,value]:[string,string]){return secretPair(key,value)?'••••':value;}
  return <div ref={root} className="http-header-editor">
    {defaults.filter(({pair})=>!supplied.has(pair[0].toLowerCase())).map(({pair,folderId})=>
      <div key={pair[0]} className="http-inherited-row"><div className="http-header-origin"><strong>{pair[0]}</strong>
        <small><Icon name="folder" size={12}/>{paths.get(folderId)}</small></div><div className="http-header-value"><code>{shown(pair)}</code><small>{preview(pair)}</small></div>
        <div className="http-header-actions"><button className="btn btn-secondary btn-sm" aria-label={'覆盖 '+pair[0]} onClick={()=>local(pair,true)}>覆盖</button>
          <button className="btn btn-ghost btn-sm" aria-label={'停用 '+pair[0]} onClick={()=>local(pair,false)}>停用</button></div></div>)}
    {pairsEditor(rows,update,'请求头',true,{source,parameters})}
  </div>;
}
