import {openHttpRoute} from './http-route';
import {readOAuthToken} from './http-oauth';
import {randomBytes,createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {type BrowserLoginContext} from '../contracts/http-oauth';

const sessions=new Map<string,{project:string;environment:string;token:string;expiresAt:number|null}>();

export function clearBrowserSessions(project:string,environment:string){
  for(const [key,entry] of sessions)if(entry.project===project && entry.environment===environment)sessions.delete(key);
}

export function browserSessionKey(project:string,context:BrowserLoginContext){
  const {environment,origin,grant}=context;
  return JSON.stringify([project,environment,context.proxyUrl,new URL(origin).origin,grant.authorizationUrl,grant.tokenUrl,grant.clientId,grant.scope,grant.redirectUri]);
}
export function browserSession(key:string){
  const session=sessions.get(key);
  if(session?.expiresAt!=null && session.expiresAt<=Date.now()){sessions.delete(key);return undefined;}
  return session;
}

export async function loginInBrowser(project:string,context:BrowserLoginContext,open:(url:string)=>Promise<void>,signal:AbortSignal){
  const {environment,grant,proxyUrl}=context;
  const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
  const callback=new URL(grant.redirectUri);
  const authorize=new URL(grant.authorizationUrl);
  for(const [name,value] of Object.entries({response_type:'code',client_id:grant.clientId,redirect_uri:grant.redirectUri,
    scope:grant.scope,state,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')})){
    authorize.searchParams.set(name,value);
  }
  const server=createServer();
  const route=openHttpRoute(proxyUrl);
  try{
    const code=await new Promise<string>((resolve,reject)=>{
      if(signal.aborted){reject(signal.reason);return;}
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      server.once('error',()=>reject(new Error('无法监听回调地址，请检查端口是否已被占用。')));
      server.on('request',(req,res)=>{
        const url=URL.parse(req.url??'',callback);
        if(req.method!=='GET' || req.headers.host!==callback.host || !url || url.origin!==callback.origin ||
          url.pathname!==callback.pathname || url.searchParams.get('state')!==state){res.writeHead(400).end();return;}
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}).end('请返回 Rei 工作台查看登录结果。');
        const code=url.searchParams.get('code');
        if(url.searchParams.has('error') || !code)reject(new Error('登录未获授权。'));
        else resolve(code);
      });
      server.listen(Number(callback.port),'127.0.0.1',()=>{
        if(!signal.aborted)void open(authorize.href).catch(()=>reject(new Error('无法打开默认浏览器。')));
      });
    });
    signal.throwIfAborted();
    const response=await route.send(grant.tokenUrl,{method:'POST',redirect:'manual',signal,headers:{Accept:'application/json'},
      body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:verifier,client_id:grant.clientId,redirect_uri:grant.redirectUri})});
    if(!response.ok){await response.body?.cancel();throw new Error('OAuth Token 服务返回 HTTP '+response.status+'。');}
    const {token,expiresIn}=await readOAuthToken(response,signal);
    signal.throwIfAborted();
    const seconds=Number(expiresIn);
    if(expiresIn!=null && (!Number.isSafeInteger(seconds) || seconds<=0))throw new Error('OAuth Token 有效期无效，请重新登录。');
    const expiresAt=expiresIn==null?null:Date.now()+seconds*1000;
    sessions.set(browserSessionKey(project,context),{project,environment,token,expiresAt});
    return {expiresAt};
  }finally{server.close();server.closeAllConnections();await route.dispose();}
}
