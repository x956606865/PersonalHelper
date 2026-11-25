import {HttpProxyError} from './http-route';
import {createHash} from 'node:crypto';
import type {OAuthCredentials} from '../contracts/http-oauth';

const tokens=new Map<string,{value:string;expires:number}>();
const encoded=(value:string)=>new URLSearchParams([['',value]]).toString().slice(1);

export async function clientCredentialsToken(environment:string,credentials:OAuthCredentials,signal:AbortSignal,send:(url:string,init:RequestInit)=>Promise<Response>){
  const {tokenUrl,clientId,clientSecret,scope}=credentials;
  const key=createHash('sha256').update(JSON.stringify([environment,tokenUrl,clientId,clientSecret,scope])).digest('hex');
  const started=Date.now();
  for(const [id,entry] of tokens)if(entry.expires<=started)tokens.delete(id);
  const cached=tokens.get(key);
  if(cached)return {token:cached.value,reused:true};

  const body=new URLSearchParams({grant_type:'client_credentials'});
  if(scope)body.set('scope',scope);
  const basic=Buffer.from(encoded(clientId)+':'+encoded(clientSecret)).toString('base64');
  let response:Response;
  try{
    response=await send(tokenUrl,{method:'POST',headers:{Authorization:'Basic '+basic,Accept:'application/json'},body,redirect:'manual',signal});
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof HttpProxyError)throw error;
    throw new Error('无法连接 OAuth Token 服务，请检查 Token URL。');
  }
  if(!response.ok){
    await response.body?.cancel();
    throw new Error('OAuth Token 服务返回 HTTP '+response.status+'，请检查 Token URL、客户端凭据和 Scope。');
  }
  const data=await response.json().catch(()=>null);
  signal.throwIfAborted();
  if(typeof data?.access_token!=='string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(data.access_token) || String(data.token_type).toLowerCase()!=='bearer')
    throw new Error('OAuth Token 服务未返回有效的 Bearer Token。');
  const seconds=Number(data.expires_in);
  if(Number.isSafeInteger(seconds) && seconds>0)tokens.set(key,{value:data.access_token,expires:started+seconds*1000});
  return {token:data.access_token as string,reused:false};
}
