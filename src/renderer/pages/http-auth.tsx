import {useId} from 'react';
import type {HttpAuth} from '../../contracts/http-auth';

export function AuthFields({auth,change,inherit,variables,source}:{auth?:HttpAuth;change:(auth:HttpAuth|undefined)=>void;
  inherit:string;variables:string[];source?:string}){
  const list=useId();
  return <div className="http-auth-fields"><label className="http-label">鉴权方式<select className="input" value={auth?.kind??'inherit'} onChange={e=>{
    const variable=auth && auth.kind!=='none'?auth.variable:'';
    switch(e.target.value){
      case 'none':change({kind:'none'});break;
      case 'bearer':change({kind:'bearer',variable:variable||'token'});break;
      case 'apiKey':change({kind:'apiKey',header:'X-API-Key',variable:variable||'apiKey'});break;
      default:change(undefined);
    }
  }}><option value="inherit">{inherit}</option><option value="none">无需鉴权</option><option value="bearer">Bearer Token</option><option value="apiKey">API Key（请求头）</option></select></label>
  {auth?.kind==='apiKey' && <label className="http-label">请求头名称<input className="input" value={auth.header} spellCheck={false} onChange={e=>change({...auth,header:e.target.value})}/></label>}
  {auth && auth.kind!=='none' && <label className="http-label">环境变量名<input className="input" list={list} value={auth.variable} placeholder="变量名" spellCheck={false} onChange={e=>change({...auth,variable:e.target.value})}/>
    <datalist id={list}>{variables.map(v=><option key={v} value={v}/>)}</datalist></label>}
  {!auth && source && <p className="http-auth-source">{source}</p>}
  </div>;
}
