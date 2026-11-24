import {useEffect,useState} from 'react';
import type {HttpCookie} from '../../contracts/http-client';
import type {HttpEnvironment} from '../../contracts/http-environment';
import {Dialog,Notice} from '../components/ui';
import {useHttpProject} from './http-project-context';

export function HttpCookieDialog({environment,close}:{environment?:HttpEnvironment;close:()=>void}){
  const {client}=useHttpProject();
  const id=environment?.id??null;
  const [rows,setRows]=useState<HttpCookie[]>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    client.listCookies(id).then(list=>{if(active)setRows(list);},()=>{if(active)setError('读取 Cookie 失败。');});
    return ()=>{active=false;};
  },[id]);
  async function remove(cookie:HttpCookie){
    setBusy(true);setError('');
    try{
      const {domain,path,name}=cookie;
      setRows(await client.removeCookie(id,{domain,path,name}));
    }catch{setError('清除 Cookie 失败。');}
    finally{setBusy(false);}
  }
  return <Dialog title={(environment?.name??'无环境')+' · Cookie'} closeLabel="关闭" onClose={close}>
    {error && <Notice tone="error">{error}</Notice>}
    {rows?.length?<ul className="http-cookie-list">{rows.map(cookie=>
      <li key={JSON.stringify([cookie.domain,cookie.path,cookie.name])}>
        <div className="http-cookie-info"><strong>{cookie.name}</strong><code>{cookie.domain}{cookie.path}</code>
          <span>{[cookie.expires===null?'会话结束时过期':new Date(cookie.expires).toLocaleString()+' 到期',cookie.secure?'Secure':'',cookie.httpOnly?'HttpOnly':''].filter(Boolean).join(' · ')}</span>
          <details><summary>查看值</summary><code>{cookie.value}</code></details>
        </div>
        <button className="btn btn-secondary btn-sm" aria-label={'清除 '+cookie.name} disabled={busy} onClick={()=>void remove(cookie)}>清除</button>
      </li>)}</ul>:!error && <p role="status" className="http-cookie-empty">{rows?'当前环境没有 Cookie。':'正在读取…'}</p>}
  </Dialog>;
}
