import {useId} from 'react';
import {variableKey} from '../../contracts/http-environment';

export function BaseUrlField({value,inherited,variables,change}:{value?:string;inherited:string;variables:string[];change:(value:string)=>void}){
  const list=useId(),invalid=!!value && !variableKey.safeParse(value).success;
  return <label className="http-label">服务基址变量
    <input className="input" list={list} placeholder={'继承 · '+inherited} value={value??''} spellCheck={false}
      aria-invalid={invalid} onChange={e=>change(e.target.value)}/>
    <datalist id={list}>{variables.map(key=><option key={key} value={key}/>)}</datalist>
    {invalid && <small className="http-missing">请输入环境变量名，例如 ordersUrl。</small>}
  </label>;
}
