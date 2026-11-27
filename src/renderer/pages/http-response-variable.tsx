import {useId,useState} from 'react';
import {httpEnvironment,sensitiveKey,variableKey,type HttpEnvironment} from '../../contracts/http-environment';
import {Dialog,Notice} from '../components/ui';
import {useHttpProject} from './http-project-context';
import type {ResponseField} from './http-json-lines';

export function ResponseVariableDialog({field,environment,credentialKeys,close,saved}:{
  field:ResponseField;environment:HttpEnvironment;credentialKeys:ReadonlySet<string>;close:()=>void;saved:(env:HttpEnvironment)=>void;
}){
  const formId=useId();
  const {client}=useHttpProject();
  const [name,setName]=useState(variableKey.safeParse(field.key).success?field.key:'');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const key=name.trim(),existing=environment.variables.find(v=>v.key===key);
  const secret=credentialKeys.has(key) || !!existing?.secret || sensitiveKey(key) || sensitiveKey(field.key);
  const invalid=!field.value?'该字段为空，无法用于请求变量。'
    :field.value.includes('••••')?'该字段包含已遮罩的内容。'
    :field.value.length>32768?'字段值超过环境变量的长度上限。'
    :key && !variableKey.safeParse(key).success?'变量名只能包含字母、数字和下划线，且不能以数字开头。':'';
  async function save(){
    if(!key || invalid || busy)return;
    const variable={...existing,key,value:field.value,secret};
    const variables=existing?environment.variables.map(v=>v.key===key?variable:v):[...environment.variables,variable];
    const result=httpEnvironment.safeParse({...environment,variables});
    if(!result.success){setError('每个环境最多可保存 128 个变量。');return;}
    setBusy(true);
    try{await client.saveEnvironment(result.data);saved(result.data);}
    catch{setError('保存环境变量失败。');setBusy(false);}
  }
  return <Dialog title="存为环境变量" closeLabel="关闭" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" onClick={close} disabled={busy}>取消</button>
    <button className="btn btn-primary" form={formId} type="submit" disabled={busy || !key || !!invalid}>{existing?'更新变量':'保存变量'}</button>
  </>}>
    <form id={formId} className="http-field-form" onSubmit={e=>{e.preventDefault();void save();}}>
      <div className="http-field-source"><span>{environment.name}</span><code>{field.path}</code></div>
      <label className="http-label">变量名<input className="input" value={name} spellCheck={false} disabled={busy}
        onChange={e=>{setName(e.target.value);setError('');}}/></label>
      <label className="http-label">字段值<output className="http-field-value">{secret?'••••':field.value}</output></label>
      {(invalid || error) && <Notice tone="error">{invalid || error}</Notice>}
    </form>
  </Dialog>;
}
