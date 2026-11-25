import {useRef,useState} from 'react';
import {httpEnvironment,sensitiveKey,type HttpEnvironment} from '../../contracts/http-environment';
import {importPostmanEnvironment} from '../../contracts/http-postman-environment';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';
import {useHttpProject} from './http-project-context';

export function EnvironmentDialog({mode,initial,existingNames,credentialKeys,close,saved}:{mode:'new'|'edit'|'import'|'copy';initial?:HttpEnvironment;existingNames:string[];credentialKeys:ReadonlySet<string>;close:()=>void;saved:(env:HttpEnvironment)=>void}){
  const {client}=useHttpProject();
  const [env,setEnv]=useState<HttpEnvironment>(()=>initial??{id:crypto.randomUUID(),name:'',variables:[
    {key:'baseUrl',value:'',secret:false},{key:'token',value:'',secret:true},
  ]});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  const [importedFile,setImportedFile]=useState('');
  const showForm=mode!=='import' || !!importedFile;
  async function load(selected:File){
    setBusy(true);setError('');setImportedFile('');
    try{
      setEnv(importPostmanEnvironment(await selected.text(),credentialKeys,existingNames));setImportedFile(selected.name);
    }catch(e){setError(e instanceof Error?e.message:'无法读取所选文件。');}
    finally{setBusy(false);}
  }
  function update(index:number,change:Partial<HttpEnvironment['variables'][number]>){
    setEnv({...env,variables:env.variables.map((v,i)=>i===index?{...v,...change}:v)});
  }
  async function save(){
    const parsed=httpEnvironment.safeParse(env);
    if(!parsed.success){
      const proxyError=parsed.error.issues.find(issue=>issue.path[0]==='proxyUrl');
      setError(proxyError?.message??'请填写环境名。变量名以字母或下划线开头，可含数字，且不能重复。');return;
    }
    setBusy(true);
    try{await client.saveEnvironment(parsed.data);saved(parsed.data);}
    catch{setError('环境保存失败，请重试。');}finally{setBusy(false);}
  }
  return <Dialog wide title={mode==='import'?'导入 Postman 环境':mode==='copy'?'复制环境':initial?'编辑环境':'新建环境'} closeLabel="关闭" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || !showForm || !env.name.trim()} onClick={()=>void save()}>{mode==='import'?'导入环境':'保存环境'}</button></>}>
    {mode==='import' && <div className="http-env-import">
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>file.current?.click()}><Icon name="folder" size={14}/>{importedFile?'更换文件':'选择环境文件'}</button>
      {importedFile && <span>{importedFile}</span>}
      <input hidden ref={file} type="file" accept=".json" aria-label="Postman 环境文件" onChange={e=>{
        const selected=e.target.files?.[0];e.target.value='';if(selected)void load(selected);
      }}/></div>}
    {showForm && <fieldset className="http-env-form" disabled={busy}>
      <label className="http-label">环境名称<input className="input" placeholder="例如 QA" maxLength={120} value={env.name} onChange={e=>setEnv({...env,name:e.target.value})}/></label>
      <label className="http-label">HTTP 代理<input className="input" placeholder="留空直连，或输入 http://host:port" spellCheck={false}
        value={env.proxyUrl??''} onChange={e=>setEnv({...env,proxyUrl:e.target.value||undefined})}/></label>
      <div className="http-env-vars"><div className="http-env-row http-env-labels"><span>启用</span><span>变量名</span><span>值</span><span>保密</span></div>
        {env.variables.map((v,i)=><div className="http-env-row" key={i}>
          <input type="checkbox" aria-label={'启用变量 '+(i+1)} checked={v.enabled!==false} onChange={e=>update(i,{enabled:e.target.checked})}/>
          <input className="input" aria-label={'变量名 '+(i+1)} value={v.key} spellCheck={false} onChange={e=>update(i,{key:e.target.value})}/>
          <input className="input" aria-label={'变量值 '+(i+1)} type={v.secret || sensitiveKey(v.key) || credentialKeys.has(v.key)?'password':'text'}
            autoComplete="off" spellCheck={false} placeholder={(mode==='import' || mode==='copy') && v.secret?'在此环境填写':v.key==='baseUrl'?'https://api.example.com':'变量值'} value={v.value} onChange={e=>update(i,{value:e.target.value})}/>
          <input type="checkbox" aria-label={'保密 '+(i+1)} checked={v.secret || sensitiveKey(v.key) || credentialKeys.has(v.key)} disabled={sensitiveKey(v.key) || credentialKeys.has(v.key)} onChange={e=>update(i,{secret:e.target.checked})}/>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={'移除变量 '+(i+1)} onClick={()=>setEnv({...env,variables:env.variables.filter((_,n)=>i!==n)})}><Icon name="x" size={14}/></button>
        </div>)}
      </div>
      <button className="btn btn-secondary btn-sm" onClick={()=>setEnv({...env,variables:[...env.variables,{key:'',value:'',secret:false}]})}><Icon name="plus" size={14}/>添加变量</button>
    </fieldset>}
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
