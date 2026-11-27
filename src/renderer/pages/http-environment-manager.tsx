import type {ProjectPolicy} from '../../contracts/http-client';
import type {QueryDefault} from '../../contracts/http-query-defaults';
import {PolicyFields,filledRows,policyDraft,policyPatch,validPolicy,policyNames,type PolicyKind,type PolicyDraft} from './http-policy-fields';
import {useState} from 'react';
import {httpEnvironment,protectEnvironment,type HttpEnvironment} from '../../contracts/http-environment';
import {availableEnvironmentName,portableVariables} from '../../contracts/http-postman-environment';
import {Dialog,Notice} from '../components/ui';
import {Icon,type IconName} from '../components/icon';
import {EnvironmentBadge,EnvironmentFields,EnvironmentProxy,proxyAddress,proxyFields} from './http-environment';
import {useHttpProject} from './http-project-context';

const projectSections:{kind:PolicyKind;icon:IconName}[]=[
  {kind:'query',icon:'listChecks'},{kind:'headers',icon:'file'},{kind:'baseUrl',icon:'link'},{kind:'auth',icon:'key'}
];

interface ManagerProps {
  policy:ProjectPolicy;query:QueryDefault[];variables:string[];baseVariables:string[];
  policyChanged:(value:ProjectPolicy)=>void;queryChanged:(value:QueryDefault[])=>void;
  environments:HttpEnvironment[];currentId:string;credentialKeys:ReadonlySet<string>;tabNames:(envId:string)=>string[];
  saved:(env:HttpEnvironment)=>void;deleted:(id:string)=>void;exportData:(env:HttpEnvironment)=>void;close:()=>void;
}
export function EnvironmentManager({policy,query,variables,baseVariables,policyChanged,queryChanged,environments,currentId,credentialKeys,tabNames,saved,deleted,exportData,close}:ManagerProps){
  const {client}=useHttpProject();
  const [original,setOriginal]=useState(()=>environments.find(env=>env.id===currentId)??environments[0]);
  const [section,setSection]=useState<PolicyDraft>();
  const [draft,setDraft]=useState(original);
  const [proxy,setProxy]=useState(()=>proxyFields(original?.proxyUrl));
  const [discard,setDiscard]=useState<()=>void>();
  const [deleting,setDeleting]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const stored=environments.find(env=>env.id===draft?.id);
  const savedProxy=proxyFields(original?.proxyUrl);
  const dirty=section?JSON.stringify(section)!==JSON.stringify(policyDraft(section.kind,policy,query)):JSON.stringify(original)!==JSON.stringify(draft) || proxy.protocol!==savedProxy.protocol ||
    (proxy.protocol!=='direct' && (proxy.host!==savedProxy.host || proxy.port!==savedProxy.port));
  const list=draft && !stored?[...environments,draft]:environments;
  function edit(env:HttpEnvironment|undefined){
    setSection(undefined);setOriginal(env);setDraft(env);setProxy(proxyFields(env?.proxyUrl));setError('');
  }
  function leave(action:()=>void){
    if(busy)return;
    if(dirty)setDiscard(()=>action);
    else action();
  }
  function openSection(kind:PolicyKind){
    if(section?.kind===kind)return;
    leave(()=>{edit(undefined);setSection(policyDraft(kind,policy,query));});
  }
  async function saveSection(andClose:boolean){
    if(!section || !validPolicy(section))return;
    setBusy(true);setError('');
    try{
      if(dirty){
        if(section.kind==='query'){
          const next=await client.saveProjectQuery(filledRows(section.rows));
          queryChanged(next);setSection(policyDraft('query',policy,next));
        }else{
          const next=await client.saveProjectPolicy(policyPatch(section));
          policyChanged(next);setSection(policyDraft(section.kind,next,query));
        }
      }
      if(andClose)close();
    }catch{setError('项目配置保存失败，请重试。');}
    finally{setBusy(false);}
  }
  function create(){
    leave(()=>edit({id:crypto.randomUUID(),name:'',variables:[{key:'baseUrl',value:'',secret:false},{key:'token',value:'',secret:true}]}));
  }
  function copy(env:HttpEnvironment){
    const name=availableEnvironmentName(env.name.slice(0,117)+' 副本',environments.map(e=>e.name));
    leave(()=>edit({...env,id:crypto.randomUUID(),name,variables:portableVariables(env.variables,credentialKeys)}));
  }
  async function save(andClose:boolean){
    const address=proxyAddress(proxy);
    if(address.error){setError(address.error);return;}
    const parsed=httpEnvironment.safeParse({...draft,proxyUrl:address.url});
    if(!parsed.success){
      setError(parsed.error.issues.find(issue=>issue.path[0]==='proxyUrl')?.message??'请检查环境名称和变量名。变量名不能重复，且须以字母或下划线开头。');return;
    }
    setBusy(true);setError('');
    const env=protectEnvironment(parsed.data,credentialKeys);
    try{await client.saveEnvironment(env);saved(env);edit(env);if(andClose)close();}
    catch{setError('环境保存失败，请重试。');}
    finally{setBusy(false);}
  }
  async function remove(env:HttpEnvironment){
    setBusy(true);setError('');
    try{await client.deleteEnvironment(env.id);deleted(env.id);edit(environments.find(e=>e.id!==env.id));setDeleting(false);}
    catch{setError('环境删除失败，请重试。');}
    finally{setBusy(false);}
  }
  if(discard)return <Dialog key="discard" title={section?'放弃未保存的项目配置？':'放弃未保存的环境修改？'} onClose={()=>setDiscard(undefined)} footer={<>
    <button className="btn btn-secondary" onClick={()=>setDiscard(undefined)}>继续编辑</button>
    <button className="btn btn-danger" onClick={()=>{setDiscard(undefined);discard();}}>放弃修改</button></>}/>;
  if(deleting && stored){
    const affected=tabNames(stored.id);
    const back=()=>{if(!busy){setError('');setDeleting(false);}};
    return <Dialog key="delete" title={'删除环境「'+stored.name+'」？'} closeLabel="关闭" onClose={back} footer={<>
      <button className="btn btn-secondary" disabled={busy} onClick={back}>取消</button>
      <button className="btn btn-danger" disabled={busy} onClick={()=>void remove(stored)}>删除环境</button></>}>
      <p>将删除此环境的变量和 Cookie，清除 OAuth 凭据，并取消正在进行的登录。</p>
      {affected.length>0 && <section className="http-env-affected"><h3>需要重新选择环境的标签</h3>
        <ul>{affected.map((name,i)=><li key={i}>{name}</li>)}</ul><p>标签中的草稿会保留。</p></section>}
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>;
  }
  return <Dialog key="workspace" wide title="管理环境" closeLabel="关闭" onClose={()=>leave(close)}>
    <div className="http-env-workspace">
      <aside><header><h3>项目默认设置</h3></header>
        <div className="http-env-list http-policy-nav">{projectSections.map(({kind,icon})=><button type="button" key={kind} disabled={busy}
          aria-pressed={section?.kind===kind} onClick={()=>openSection(kind)}><Icon name={icon} size={16}/><span>{policyNames[kind]}</span></button>)}</div>
        <header><h3>环境</h3><button className="btn btn-ghost btn-icon btn-sm" aria-label="新建环境" title="新建环境" disabled={busy} onClick={create}><Icon name="plus" size={16}/></button></header>
        <div className="http-env-list">{list.map(env=><button key={env.id} type="button" disabled={busy}
          title={env.name || '新建环境'} aria-pressed={draft?.id===env.id} onClick={()=>{if(draft?.id!==env.id)leave(()=>edit(env));}}>
          <EnvironmentBadge name={env.name}/><span>{env.name || '新建环境'}</span>
        </button>)}</div>
      </aside>
      {section?<div className="http-env-detail">
        <fieldset className="http-env-editor" disabled={busy}>
          <header><h2>{policyNames[section.kind]}</h2></header>
          <div className="http-folder-fields"><PolicyFields draft={section} change={value=>{setSection(value);setError('');}}
            variables={variables} baseVariables={baseVariables}/></div>
          {error && <Notice tone="error">{error}</Notice>}
        </fieldset>
        <footer><button className="btn btn-secondary" disabled={busy || !validPolicy(section)} onClick={()=>void saveSection(true)}>保存并关闭</button>
          <button className="btn btn-primary" disabled={busy || !dirty || !validPolicy(section)} onClick={()=>void saveSection(false)}>保存</button></footer>
      </div>:draft?<div className="http-env-detail">
        <fieldset className="http-env-editor" disabled={busy} key={draft.id}>
          <header><EnvironmentBadge name={draft.name}/><input className="input http-env-name" aria-label="环境名称" placeholder="环境名称" maxLength={120} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/>
            {stored && <div className="http-env-actions">
              <button className="btn btn-ghost btn-icon btn-sm" aria-label={'复制 '+stored.name} title="复制环境" onClick={()=>copy(stored)}><Icon name="copy" size={16}/></button>
              <button className="btn btn-ghost btn-icon btn-sm" aria-label={'导出 '+stored.name} title="导出已保存的环境" onClick={()=>exportData(stored)}><Icon name="download" size={16}/></button>
              <button className="btn btn-ghost btn-icon btn-sm" aria-label={'删除 '+stored.name} title="删除环境" onClick={()=>{setError('');setDeleting(true);}}><Icon name="trash" size={16}/></button>
            </div>}
          </header>
          <EnvironmentFields key={JSON.stringify(original?.variables.map(v=>v.key))} env={draft} change={setDraft} credentialKeys={credentialKeys}/>
          <EnvironmentProxy value={proxy} change={value=>{setProxy(value);setError('');}}/>
          {error && <Notice tone="error">{error}</Notice>}
        </fieldset>
        <footer><button className="btn btn-secondary" disabled={busy || !draft.name.trim()} onClick={()=>void save(true)}>保存并关闭</button>
          <button className="btn btn-primary" aria-label="保存环境" disabled={busy || !draft.name.trim() || (!!stored && !dirty)} onClick={()=>void save(false)}>保存</button></footer>
      </div>:<div className="http-env-empty"><Icon name="globe" size={20}/><p>当前项目还没有环境</p><button className="btn btn-secondary" onClick={create}>创建第一个环境</button></div>}
    </div>
  </Dialog>;
}
