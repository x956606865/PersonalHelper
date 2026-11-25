import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-review-oauth-'));
const shots=path.resolve('docs/plans/assets/review-part2/oauth');
const qa={id:randomUUID(),name:'QA'},local={id:randomUUID(),name:'本机'},other= randomUUID();
const requestId=randomUUID(),clientSecret=randomUUID();
const auth={kind:'oauth2',tokenUrl:'{{tokenUrl}}',clientIdVariable:'client',clientSecretVariable:'secret',scope:''};
const issued=new Set(),exchanges=[],business=[],started=[];
let app,page,base;
const issuer=createServer(async(req,res)=>{
  const url=new URL(req.url,base);
  res.setHeader('Content-Type','application/json');
  if(url.pathname==='/authorize'){
    const callback=url.searchParams.get('redirect_uri');started.push(callback);
    if(url.searchParams.get('scope')==='hold'){res.end('{}');return;}
    const destination=new URL(callback);
    destination.searchParams.set('state',url.searchParams.get('state'));
    destination.searchParams.set('code',randomUUID());
    res.writeHead(302,{Location:destination.href}).end();return;
  }
  if(url.pathname.startsWith('/token')){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const grant=new URLSearchParams(Buffer.concat(chunks).toString()).get('grant_type');
    exchanges.push(grant);
    if(url.pathname.endsWith('/large')){
      const body=JSON.stringify({access_token:'unused',token_type:'Bearer',extra:'x'.repeat(1024*1024)});
      if(grant==='authorization_code')res.setHeader('Content-Length',String(Buffer.byteLength(body)));
      res.write(body.slice(0,4096));res.end(body.slice(4096));return;
    }
    const token=randomUUID();issued.add('Bearer '+token);
    res.end(JSON.stringify({access_token:token,token_type:'Bearer',expires_in:3600}));return;
  }
  if(url.pathname==='/account'){
    const valid=issued.has(req.headers.authorization);
    business.push(valid);res.writeHead(valid?200:401).end('{"ok":true}');return;
  }
  res.writeHead(404).end('{}');
});
async function freeCallback(){
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const uri='http://127.0.0.1:'+server.address().port+'/callback';await new Promise(resolve=>server.close(resolve));return uri;
}
async function callbackReleased(uri){
  const server=createServer();server.listen(Number(new URL(uri).port),'127.0.0.1');
  await once(server,'listening');await new Promise(resolve=>server.close(resolve));
}
const environment=e=>({...e,variables:[{key:'tokenUrl',value:base+'/token/large',secret:false},
  {key:'client',value:'test-client',secret:false},{key:'secret',value:clientSecret,secret:true}]});
const button=name=>page.getByRole('button',{name,exact:true});
function login(action,context,project){
  return page.evaluate(({action,context,project})=>(project?window.reiPanel.httpForProject(project):window.reiPanel.http).browserLogin(action,context),{action,context,project});
}
function send(env,project){
  const oauth={tokenUrl:base+'/token',scope:'',clientId:'test-client',clientSecret};
  return page.evaluate(({env,project,base,auth,oauth,requestId})=>(project?window.reiPanel.httpForProject(project):window.reiPanel.http).send(
    {method:'GET',url:base+'/account',headers:[],body:''},{environment:env,requestId,name:'账号',sendId:crypto.randomUUID(),secrets:[],auth,oauth}),
    {env,project,base,auth,oauth,requestId});
}
async function waitForLogin(uri){
  for(let i=0;i<100 && !started.includes(uri);i++)await pause(50);
  assert.ok(started.includes(uri),'local authorize endpoint reached');
}
try{
  await mkdir(shots,{recursive:true});issuer.listen(0,'127.0.0.1');await once(issuer,'listening');
  base='http://127.0.0.1:'+issuer.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  // Follow the isolated issuer's redirects via HTTP instead of opening a tab in the user's browser.
  await app.evaluate(({shell},issuer)=>{shell.openExternal=async href=>{
    if(new URL(href).origin!==issuer)throw new Error('Unexpected issuer');
    const response=await fetch(href);await response.text();
  };},base);
  await page.evaluate(async({qa,local,other,requestId,base,auth})=>{
    const {http,projects,httpForProject}=window.reiPanel;
    const result=await projects.create({id:other,name:'隔离项目',category:'software'});if(!result.ok)throw new Error(result.error.message);
    await http.saveEnvironment(qa);await http.saveEnvironment(local);await httpForProject(other).saveEnvironment(qa);
    await http.save({id:requestId,name:'检查账号',auth,request:{method:'GET',url:base+'/account',headers:[],body:''}});
  },{qa:environment(qa),local:environment(local),other,requestId,base,auth});
  const context={environment:qa.id,origin:base,grant:{clientId:'test-client',tokenUrl:base+'/token',scope:'',
    authorizationUrl:base+'/authorize',redirectUri:await freeCallback()}};
  const localContext={...context,environment:local.id};
  for(const [ctx,project] of [[context],[localContext],[context,other]])assert.ok(await login('start',ctx,project));
  for(const [env,project] of [[qa],[local],[qa,other]]){
    assert.equal((await send(env,project)).status,200);assert.equal((await send(env,project)).timing.oauthReused,true);
  }
  assert.equal(exchanges.filter(g=>g==='client_credentials').length,3);
  const held={...context,grant:{...context.grant,scope:'hold',redirectUri:await freeCallback()}};
  const pending=login('start',held);await waitForLogin(held.grant.redirectUri);
  const otherHeld={...held,environment:local.id,grant:{...held.grant,redirectUri:await freeCallback()}};
  const otherPending=login('start',otherHeld);await waitForLogin(otherHeld.grant.redirectUri);
  await button('接口').click();await button('GET 检查账号').click();
  const picker=page.getByLabel('当前环境',{exact:true});
  await picker.selectOption(qa.id);await picker.selectOption('manage');await button('删除 QA').click();
  const confirmation=page.getByRole('dialog',{name:'删除环境「QA」？'});
  await confirmation.getByText(/清除 OAuth 凭据/).waitFor();
  await page.mouse.move(0,0);await confirmation.screenshot({path:path.join(shots,'delete-environment.png'),animations:'disabled'});
  await confirmation.getByRole('button',{name:'删除环境'}).click();
  await page.getByRole('dialog',{name:'管理环境'}).waitFor();await button('关闭').last().click();
  assert.equal(await pending,null);await callbackReleased(held.grant.redirectUri);
  assert.equal(await login('status',context),null);
  assert.ok(await login('status',localContext));assert.ok(await login('status',context,other));
  assert.equal((await fetch(otherHeld.grant.redirectUri)).status,400);
  await login('cancel',otherHeld);assert.equal(await otherPending,null);
  for(const [env,project] of [[local],[qa,other]])assert.equal((await send(env,project)).timing.oauthReused,true);
  await page.evaluate(env=>window.reiPanel.http.saveEnvironment(env),environment(qa));
  assert.equal((await send(qa)).status,200);assert.equal(exchanges.filter(g=>g==='client_credentials').length,4);
  const before=business.length;
  const largeLogin={...localContext,grant:{...context.grant,tokenUrl:base+'/token/large'}};
  await assert.rejects(login('start',largeLogin),/超过 1 MiB/);
  assert.equal(await login('status',largeLogin),null);await callbackReleased(context.grant.redirectUri);
  await picker.selectOption(local.id);await button('发送').click();
  const err=page.getByText('OAuth Token 响应超过 1 MiB。',{exact:true});
  await err.first().waitFor();await page.mouse.move(0,0);
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'token-size-limit.png'),animations:'disabled'});
  assert.equal(business.length,before);assert.ok(business.every(Boolean));
  console.log(JSON.stringify({canceledCallbackReleased:true,otherPendingPreserved:true,deletedSessionCleared:true,
    otherEnvironmentAndProjectSessionsPreserved:true,clientCredentialExchangesAfterRecreation:4,
    rejectedGrantTypes:['authorization_code','client_credentials'],businessRequests:business.length},null,2));
}finally{
  try{await app?.close();}finally{issuer.closeAllConnections();issuer.close();await rm(profile,{recursive:true,force:true});}
}
