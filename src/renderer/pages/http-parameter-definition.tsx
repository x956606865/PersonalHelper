import {useId,useRef,type ReactNode} from 'react';
import type {OpenApiParameter} from '../../contracts/http-client';
import {Icon} from '../components/icon';

export function ParameterName({definition,value,change,children,keepWrapper}:{
  definition?:OpenApiParameter;value:string;change:(next:string)=>void;children:ReactNode;keepWrapper?:boolean;
}){
  const id=useId(),panel=useRef<HTMLDivElement>(null);
  if(!definition)return keepWrapper?<div className="http-parameter-name">{children}</div>:children;
  const {name,location,type,required,description,choices}=definition;
  const label=({path:'路径参数 ',query:'查询参数 ',header:'请求头 ',cookie:'Cookie ',form:'表单字段 '}[location])+name+' 的定义';
  return <div className="http-parameter-name">{children}
    <button type="button" className="http-parameter-trigger" aria-label={label} title={label} popoverTarget={id}>
      {required && <span>必填</span>}<Icon name="info" size={14}/>
    </button>
    <div ref={panel} id={id} popover="auto" role="group" aria-label={label} className="http-parameter-definition">
      <div className="http-parameter-heading"><strong>{name}</strong>{type && <code>{type}</code>}</div>
      {description && <p>{description}</p>}
      {!!choices?.length && <div className="http-parameter-choices" role="group" aria-label="枚举值">
        {choices.map(choice=><button type="button" key={choice} aria-pressed={choice===value}
          onClick={()=>{change(choice);panel.current?.hidePopover();}}>{choice || '""'}</button>)}
      </div>}
    </div>
  </div>;
}
