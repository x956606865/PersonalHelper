import {useState} from 'react';
import type {RequestExample} from '../../contracts/http-client';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';

interface Props {
  examples:RequestExample[];current?:RequestExample;disabled:boolean;
  choose:(example?:RequestExample)=>void;create:(name:string)=>Promise<void>;
}
export function ExampleControls({examples,current,disabled,choose,create}:Props){
  const [dialog,show]=useState<'name'|'response'>();
  const response=current?.response;
  return <div className="http-examples">
    {examples.length>0 && <label>请求示例<select aria-label="请求示例" className="input" disabled={disabled} value={current?.id??''}
      onChange={e=>choose(examples.find(item=>item.id===e.target.value))}>
      <option value="">接口默认值</option>{examples.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    <button className="btn btn-ghost btn-sm" title="保存为新示例" aria-label="保存为新示例" disabled={disabled} onClick={()=>show('name')}><Icon name="book" size={14}/><span>存为示例</span></button>
    {response && <button className="btn btn-ghost btn-sm" onClick={()=>show('response')}>查看示例响应</button>}
    {dialog==='name' && <ExampleNameDialog examples={examples} close={()=>show(undefined)} save={create}/>}
    {dialog==='response' && response && <Dialog closeLabel="关闭" title={'示例响应 · '+current!.name} onClose={()=>show(undefined)}>
      <div className="http-example-response">
        {response.status!==undefined && <strong>{response.status} {response.statusText}</strong>}
        {response.headers.length>0 && <details><summary>响应头</summary><table className="http-header-table"><tbody>
          {response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table></details>}
        <pre>{response.body}</pre>
      </div></Dialog>}
  </div>;
}

export function ExampleNameDialog({examples,close,save,requestName}:{examples:RequestExample[];close:()=>void;
  save:(name:string,requestName?:string)=>Promise<void>;requestName?:string}){
  const [name,setName]=useState(''),[target,setTarget]=useState(requestName??''),[error,fail]=useState(''),[saving,setSaving]=useState(false);
  async function submit(){
    if(saving || !name.trim() || (requestName!==undefined && !target.trim()))return;
    if(examples.some(item=>item.name===name.trim())){fail('此接口中已有同名示例。');return;}
    setSaving(true);
    try{await save(name.trim(),target.trim());close();}catch(e){fail(e instanceof Error?e.message:String(e));}finally{setSaving(false);}
  }
  return <Dialog title="保存为示例" onClose={()=>{if(!saving)close();}} footer={<>
    <button className="btn btn-secondary" disabled={saving} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={saving || !name.trim() || (requestName!==undefined && !target.trim())} onClick={()=>void submit()}>保存示例</button></>}>
    <div className="http-folder-fields">{requestName!==undefined && <label className="http-label">请求名称<input className="input" maxLength={120} value={target} onChange={e=>setTarget(e.target.value)}/></label>}
      <label className="http-label">示例名称<input className="input" autoFocus maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label></div>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
