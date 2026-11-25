import {useEffect,useState} from 'react';
import {useHttpProject} from './http-project-context';

export function useHttpCookiePreview(envId:string|null,cookieTarget?:string){
  const {client}=useHttpProject();
  const [cookie,setCookie]=useState<'loading'|'present'|'absent'|'error'>('loading');
  useEffect(()=>{
    setCookie('loading');
    if(!cookieTarget)return;
    let active=true;
    client.previewCookies(envId,cookieTarget).then(found=>{if(active)setCookie(found?'present':'absent');},
      ()=>{if(active)setCookie('error');});
    return ()=>{active=false;};
  },[client,envId,cookieTarget]);
  return cookie;
}
