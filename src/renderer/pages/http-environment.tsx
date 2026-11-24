import {useState} from 'react';
import {httpEnvironment,sensitiveKey,type HttpEnvironment} from '../../contracts/http-environment';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';
import {api} from '../lib/bridge';

export function EnvironmentDialog({initial,close,saved}:{initial?:HttpEnvironment;close:()=>void;saved:(env:HttpEnvironment)=>void}){
  const [env,setEnv]=useState<HttpEnvironment>(()=>initial??{id:crypto.randomUUID(),name:'',variables:[
    {key:'baseUrl',value:'',secret:false},{key:'token',value:'',secret:true},
  ]});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  function update(index:number,change:Partial<HttpEnvironment['variables'][number]>){
    setEnv({...env,variables:env.variables.map((v,i)=>i===index?{...v,...change}:v)});
  }
  async function save(){
    const parsed=httpEnvironment.safeParse(env);
    if(!parsed.success){setError('请填写环境名。变量名以字母或下划线开头，可含数字，且不能重复。');return;}
    setBusy(true);
    try{await api.http!.saveEnvironment(parsed.data);saved(parsed.data);}
    catch{setError('环境保存失败，请重试。');}finally{setBusy(false);}
  }
  return <Dialog title={initial?'编辑环境':'新建环境'} closeLabel="关闭" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || !env.name.trim()} onClick={()=>void save()}>保存环境</button></>}>
    <fieldset className="http-env-form" disabled={busy}>
      <label className="http-label">环境名称<input className="input" placeholder="例如 QA" maxLength={120} value={env.name} onChange={e=>setEnv({...env,name:e.target.value})}/></label>
      <div className="http-env-vars"><div className="http-env-row http-env-labels"><span>变量名</span><span>值</span><span>保密</span></div>
        {env.variables.map((v,i)=><div className="http-env-row" key={i}>
          <input className="input" aria-label={'变量名 '+(i+1)} value={v.key} spellCheck={false} onChange={e=>update(i,{key:e.target.value})}/>
          <input className="input" aria-label={'变量值 '+(i+1)} type={v.secret || sensitiveKey(v.key)?'password':'text'}
            autoComplete="off" spellCheck={false} placeholder={v.key==='baseUrl'?'https://api.example.com':'变量值'} value={v.value} onChange={e=>update(i,{value:e.target.value})}/>
          <input type="checkbox" aria-label={'保密 '+(i+1)} checked={v.secret || sensitiveKey(v.key)} disabled={sensitiveKey(v.key)} onChange={e=>update(i,{secret:e.target.checked})}/>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={'移除变量 '+(i+1)} onClick={()=>setEnv({...env,variables:env.variables.filter((_,n)=>i!==n)})}><Icon name="x" size={14}/></button>
        </div>)}
      </div>
      <button className="btn btn-secondary btn-sm" onClick={()=>setEnv({...env,variables:[...env.variables,{key:'',value:'',secret:false}]})}><Icon name="plus" size={14}/>添加变量</button>
    </fieldset>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
