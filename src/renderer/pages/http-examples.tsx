import {useState} from 'react';
import type {RequestExample} from '../../contracts/http-client';
import {Dialog,Notice} from '../components/ui';

interface Props {
  examples:RequestExample[];current?:RequestExample;disabled:boolean;
  choose:(example?:RequestExample)=>void;create:(name:string)=>Promise<void>;
}
export function ExampleControls({examples,current,disabled,choose,create}:Props){
  const [dialog,show]=useState<'name'|'response'>(),[name,setName]=useState(''),[error,fail]=useState(''),[saving,setSaving]=useState(false);
  const response=current?.response;
  async function save(){
    if(!name.trim() || saving)return;
    if(examples.some(item=>item.name===name.trim())){fail('此接口中已有同名示例。');return;}
    setSaving(true);
    try{await create(name.trim());show(undefined);}
    catch(e){fail(e instanceof Error?e.message:String(e));}finally{setSaving(false);}
  }
  return <div className="http-examples">
    {examples.length>0 && <label>请求示例<select aria-label="请求示例" className="input" disabled={disabled} value={current?.id??''}
      onChange={e=>choose(examples.find(item=>item.id===e.target.value))}>
      <option value="">接口默认值</option>{examples.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={()=>{setName('');fail('');show('name');}}>保存为新示例</button>
    {response && <button className="btn btn-ghost btn-sm" onClick={()=>show('response')}>查看示例响应</button>}
    {dialog==='name' && <Dialog title="保存请求示例" onClose={()=>{if(!saving)show(undefined);}} footer={<>
      <button className="btn btn-secondary" disabled={saving} onClick={()=>show(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={saving || !name.trim()} onClick={()=>void save()}>保存示例</button></>}>
      <label className="http-label">示例名称<input className="input" autoFocus maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
    {dialog==='response' && response && <Dialog closeLabel="关闭" title={'示例响应 · '+current!.name} onClose={()=>show(undefined)}>
      <div className="http-example-response">
        {response.status!==undefined && <strong>{response.status} {response.statusText}</strong>}
        {response.headers.length>0 && <details><summary>响应头</summary><table className="http-header-table"><tbody>
          {response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table></details>}
        <pre>{response.body}</pre>
      </div></Dialog>}
  </div>;
}
