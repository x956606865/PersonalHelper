import {useState} from 'react';
import {sensitiveKey,type HttpEnvironment} from '../../contracts/http-environment';
import {Icon} from '../components/icon';

type Variable=HttpEnvironment['variables'][number];
export function EnvironmentBadge({name}:{name:string}){
  return <span className="http-env-badge" aria-hidden="true">{Array.from(name.trim()).slice(0,/^[a-z\d]/i.test(name)?2:1).join('').toLowerCase() || <Icon name="globe" size={14}/>}</span>;
}

export function EnvironmentFields({env,change,credentialKeys}:{env:HttpEnvironment;change:(env:HttpEnvironment)=>void;credentialKeys:ReadonlySet<string>}){
  const rows=env.variables.map((variable,index)=>({variable,index}));
  // Keep a row in its table while the user types a new variable name.
  const [services,setServices]=useState(()=>env.variables.map(v=>v.key==='baseUrl' || v.key.startsWith('baseUrl_')));
  function update(index:number,fields:Partial<Variable>){
    change({...env,variables:env.variables.map((v,i)=>i===index?{...v,...fields}:v)});
  }
  function add(key:string){
    setServices([...services,key==='baseUrl']);
    change({...env,variables:[...env.variables,{key,value:'',secret:false}]});
  }
  function table(isService:boolean){
    const items=rows.filter(({index})=>services[index]===isService);
    return <section className="http-env-section">
      <h3>{isService?'前置 URL':'环境变量'}</h3>
      <div className="http-env-table"><div className="http-env-row http-env-labels">
        <span>启用</span><span>{isService?'服务变量':'变量名'}</span><span>{isService?'前置 URL':'本地值'}</span><span>保密</span><span/>
      </div>
      {items.map(({variable:v,index:i})=>{
        const confidential=sensitiveKey(v.key) || credentialKeys.has(v.key);
        return <div className="http-env-row" key={i}>
          <input type="checkbox" aria-label={'启用变量 '+(i+1)} checked={v.enabled!==false} onChange={e=>update(i,{enabled:e.target.checked})}/>
          <input className="input" aria-label={'变量名 '+(i+1)} value={v.key} placeholder="变量名" spellCheck={false} onChange={e=>update(i,{key:e.target.value})}/>
          <input className="input" aria-label={'变量值 '+(i+1)} type={v.secret || confidential?'password':'text'} autoComplete="off" spellCheck={false}
            placeholder={v.secret || confidential?'填写凭据':isService?'https://api.example.com':'变量值'} value={v.value} onChange={e=>update(i,{value:e.target.value})}/>
          <input type="checkbox" aria-label={'保密 '+(i+1)} checked={v.secret || confidential} disabled={confidential} onChange={e=>update(i,{secret:e.target.checked})}/>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={'移除变量 '+(i+1)} onClick={()=>{setServices(services.filter((_,n)=>i!==n));change({...env,variables:env.variables.filter((_,n)=>i!==n)});}}><Icon name="x" size={14}/></button>
        </div>;
      })}
      {(!isService || !rows.some(({variable})=>variable.key==='baseUrl')) && <button className="btn btn-ghost btn-sm" onClick={()=>add(isService?'baseUrl':'')}><Icon name="plus" size={14}/>{isService?'添加默认服务':'添加变量'}</button>}
      </div>
    </section>;
  }
  return <>{table(true)}{table(false)}
    <label className="http-env-proxy">HTTP 代理<input className="input" placeholder="直连" spellCheck={false}
      value={env.proxyUrl??''} onChange={e=>change({...env,proxyUrl:e.target.value||undefined})}/></label>
  </>;
}
