import {Agent,ProxyAgent} from 'undici';

export class HttpProxyError extends Error {}

const direct=new Agent();

export function openHttpRoute(proxyUrl?:string){
  const proxy=proxyUrl?new ProxyAgent({uri:proxyUrl,proxyTunnel:false}):undefined;
  async function send(url:URL|string,options:RequestInit){
    const init={...options,dispatcher:proxy??direct};
    try{return await fetch(url,init);}
    catch(error){
      options.signal?.throwIfAborted();
      if(!proxy)throw error;
      throw new HttpProxyError('无法通过代理 '+proxyUrl+' 连接到 '+new URL(url).host+'，请检查代理连接。',{cause:error});
    }
  }
  return {send,dispose:()=>proxy?.destroy()};
}
