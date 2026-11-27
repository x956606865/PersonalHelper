import {editCurrentEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-oauth-'));
const shots=path.resolve('docs/plans/assets/http-oauth');
const services=[];
let app,page;
async function endpoint(name,ttl){
  const env={name,id:randomUUID(),client:name+' client:/',secret:randomUUID()+' :+"',issued:[],calls:[],exchanges:0};
  const form=v=>new URLSearchParams([['',v]]).toString().slice(1);
  const expectedBasic='Basic '+Buffer.from(form(env.client)+':'+form(env.secret)).toString('base64');
  const server=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/oauth/token'){
      env.exchanges++;
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const fields=[...new URLSearchParams(Buffer.concat(chunks).toString())];
      if(req.method!=='POST' || req.headers.authorization!==expectedBasic || JSON.stringify(fields)!==JSON.stringify([['grant_type','client_credentials'],['scope','orders.read orders.list']])){
        res.writeHead(401);res.end(JSON.stringify({error:'invalid_client',message:env.secret}));return;
      }
      const token=randomUUID();env.issued.push({token,expires:Date.now()+ttl*1000});
      res.end(JSON.stringify({access_token:token,token_type:'Bearer',expires_in:ttl}));return;
    }
    const last=env.issued.at(-1);
    const ok=last && Date.now()<last.expires && req.headers.authorization==='Bearer '+last.token && req.url==='/orders' && req.method==='POST';
    env.calls.push(req.headers.authorization);
    res.writeHead(ok?200:401);
    res.end(JSON.stringify({request:name+'-'+env.calls.length,echo:last?.token,extra:env.secret}));
  });
  services.push({server,env});server.listen(0,'127.0.0.1');await once(server,'listening');
  env.base='http://127.0.0.1:'+server.address().port;return env;
}
function safe(text){
  for(const {env} of services){
    for(const value of [env.secret.split(' ')[0],...env.issued.map(r=>r.token)])assert.ok(!text.includes(value),'Credential leaked');
  }
}
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const select=id=>field('当前环境').selectOption(id);
async function shot(area,name){
  await page.mouse.move(2,2);await page.locator('.toast').first().waitFor({state:'hidden'});
  await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function send(env,n){
  await button('发送').click();await response().getByText('200 OK',{exact:true}).waitFor();
  assert.equal(env.calls.length,n);
  assert.equal(env.calls.at(-1),'Bearer '+env.issued.at(-1).token);
  safe(await response().innerText());
}
try{
  await mkdir(shots,{recursive:true});
  const qa=await endpoint('QA',5),local=await endpoint('本机',120);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async envs=>{
    const http=window.reiPanel.http;
    for(const {id,name,base,client,secret} of envs)await http.saveEnvironment({id,name,variables:[
      {key:'baseUrl',value:base,secret:false},{key:'clientId',value:client,secret:false},{key:'orderCredential',value:secret,secret:false}]});
    const folder=await http.createFolder(null,'订单');
    await http.save({id:crypto.randomUUID(),name:'查订单',folderId:folder.id,request:{method:'POST',url:'{{baseUrl}}/orders',headers:[],body:''}});
  },[qa,local]);
  await button('接口').click();await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'设置鉴权'}).click();
  await dialog().getByLabel('鉴权方式').selectOption('oauth2');
  await field('Token URL').fill('{{baseUrl}}/oauth/token');await field('Client ID 变量').fill('clientId');
  await field('Client Secret 变量').fill('orderCredential');await field('Scope（可选）').fill('orders.read orders.list');
  await shot(dialog(),'folder-auth');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await button('POST 查订单').click();await button('鉴权').click();await select(qa.id);
  await page.getByText('订单 · OAuth 2.0 客户端凭据',{exact:true}).waitFor();
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.oauthCurl=text;};});
  await button('复制为 cURL').click();await page.getByText('已复制 cURL，运行前请设置 ACCESS_TOKEN',{exact:true}).waitFor();
  const curl=await app.evaluate(()=>globalThis.oauthCurl);safe(curl);assert.match(curl,/ACCESS_TOKEN/);
  const counts=()=>[qa.exchanges,qa.calls.length,local.exchanges,local.calls.length];
  assert.deepEqual(counts(),[0,0,0,0]);
  await send(qa,1);await send(qa,2);assert.deepEqual(counts(),[1,2,0,0]);assert.equal(qa.calls[0],qa.calls[1]);
  await select(local.id);await send(local,1);assert.deepEqual(counts(),[1,2,1,1]);
  assert.notEqual(local.calls[0],qa.calls[0]);
  await select(qa.id);await wait(Math.max(0,qa.issued[0].expires-Date.now()+50));await send(qa,3);
  assert.deepEqual(counts(),[2,3,1,1]);assert.notEqual(qa.calls[2],qa.calls[0]);
  await response().getByRole('button',{name:'实际请求'}).click();
  const snap=response().getByRole('region',{name:'实际请求快照'});await snap.getByText('Bearer ••••',{exact:true}).waitFor();
  await shot(response(),'qa-request');
  const records=await page.evaluate(async()=>{
    const http=window.reiPanel.http;
    return Promise.all((await http.history({page:0})).items.map(row=>http.historyDetail(row.id)));
  });
  assert.equal(records.length,4);safe(JSON.stringify(records));
  for(const row of records){
    assert.equal(row.status,200);assert.equal(JSON.parse(row.body).echo,'••••');assert.equal(JSON.parse(row.body).extra,'••••');
    assert.equal(row.sentRequest.edit.auth.kind,'oauth2');
  }
  for(const env of [qa,local]){
    await select(env.id);const file=path.join(root,env.name+'.json');
    await chooseDestination(app,file,env.name+'.postman_environment.json');await select('export');
    await page.getByText('已导出环境「'+env.name+'」，凭据值已留空',{exact:true}).waitFor();
    const raw=await readFile(file,'utf8');safe(raw);
    const secret=JSON.parse(raw).values.find(v=>v.key==='orderCredential');assert.equal(secret.type,'secret');assert.equal(secret.value,'');
  }
  const file=path.join(root,'orders.json');await chooseDestination(app,file,'订单.postman_collection.json');
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  const raw=await readFile(file,'utf8');safe(raw);
  const auth=JSON.parse(raw).item[0].auth;
  assert.equal(auth.type,'oauth2');assert.deepEqual(Object.fromEntries(auth.oauth2.map(x=>[x.key,x.value])),{
    grant_type:'client_credentials',accessTokenUrl:'{{baseUrl}}/oauth/token',clientId:'{{clientId}}',clientSecret:'{{orderCredential}}',scope:'orders.read orders.list',client_authentication:'header'});
  assert.deepEqual(counts(),[2,3,1,1]);
  // Rotate the local secret after caching. The old grant must no longer authorize a send.
  await editCurrentEnvironment(page);await field('变量值 3').fill('wrong-fixture');await saveAndSelectEnvironment(page);
  await button('发送').click();await page.getByText(/OAuth Token 服务返回 HTTP 401/).first().waitFor();
  assert.deepEqual(counts(),[2,3,2,1]);
  await app.close();app=undefined;
  const dbFiles=(await readdir(root)).filter(f=>f.startsWith('http-history.sqlite'));assert.ok(dbFiles.length);
  for(const f of dbFiles)safe(await readFile(path.join(root,f),'latin1'));
  console.log('PASS: warm QA grant 1/2, independent LOCAL grant 1/1, expired QA grant 2/3. Rotated invalid LOCAL secret: 401, zero extra business calls. History, snapshots, cURL and Postman files masked.');
}finally{
  try{await app?.close();}finally{for(const {server} of services){server.closeAllConnections();server.close();}await rm(root,{recursive:true,force:true});}
}
