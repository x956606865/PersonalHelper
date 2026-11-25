import type {OpenApiParameter} from '../../contracts/http-client';
import {ParameterName} from './http-parameter-definition';
import {VariableField} from './http-variable-field';
import type {MultipartPart} from '../../contracts/http-multipart';
import {JsonRequestBody} from './http-json-request';
import {Icon} from '../components/icon';

export type DraftPart=MultipartPart & {file?:File};

export function MultipartEditor({parts,update,parameters}:{parameters?:OpenApiParameter[];parts:DraftPart[];update:(parts:DraftPart[])=>void}){
  const replace=(index:number,part:DraftPart)=>update(parts.map((item,i)=>i===index?part:item));
  return <div className="http-multipart">
    {parts.map((part,i)=><div className="http-multipart-row" key={i} data-enabled={!part.disabled}>
      <input type="checkbox" className="http-pair-check" aria-label={'启用表单字段 '+(i+1)} checked={!part.disabled}
        onChange={e=>replace(i,{...part,disabled:e.target.checked?undefined:true})}/>
      <ParameterName definition={parameters?.find(p=>p.name===part.name)} value={part.kind==='text'?part.value:''}
        change={value=>{if(part.kind==='text')replace(i,{...part,value});}}>
      <input className="input" aria-label={'字段名称 '+(i+1)} placeholder="字段名" value={part.name}
        onChange={e=>replace(i,{...part,name:e.target.value})}/></ParameterName>
      {part.kind==='text' && part.mediaType?<div className="http-multipart-json">
        <JsonRequestBody value={part.value} change={value=>replace(i,{...part,value})} label={'JSON 值 '+(i+1)} rows={3}><strong>JSON</strong></JsonRequestBody>
      </div>:part.kind==='text'?<VariableField value={part.value} change={value=>replace(i,{...part,value})}>{props=><textarea {...props} rows={1} className="input" aria-label={'文本值 '+(i+1)} placeholder="文本值" />}</VariableField>:
        <div className="http-file-field"><label className="btn btn-secondary btn-sm">选择文件
          <input type="file" multiple={parameters?.some(p=>p.name===part.name && p.type==='array')} aria-label={'选择文件 '+(i+1)} onChange={e=>{
            const files=Array.from(e.target.files??[]);
            if(files.length)update([...parts.slice(0,i),...files.map(file=>({...part,file,hint:file.name,disabled:undefined})),...parts.slice(i+1)]);
            e.target.value='';
          }}/></label><span title={part.file?.name??part.hint} data-selected={!!part.file}>{part.file?.name??(part.hint?'待选择 · '+part.hint:'尚未选择')}</span></div>}
      <button className="btn btn-ghost btn-icon" aria-label={'移除字段 '+(i+1)} onClick={()=>update(parts.filter((_,n)=>i!==n))}><Icon name="x" size={14}/></button>
    </div>)}
    <div className="http-form-actions">
      <button className="btn btn-secondary btn-sm" onClick={()=>update([...parts,{kind:'text',name:'',value:''}])}><Icon name="plus" size={14}/>文本字段</button>
      <button className="btn btn-secondary btn-sm" onClick={()=>update([...parts,{kind:'text',mediaType:'application/json',name:'',value:'{}'}])}><Icon name="plus" size={14}/>JSON 字段</button>
      <button className="btn btn-secondary btn-sm" onClick={()=>update([...parts,{kind:'file',name:''}])}><Icon name="plus" size={14}/>文件字段</button>
    </div>
  </div>;
}
