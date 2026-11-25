import {Agent,ProxyAgent} from 'undici';

export class HttpProxyError extends Error {}

const direct=new Agent();

export function openHttpRoute(proxyUrl?:string,{proxyTunnel=false}={}){
  const proxy=proxyUrl?new ProxyAgent({uri:proxyUrl,proxyTunnel}):undefined;
  const dispatcher=proxy??direct;
  async function send(url:URL|string,options:RequestInit){
    const init={...options,dispatcher};
    try{return await fetch(url,init);}
    catch(error){
      options.signal?.throwIfAborted();
      if(!proxy)throw error;
      throw new HttpProxyError('无法通过代理 '+proxyUrl+' 连接到 '+new URL(url).host+'，请检查代理连接。',{cause:error});
    }
  }
  return {send,dispatcher,dispose:()=>proxy?.destroy()};
}
