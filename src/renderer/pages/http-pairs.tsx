import type {OpenApiParameter} from '../../contracts/http-client';
import {ParameterName} from './http-parameter-definition';
import {HeaderName} from './http-header-name';
import {VariableField} from './http-variable-field';
import type {ReactNode} from 'react';
import {sensitiveKey} from '../../contracts/http-environment';
import {Icon} from '../components/icon';
import {BulkPaste} from './http-bulk-paste';
import type {PairRow} from './http-pair-rows';

export function secretPair(key:string,value:string){
  return (sensitiveKey(key) || /^(authorization|proxy-authorization|cookie)$/i.test(key)) && !/^(?:(?:Bearer|Basic) )?\{\{\s*\w+\s*\}\}$/i.test(value);
}

export function pairsEditor(rows:PairRow[],update:(rows:PairRow[])=>void,label:string,toggles=false,options:{source?:(key:string,index:number)=>ReactNode;parameters?:OpenApiParameter[];focusHeaderValue?:(index:number)=>void}={}){
  function edit(index:number,pair:[string,string]){
    update(rows.map((row,n)=>n===index?{pair,enabled:row.enabled}:row));
  }
  return <div className="http-pairs" data-toggles={toggles}>
    {rows.map(({pair:[key,value],enabled},i)=><div key={i} data-enabled={enabled}>
      {toggles && <input className="http-pair-check" type="checkbox" aria-label={'启用'+label+' '+(i+1)}
        checked={enabled} onChange={e=>update(rows.map((row,n)=>n===i?{...row,enabled:e.target.checked}:row))}/>}
      <ParameterName keepWrapper={!!options.focusHeaderValue} definition={options.parameters?.find(p=>(p.location==='header'?p.name.toLowerCase()===key.toLowerCase():p.name===key))} value={value} change={next=>edit(i,[key,next])}>
        {options.focusHeaderValue?<HeaderName label={label+'名称 '+(i+1)} value={key} change={name=>edit(i,[name,value])}
          accept={name=>{options.focusHeaderValue?.(i);edit(i,[name,value]);}}/>:
          <input className="input" aria-label={label+'名称 '+(i+1)} placeholder="名称" value={key}
            onChange={e=>edit(i,[e.target.value,value])}/>}
      </ParameterName>
      <VariableField value={value} change={text=>edit(i,[key,text])}>{props=><input {...props} className="input" type={secretPair(key,value)?'password':'text'} aria-label={label+'值 '+(i+1)} placeholder="值"/>}</VariableField>
      <button className="btn btn-ghost btn-icon" aria-label={'移除'+label+' '+(i+1)} onClick={()=>update(rows.filter((_,n)=>i!==n))}><Icon name="x" size={14}/></button>
      {options.source?.(key,i)}
    </div>)}
    <footer className="http-pair-actions"><button className="btn btn-secondary btn-sm" onClick={()=>update([...rows,{pair:['',''],enabled:true}])}><Icon name="plus" size={14}/>添加{label}</button>
      {toggles && label!=='表单字段' && <BulkPaste key={label} kind={label==='参数'?'查询参数':'请求头'} append={more=>update([...rows,...more])}/>}
    </footer>
  </div>;
}
