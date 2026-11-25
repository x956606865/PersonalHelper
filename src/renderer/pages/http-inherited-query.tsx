import type {InheritedQuery} from '../../contracts/http-query-defaults';
import type {OpenApiParameter} from '../../contracts/http-client';
import {Icon} from '../components/icon';
import {pairsEditor,secretPair} from './http-pairs';
import type {PairRow} from './http-pair-rows';

export function InheritedQueryEditor({defaults,paths,rows,update,parameters}:{defaults:InheritedQuery[];paths:Map<string,string>;rows:PairRow[];update:(rows:PairRow[])=>void;parameters?:OpenApiParameter[]}){
  const groups=new Map<string,InheritedQuery[]>();
  for(const row of defaults){
    const key=row.pair[0];
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  const local=new Set(rows.map(r=>r.pair[0]));
  function source(group:InheritedQuery[]){
    const id=group[0]!.folderId;
    return id?paths.get(id):'项目';
  }
  function values(group:InheritedQuery[]){
    return group.filter(r=>r.enabled).map(({pair:[key,value]})=>secretPair(key,value)?'••••':value || '（空值）').join(' · ') || '已停用';
  }
  return <div className="http-header-editor">
    {[...groups].filter(([key])=>!local.has(key)).map(([key,group])=><div key={key} className="http-inherited-row">
      <div className="http-header-origin"><strong>{key}</strong><small><Icon name="folder" size={12}/>{source(group)}</small></div>
      <div className="http-header-value"><code>{values(group)}</code></div>
      <div className="http-header-actions"><button className="btn btn-secondary btn-sm" aria-label={'覆盖 '+key}
        onClick={()=>update([...rows,...group.map(({pair,enabled})=>({pair,enabled}))])}>覆盖</button>
        {group.some(r=>r.enabled) && <button className="btn btn-ghost btn-sm" aria-label={'停用 '+key}
          onClick={()=>update([...rows,...group.map(({pair})=>({pair,enabled:false}))])}>停用</button>}</div>
    </div>)}
    {pairsEditor(rows,update,'参数',true,{parameters,source:(key,index)=>{
      const group=groups.get(key);
      if(!group || index!==rows.findIndex(r=>r.pair[0]===key))return null;
      return <div className="http-header-source"><span>{source(group)} · 默认值 <code>{values(group)}</code></span>
        <button className="btn btn-ghost btn-sm" aria-label={'恢复继承 '+key} onClick={()=>update(rows.filter(r=>r.pair[0]!==key))}>恢复继承</button></div>;
    }})}
  </div>;
}
