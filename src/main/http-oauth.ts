import {HttpProxyError} from './http-route';
import {createHash} from 'node:crypto';
import type {OAuthCredentials} from '../contracts/http-oauth';

type CachedToken={value:string;expires:number};
const tokensByEnvironment=new Map<string,Map<string,CachedToken>>();
const encoded=(value:string)=>new URLSearchParams([['',value]]).toString().slice(1);

export function clearClientTokens(environment:string){
  tokensByEnvironment.delete(environment);
}

export async function readOAuthToken(response:Response,signal:AbortSignal){
  const limit=1024*1024,reader=response.body?.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  if(reader){
    try{
      if(Number(response.headers.get('content-length'))>limit){
        await reader.cancel();
        throw new Error('OAuth Token 响应超过 1 MiB。');
      }
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>limit){
          await reader.cancel();
          throw new Error('OAuth Token 响应超过 1 MiB。');
        }
        chunks.push(value);
      }
    }finally{reader.releaseLock();}
  }
  signal.throwIfAborted();
  let data;
  try{data=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}catch{/* Report an invalid token response below. */}
  if(typeof data?.access_token!=='string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(data.access_token) || String(data.token_type).toLowerCase()!=='bearer')
    throw new Error('OAuth Token 服务未返回有效的 Bearer Token。');
  return {token:data.access_token as string,expiresIn:data.expires_in as unknown};
}

export async function clientCredentialsToken(environment:string,credentials:OAuthCredentials,signal:AbortSignal,send:(url:string,init:RequestInit)=>Promise<Response>){
  const {tokenUrl,clientId,clientSecret,scope}=credentials;
  const key=createHash('sha256').update(JSON.stringify([tokenUrl,clientId,clientSecret,scope])).digest('hex');
  const started=Date.now();
  for(const entries of tokensByEnvironment.values()){
    for(const [id,entry] of entries)if(entry.expires<=started)entries.delete(id);
  }
  let tokens=tokensByEnvironment.get(environment);
  if(!tokens){tokens=new Map();tokensByEnvironment.set(environment,tokens);}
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
  const {token,expiresIn}=await readOAuthToken(response,signal);
  const seconds=Number(expiresIn);
  if(Number.isSafeInteger(seconds) && seconds>0)tokens.set(key,{value:token,expires:started+seconds*1000});
  return {token,reused:false};
}
