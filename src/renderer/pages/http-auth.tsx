import {defaultOAuthCallback} from '../../contracts/http-oauth';
import {useId} from 'react';
import type {HttpAuth} from '../../contracts/http-auth';

export function AuthFields({auth,change,inherit,variables,source,http=true}:{http?:boolean;auth?:HttpAuth;change:(auth:HttpAuth|undefined)=>void;
  inherit:string;variables:string[];source?:string}){
  const list=useId();
  function variableField(label:string,value:string,set:(value:string)=>void){
    return <label className="http-label">{label}<input className="input" list={list} value={value} placeholder="变量名"
      autoComplete="off" spellCheck={false} onChange={e=>set(e.target.value)}/></label>;
  }
  return <div className="http-auth-fields" data-kind={auth?.kind}><label className="http-label">鉴权方式<select className="input" aria-label="鉴权方式" value={auth?.kind??'inherit'} onChange={e=>{
    const variable=auth && 'variable' in auth?auth.variable:'';
    switch(e.target.value){
      case 'none':change({kind:'none'});break;
      case 'pkce':change({kind:'pkce',authorizationUrl:'{{baseUrl}}/oauth/authorize',tokenUrl:'{{baseUrl}}/oauth/token',clientIdVariable:'clientId',scope:'',redirectUri:defaultOAuthCallback});break;
      case 'oauth2':change({kind:'oauth2',tokenUrl:'{{baseUrl}}/oauth/token',clientIdVariable:'clientId',clientSecretVariable:'clientSecret',scope:''});break;
      case 'basic':change({kind:'basic',usernameVariable:'apiUsername',passwordVariable:'apiPassword'});break;
      case 'bearer':change({kind:'bearer',variable:variable||'token'});break;
      case 'queryApiKey':change({kind:'queryApiKey',param:'api_key',variable:variable||'apiKey'});break;
      case 'apiKey':change({kind:'apiKey',header:'X-API-Key',variable:variable||'apiKey'});break;
      default:change(undefined);
    }
  }}><option value="inherit">{inherit}</option><option value="none">无需鉴权</option><option value="basic">Basic Auth</option>{(http || auth?.kind==='oauth2') && <option value="oauth2">OAuth 2.0 · 客户端凭据</option>}{(http || auth?.kind==='pkce') && <option value="pkce">OAuth 2.0 · 浏览器登录（PKCE）</option>}<option value="bearer">Bearer Token</option><option value="apiKey">API Key（请求头）</option><option value="queryApiKey">API Key（查询参数）</option></select></label>
  {auth?.kind==='queryApiKey' && <label className="http-label">查询参数名<input className="input" value={auth.param} spellCheck={false} onChange={e=>change({...auth,param:e.target.value})}/></label>}
  {auth?.kind==='apiKey' && <label className="http-label">请求头名称<input className="input" value={auth.header} spellCheck={false} onChange={e=>change({...auth,header:e.target.value})}/></label>}
  {auth && 'variable' in auth && variableField('环境变量名',auth.variable,variable=>change({...auth,variable}))}
  {auth?.kind==='pkce' && <label className="http-label http-auth-url">授权 URL<input className="input" spellCheck={false} value={auth.authorizationUrl} onChange={e=>change({...auth,authorizationUrl:e.target.value})}/></label>}
  {(auth?.kind==='oauth2' || auth?.kind==='pkce') && <>
    <label className="http-label http-auth-url">Token URL<input className="input" value={auth.tokenUrl} placeholder="https:// 或 {{tokenUrl}}" spellCheck={false} onChange={e=>change({...auth,tokenUrl:e.target.value})}/></label>
    {variableField('Client ID 变量',auth.clientIdVariable,clientIdVariable=>change({...auth,clientIdVariable}))}
    {auth.kind==='oauth2' && variableField('Client Secret 变量',auth.clientSecretVariable,clientSecretVariable=>change({...auth,clientSecretVariable}))}
    <label className={auth.kind==='pkce'?'http-label':'http-label http-auth-scope'}>Scope（可选）<input className="input" value={auth.scope} placeholder="多个权限用空格分隔" spellCheck={false} onChange={e=>change({...auth,scope:e.target.value})}/></label>
    {auth.kind==='pkce' && <label className="http-label http-auth-url">本机回调地址<input className="input" spellCheck={false} value={auth.redirectUri} onChange={e=>change({...auth,redirectUri:e.target.value})}/></label>}
  </>}
  {auth?.kind==='basic' && <>
    {variableField('用户名变量',auth.usernameVariable,usernameVariable=>change({...auth,usernameVariable}))}
    {variableField('密码变量',auth.passwordVariable,passwordVariable=>change({...auth,passwordVariable}))}
  </>}
  <datalist id={list}>{variables.map(v=><option key={v} value={v}/>)}</datalist>
  {!auth && source && <p className="http-auth-source">{source}</p>}
  </div>;
}
