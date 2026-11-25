import {useState} from 'react';
import type {HttpEnvironment} from '../../contracts/http-environment';
import {availableEnvironmentName,portableVariables} from '../../contracts/http-postman-environment';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import {EnvironmentDialog} from './http-environment';
import {useHttpProject} from './http-project-context';

type Operation={kind:'new'}|{kind:'edit'|'copy'|'delete';env:HttpEnvironment};
interface ManagerProps {
  environments:HttpEnvironment[];credentialKeys:ReadonlySet<string>;tabNames:(envId:string)=>string[];
  saved:(env:HttpEnvironment)=>void;deleted:(id:string)=>void;close:()=>void;
}
export function EnvironmentManager({environments,credentialKeys,tabNames,saved,deleted,close}:ManagerProps){
  const {client}=useHttpProject();
  const [operation,setOperation]=useState<Operation>();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const names=environments.map(env=>env.name);
  function back(){setError('');setOperation(undefined);}
  function copy(env:HttpEnvironment){
    const name=availableEnvironmentName(env.name.slice(0,117)+' 副本',names);
    setOperation({kind:'copy',env:{id:crypto.randomUUID(),name,proxyUrl:env.proxyUrl,variables:portableVariables(env.variables,credentialKeys)}});
  }
  async function remove(env:HttpEnvironment){
    setBusy(true);setError('');
    try{await client.deleteEnvironment(env.id);deleted(env.id);back();}
    catch{setError('环境删除失败，请重试。');}
    finally{setBusy(false);}
  }
  if(operation?.kind==='delete'){
    const env=operation.env,affected=tabNames(env.id);
    return <Dialog key="delete" title={'删除环境「'+env.name+'」？'} closeLabel="关闭" onClose={()=>{if(!busy)back();}} footer={<>
      <button className="btn btn-secondary" disabled={busy} onClick={back}>取消</button>
      <button className="btn btn-danger" disabled={busy} onClick={()=>void remove(env)}>删除环境</button></>}>
      <p>将删除此环境的变量和 Cookie，清除 OAuth 凭据，并取消正在进行的登录。</p>
      {affected.length>0 && <section className="http-env-affected"><h3>需要重新选择环境的标签</h3>
        <ul>{affected.map((name,i)=><li key={i}>{name}</li>)}</ul><p>标签中的草稿会保留。</p></section>}
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>;
  }
  if(operation)return <EnvironmentDialog mode={operation.kind} initial={operation.kind==='new'?undefined:operation.env}
    existingNames={names} credentialKeys={credentialKeys} close={back} saved={env=>{saved(env);back();}}/>;
  return <Dialog key="list" title="管理环境" closeLabel="关闭" onClose={close} footer={
    <button className="btn btn-secondary" onClick={()=>setOperation({kind:'new'})}><Icon name="plus" size={14}/>新建环境</button>}>
    {environments.length?<ul className="http-manager-list">{environments.map(env=><li key={env.id}>
      <strong>{env.name}</strong>
      <button className="btn btn-ghost btn-sm" aria-label={'编辑或重命名 '+env.name} title="编辑或重命名"  onClick={()=>setOperation({kind:'edit',env})}>编辑</button>
      <button className="btn btn-ghost btn-sm" aria-label={'复制 '+env.name} onClick={()=>copy(env)}>复制</button>
      <button className="btn btn-ghost btn-sm" aria-label={'删除 '+env.name} onClick={()=>setOperation({kind:'delete',env})}>删除</button>
    </li>)}</ul>:<p className="http-muted">当前项目还没有环境。</p>}
  </Dialog>;
}
