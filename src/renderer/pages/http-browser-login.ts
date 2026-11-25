import {useEffect,useMemo,useRef,useState} from 'react';
import type {BrowserGrant,BrowserLoginContext,BrowserLoginStatus} from '../../contracts/http-oauth';
import type {HttpClient} from '../../contracts/http-client';

export function useBrowserLogin(client:HttpClient,environment:string|undefined,address:string,grant:BrowserGrant|undefined,proxyUrl?:string){
  const url=grant?URL.parse(address):null;
  const origin=url && ['http:','https:'].includes(url.protocol)?url.origin:undefined;
  const context=useMemo<BrowserLoginContext|undefined>(()=>environment && origin && grant?{environment,origin,grant,proxyUrl}:undefined,
    [environment,origin,proxyUrl,grant?.authorizationUrl,grant?.tokenUrl,grant?.clientId,grant?.scope,grant?.redirectUri]);
  const [state,setState]=useState<{context:BrowserLoginContext;session?:BrowserLoginStatus|null;pending?:boolean;error?:string}>();
  const current=useRef<BrowserLoginContext|undefined>(undefined);
  const pending=useRef<BrowserLoginContext|undefined>(undefined);
  useEffect(()=>{
    if(!context)return;
    current.current=context;
    let active=true;
    void client.browserLogin('status',context).then(session=>{
      if(active && !pending.current)setState({context,session});
    },()=>{if(active)setState({context,error:'无法读取登录状态。'});});
    return ()=>{
      active=false;current.current=undefined;
      if(pending.current===context){pending.current=undefined;void client.browserLogin('cancel',context).catch(()=>{});}
    };
  },[client,context]);
  const selected=context && state?.context===context?state:undefined;
  useEffect(()=>{
    const expires=selected?.session?.expiresAt;
    if(!context || !expires)return;
    let timer:ReturnType<typeof setTimeout>;
    function check(){
      const remaining=expires!-Date.now();
      if(remaining>0)timer=setTimeout(check,Math.min(remaining,2147483647));
      else if(current.current===context)setState({context:context!});
    }
    check();return ()=>clearTimeout(timer);
  },[context,selected?.session]);
  async function start(){
    if(!context || pending.current)return;
    const previous=selected?.session;
    pending.current=context;setState({context,pending:true});
    try{
      const session=await client.browserLogin('start',context);
      if(current.current===context)setState({context,session:session??previous});
    }catch(e){if(current.current===context)setState({context,session:previous,error:String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,'')});}
    finally{if(pending.current===context)pending.current=undefined;}
  }
  async function cancel(){
    if(context && pending.current===context)await client.browserLogin('cancel',context);
  }
  return {valid:!!context,ready:!!selected?.session,pending:!!selected?.pending,error:selected?.error,start,cancel};
}
