import {useEffect,useState} from 'react';
import {editableCookie,type HttpCookie,type HttpCookieKey} from '../../contracts/http-client';
import type {HttpEnvironment} from '../../contracts/http-environment';
import {Dialog,Notice} from '../components/ui';
import {useHttpProject} from './http-project-context';

function localDate(timestamp:number){
  const date=new Date(timestamp);
  return new Date(timestamp-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
}
type CookieFormProps={initial?:HttpCookie;hostname:string;environmentName:string;close:()=>void;
  save:(cookie:HttpCookie,original:HttpCookieKey|null)=>Promise<void>};
function CookieForm({initial,hostname,environmentName,close,save}:CookieFormProps){
  const [cookie,setCookie]=useState<HttpCookie>(()=>initial??{name:'',value:'',domain:hostname,path:'/',secure:false,
    hostOnly:true,httpOnly:false,expires:Date.now()+30*86400000});
  const [session,setSession]=useState(cookie.expires===null);
  const [date,setDate]=useState(()=>localDate(cookie.expires??Date.now()+30*86400000));
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(){
    if(busy)return;
    const expires=session?null:initial?.expires && date===localDate(initial.expires)?initial.expires:new Date(date).getTime();
    if(expires!==null && !(expires>Date.now())){setError('请选择未来的到期时间。');return;}
    const result=editableCookie.safeParse({...cookie,name:cookie.name.trim(),expires});
    if(!result.success){setError(result.error.issues[0]!.message);return;}
    setBusy(true);setError('');
    try{
      await save(result.data,initial?{domain:initial.domain,path:initial.path,name:initial.name}:null);
      close();
    }catch(e){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,''));}
    finally{setBusy(false);}
  }
  return <Dialog title={environmentName+(initial?' · 编辑 Cookie':' · 新增 Cookie')} onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || !cookie.name.trim() || !cookie.domain.trim()} onClick={()=>void submit()}>保存 Cookie</button></>}>
    <div className="http-cookie-form">
      <label className="http-label">名称<input className="input" value={cookie.name} autoFocus spellCheck={false} onChange={e=>setCookie({...cookie,name:e.target.value})}/></label>
      <label className="http-label">值<input className="input" type="password" autoComplete="off" value={cookie.value} onChange={e=>setCookie({...cookie,value:e.target.value})}/></label>
      <label className="http-label">域名<input className="input" placeholder="api.example.com" value={cookie.domain} spellCheck={false} onChange={e=>setCookie({...cookie,domain:e.target.value})}/></label>
      <label className="http-label">路径<input className="input" value={cookie.path} spellCheck={false} onChange={e=>setCookie({...cookie,path:e.target.value})}/></label>
      <label className="http-label">有效期<select className="input" aria-label="有效期" value={session?'session':'date'} onChange={e=>setSession(e.target.value==='session')}>
        <option value="date">指定时间</option><option value="session">会话结束</option></select></label>
      {!session && <label className="http-label">到期时间<input className="input" type="datetime-local" step="1" value={date} onChange={e=>setDate(e.target.value)}/></label>}
      <div className="http-cookie-flags">
        <label><input type="checkbox" checked={!cookie.hostOnly} onChange={e=>setCookie({...cookie,hostOnly:!e.target.checked})}/>包含子域名</label>
        <label><input type="checkbox" checked={cookie.secure} onChange={e=>setCookie({...cookie,secure:e.target.checked})}/>Secure</label>
        <label><input type="checkbox" checked={cookie.httpOnly} onChange={e=>setCookie({...cookie,httpOnly:e.target.checked})}/>HttpOnly</label>
      </div>
    </div>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

export function HttpCookieDialog({environment,url,close}:{environment?:HttpEnvironment;url:string;close:()=>void}){
  const {client}=useHttpProject();
  const id=environment?.id??null,name=environment?.name??'无环境';
  const [rows,setRows]=useState<HttpCookie[]>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [edit,setEdit]=useState<HttpCookie|'new'>();
  useEffect(()=>{
    let active=true;
    client.listCookies(id).then(list=>{if(active)setRows(list);},()=>{if(active)setError('读取 Cookie 失败。');});
    return ()=>{active=false;};
  },[client,id]);
  async function remove(cookie:HttpCookie){
    setBusy(true);setError('');
    try{
      const {domain,path,name}=cookie;
      setRows(await client.removeCookie(id,{domain,path,name}));
    }catch{setError('清除 Cookie 失败。');}
    finally{setBusy(false);}
  }
  if(edit)return <CookieForm initial={edit==='new'?undefined:edit} hostname={URL.canParse(url)?new URL(url).hostname:''} environmentName={name}
    close={()=>setEdit(undefined)} save={async(cookie,key)=>{setRows(await client.saveCookie(id,cookie,key));setError('');}}/>;
  return <Dialog title={name+' · Cookie'} closeLabel="关闭" onClose={close} footer={
    <button className="btn btn-secondary" disabled={!rows || busy} onClick={()=>setEdit('new')}>新增 Cookie</button>}>
    {error && <Notice tone="error">{error}</Notice>}
    {rows?.length?<ul className="http-cookie-list">{rows.map(cookie=>
      <li key={JSON.stringify([cookie.domain,cookie.path,cookie.name])}>
        <div className="http-cookie-info"><strong>{cookie.name}</strong><code>{cookie.hostOnly?'':'.'}{cookie.domain}{cookie.path}</code>
          <span>{[cookie.expires===null?'会话结束时过期':new Date(cookie.expires).toLocaleString()+' 到期',cookie.secure?'Secure':'',cookie.httpOnly?'HttpOnly':''].filter(Boolean).join(' · ')}</span>
          <details><summary>查看值</summary><code>{cookie.value}</code></details>
        </div>
        <div className="http-cookie-actions">
          <button className="btn btn-ghost btn-sm" aria-label={'编辑 '+cookie.name} disabled={busy} onClick={()=>setEdit(cookie)}>编辑</button>
          <button className="btn btn-ghost btn-sm" aria-label={'清除 '+cookie.name} disabled={busy} onClick={()=>void remove(cookie)}>清除</button>
        </div>
      </li>)}</ul>:!error && <p role="status" className="http-cookie-empty">{rows?'当前环境没有 Cookie。':'正在读取…'}</p>}
  </Dialog>;
}
