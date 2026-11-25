import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-pkce-')),shots=path.resolve('docs/plans/assets/http-pkce');
const clients=['本机','QA'].map(name=>({name,id:randomUUID(),clientId:randomUUID(),token:'test.'+randomUUID(),calls:0}));
const pending=new Map(),authorizations=[],exchanges=[],servers=[];
let mode='hold',app,page;
async function listen(handler){
  const server=createServer(handler);servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const counts=()=>clients.map(c=>c.calls);
function safe(text){for(const c of clients)assert.ok(!text.includes(c.token),'Token found in output');}
async function shot(name){await page.mouse.move(2,2);await page.locator('.toast:visible').last().waitFor({state:'hidden'});await page.locator('main.http-page:visible').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  const window=await app.browserWindow(page);await window.evaluate(w=>w.setContentSize(1440,900));
}
try{
  await mkdir(shots,{recursive:true});
  const issuer=await listen(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1'),q=url.searchParams;
    if(url.pathname==='/authorize'){
      const client=clients.find(c=>c.clientId===q.get('client_id'));
      if(!client || q.get('code_challenge_method')!=='S256' || !q.get('state') || q.get('response_type')!=='code' || q.get('scope')!=='profile.read'){
        res.writeHead(400).end();return;
      }
      authorizations.push({client,state:q.get('state'),challenge:q.get('code_challenge')});
      if(mode==='hold'){res.end('Rei OAuth test: cancel this login in the workbench.');return;}
      const target=new URL(q.get('redirect_uri'));target.searchParams.set('state',q.get('state'));
      const code=randomUUID();pending.set(code,{client,challenge:q.get('code_challenge'),redirect:q.get('redirect_uri')});
      target.searchParams.set('code',code);res.writeHead(302,{Location:target.href,'Cache-Control':'no-store'}).end();return;
    }
    if(url.pathname==='/token'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const f=new URLSearchParams(Buffer.concat(chunks).toString()),ticket=pending.get(f.get('code'));
      if(!ticket || req.method!=='POST' || f.get('grant_type')!=='authorization_code' || f.get('redirect_uri')!==ticket.redirect ||
        f.get('client_id')!==ticket.client.clientId || createHash('sha256').update(f.get('code_verifier')??'').digest('base64url')!==ticket.challenge){
        res.writeHead(401).end();return;
      }
      pending.delete(f.get('code'));exchanges.push(ticket.client.name);
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({access_token:ticket.client.token,token_type:'Bearer',expires_in:3600}));return;
    }
    res.writeHead(404).end();
  });
  for(const c of clients)c.base=await listen((req,res)=>{
    if(req.url!=='/me?view=detail'){res.writeHead(404).end();return;}
    c.calls++;const valid=req.headers.authorization==='Bearer '+c.token;
    res.writeHead(valid?200:401,{'Content-Type':'application/json'}).end(JSON.stringify(valid?{user:c.name,echo:c.token}:{error:'invalid credentials'}));
  });
  const redirectProbe=createServer();redirectProbe.listen(0,'127.0.0.1');await once(redirectProbe,'listening');
  const redirect='http://127.0.0.1:'+redirectProbe.address().port+'/oauth/callback';await new Promise(resolve=>redirectProbe.close(resolve));
  const spec={openapi:'3.1.0',info:{title:'用户接口',version:'1.0'},components:{securitySchemes:{userLogin:{type:'oauth2',
    flows:{authorizationCode:{authorizationUrl:issuer+'/authorize',tokenUrl:issuer+'/token',scopes:{'profile.read':'读取当前用户'}}}}}},
    paths:{'/me':{get:{tags:['账号'],summary:'我的账号',security:[{userLogin:['profile.read']}],responses:{200:{description:'当前用户'}}}}}};
  const source=path.join(profile,'account.json');await writeFile(source,JSON.stringify(spec));
  await launch();
  await page.evaluate(async envs=>{for(const e of envs)await window.reiPanel.http.saveEnvironment({id:e.id,name:e.name,
    variables:[{key:'baseUrl',value:e.base,secret:false},{key:'clientId',value:e.clientId,secret:false}]});},clients.map(({token,...env})=>env));
  await button('接口').click();await button('导入请求').click();await field('接口文件').setInputFiles(source);await button('导入 1 条请求').click();await button('GET 我的账号').click();
  await field('当前环境').selectOption(clients[0].id);await field('请求 URL').fill('{{baseUrl}}/me?view=detail');
  await button('鉴权').click();assert.equal(await field('鉴权方式').inputValue(),'pkce');assert.equal(await field('授权 URL').inputValue(),issuer+'/authorize');
  assert.equal(await field('Token URL').inputValue(),issuer+'/token');assert.equal(await field('Scope（可选）').inputValue(),'profile.read');
  await field('本机回调地址').fill(redirect);await button('浏览器登录').click();await button('取消登录').waitFor();
  for(let i=0;i<150 && !authorizations.length;i++)await delay(100);
  assert.equal(authorizations.length,1);await button('取消登录').click();await button('浏览器登录').waitFor();
  assert.equal(await button('发送').isDisabled(),true);assert.equal(await field('请求 URL').inputValue(),'{{baseUrl}}/me?view=detail');
  assert.deepEqual(exchanges,[]);assert.deepEqual(counts(),[0,0]);mode='allow';
  for(const c of clients){
    await field('当前环境').selectOption(c.id);await button('浏览器登录').waitFor();assert.equal(await button('发送').isDisabled(),true);
    const before=counts();await button('浏览器登录').click();await page.getByText(c.name+' · 已登录',{exact:true}).waitFor();
    assert.deepEqual(counts(),before);if(c.name==='本机')await shot('local-authorized');
    await button('发送').click();await response().getByText('"'+c.name+'"',{exact:true}).waitFor();
    safe(await response().innerText());if(c.name==='QA')await shot('qa');
  }
  await field('当前环境').selectOption(clients[0].id);await page.getByText('本机 · 已登录',{exact:true}).waitFor();
  assert.deepEqual(counts(),[1,1]);assert.deepEqual(exchanges,['本机','QA']);assert.equal(new Set(authorizations.map(a=>a.state)).size,3);
  assert.equal(new Set(authorizations.map(a=>a.challenge)).size,3);
  const records=await page.evaluate(async()=>{const h=window.reiPanel.http;return Promise.all((await h.history({page:0})).items.map(r=>h.historyDetail(r.id)));});
  assert.equal(records.length,2);safe(JSON.stringify(records));
  for(const r of records){assert.equal(r.status,200);assert.equal(JSON.parse(r.body).echo,'••••');assert.equal(JSON.parse(r.body).user,r.environmentName);}
  const file=path.join(profile,'export.json');await chooseDestination(app,file,'账号.postman_collection.json');
  await button('管理文件夹 账号').click();await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();const raw=await readFile(file,'utf8');safe(raw);
  assert.match(raw,/authorization_code_with_pkce/);assert.match(raw,/\{\{clientId\}\}/);
  assert.deepEqual(counts(),[1,1]);await app.close();app=undefined;
  for(const f of (await readdir(profile)).filter(f=>f.startsWith('http-history.sqlite')))safe(await readFile(path.join(profile,f),'latin1'));
  await launch();await button('接口').click();await button('鉴权').click();await page.getByText('本机 · 未登录',{exact:true}).waitFor();
  assert.equal(await button('发送').isDisabled(),true);assert.deepEqual(counts(),[1,1]);
  console.log(JSON.stringify({restartRequiresLogin:true,authorizations:authorizations.length,exchanges,requests:counts(),canceledDraft:true,history:records.length,exportMasked:true}));
}catch(error){
  if(page && !page.isClosed()){const visible=await page.locator('main.http-page:visible').innerText({timeout:2000}).catch(()=>'');safe(visible);console.error(visible.slice(-3500));}
  throw error;
}finally{try{await app?.close();}finally{for(const s of servers){s.closeAllConnections();s.close();}await rm(profile,{recursive:true,force:true});}}
