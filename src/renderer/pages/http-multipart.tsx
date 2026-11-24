import {VariableField} from './http-variable-field';
import type {MultipartPart} from '../../contracts/http-multipart';
import {Icon} from '../components/icon';

export type DraftPart=MultipartPart & {file?:File};

export function MultipartEditor({parts,update}:{parts:DraftPart[];update:(parts:DraftPart[])=>void}){
  const replace=(index:number,part:DraftPart)=>update(parts.map((item,i)=>i===index?part:item));
  return <div className="http-multipart">
    {parts.map((part,i)=><div className="http-multipart-row" key={i} data-enabled={!part.disabled}>
      <input type="checkbox" className="http-pair-check" aria-label={'启用表单字段 '+(i+1)} checked={!part.disabled}
        onChange={e=>replace(i,{...part,disabled:e.target.checked?undefined:true})}/>
      <input className="input" aria-label={'字段名称 '+(i+1)} placeholder="字段名" value={part.name}
        onChange={e=>replace(i,{...part,name:e.target.value})}/>
      {part.kind==='text'?<VariableField value={part.value} change={value=>replace(i,{...part,value})}>{props=><textarea {...props} rows={1} className="input" aria-label={'文本值 '+(i+1)} placeholder="文本值" />}</VariableField>:
        <div className="http-file-field"><label className="btn btn-secondary btn-sm">选择文件
          <input type="file" aria-label={'选择文件 '+(i+1)} onChange={e=>{
            const file=e.target.files?.[0];if(file)replace(i,{...part,file,hint:file.name});e.target.value='';
          }}/></label><span title={part.file?.name??part.hint} data-selected={!!part.file}>{part.file?.name??(part.hint?'待选择 · '+part.hint:'尚未选择')}</span></div>}
      <button className="btn btn-ghost btn-icon" aria-label={'移除字段 '+(i+1)} onClick={()=>update(parts.filter((_,n)=>i!==n))}><Icon name="x" size={14}/></button>
    </div>)}
    <div className="http-form-actions">
      <button className="btn btn-secondary btn-sm" onClick={()=>update([...parts,{kind:'text',name:'',value:''}])}><Icon name="plus" size={14}/>文本字段</button>
      <button className="btn btn-secondary btn-sm" onClick={()=>update([...parts,{kind:'file',name:''}])}><Icon name="plus" size={14}/>文件字段</button>
    </div>
  </div>;
}
