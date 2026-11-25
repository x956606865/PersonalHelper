import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const profile=await mkdtemp(path.join(tmpdir(),'rei-ws-cookies-'));
const shots=path.resolve('docs/plans/assets/http-websocket-cookies');
const cases=[{env:'本机',account:'local-user',token:randomUUID()},{env:'QA',account:'qa-user',token:randomUUID()}];
const manual={env:'QA',account:'manual-user',token:randomUUID()};
const logins=[],handshakes=[];
const server=createServer((req,res)=>{
  const user=cases.find(c=>c.account===req.headers['x-account']);
  if(req.url!=='/login' || req.method!=='POST' || !user){res.writeHead(400).end();return;}
  logins.push(user.account);
  res.setHeader('Set-Cookie',['sid='+user.token+'; Path=/events; HttpOnly','prefs=private; Path=/preferences']);
  res.setHeader('Content-Type','text/plain;charset=utf-8');res.end('已登录 '+user.account);
});
const sockets=new WebSocketServer({server,verifyClient:({req})=>{
  const account=[...cases,manual].find(c=>req.headers.cookie==='sid='+c.token)?.account;
  handshakes.push({account,path:req.url,count:req.headersDistinct.cookie?.length});
  return !!account && req.url==='/events';
}});
sockets.on('connection',(peer,req)=>{
  const user=[...cases,manual].find(c=>req.headers.cookie==='sid='+c.token);
  peer.send('当前账号 '+user.account);
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const env=()=>page.getByLabel('当前环境',{exact:true});
async function shot(name,area){
  await page.mouse.move(2,2);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function checkPreview(source,name,index){
  const before=handshakes.length;
  await button('预览握手').click();
  const dialog=page.getByRole('dialog'),table=dialog.getByRole('table',{name:'握手头预览'});
  await table.getByText(source,{exact:true}).waitFor();await table.getByRole('cell',{name:'••••',exact:true}).waitFor();
  assert.equal(await table.locator('tbody tr').count(),1);
  await dialog.getByText(cases[index].env,{exact:true}).waitFor();
  const text=await dialog.innerText();
  for(const c of [...cases,manual])assert.ok(!text.includes(c.token));
  if(name)await shot(name,dialog);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(handshakes.length,before);
}
async function connect(user,expectedCount){
  await button('连接').click();await page.getByRole('cell',{name:'当前账号 '+user.account,exact:true}).waitFor();
  assert.equal(handshakes.length,expectedCount);
  assert.deepEqual(handshakes.at(-1),{account:user.account,path:'/events',count:1});
  if(user===cases[1])await shot('qa-account',page.locator('.http-layout'));
  await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async({host,users})=>{
    const api=window.reiPanel.http;
    for(const {env,account} of users)await api.saveEnvironment({id:crypto.randomUUID(),name:env,variables:[{key:'account',value:account,secret:false}]});
    await api.save({id:crypto.randomUUID(),name:'账号登录',request:{method:'POST',url:'http://'+host+'/login',headers:[['X-Account','{{account}}']],body:''}});
    await api.save({id:crypto.randomUUID(),kind:'websocket',name:'账号订阅',request:{url:'ws://'+host+'/events',format:'text',body:''}});
  },{host,users:cases.map(({env,account})=>({env,account}))});
  await button('接口').click();await button('POST 账号登录').click();
  for(const c of cases){
    await env().selectOption({label:c.env});await button('发送').click();
    await page.getByRole('region',{name:'响应'}).getByText('已登录 '+c.account,{exact:true}).waitFor();
  }
  assert.deepEqual(logins,['local-user','qa-user']);assert.deepEqual(handshakes,[]);
  await button('WS 账号订阅').click();
  for(const [i,c] of cases.entries()){
    await env().selectOption({label:c.env});await checkPreview('环境 Cookie',i===1?'qa-preview':null,i);
    await connect(c,i+1);
  }
  const address=page.getByLabel('WebSocket 地址');
  await address.fill('ws://'+host+'/public');await button('预览握手').click();
  const emptyPreview=page.getByRole('dialog');
  await emptyPreview.locator('section').filter({has:page.getByRole('heading',{name:'握手头'})}).getByText('无',{exact:true}).waitFor();
  assert.equal(await emptyPreview.getByRole('table').count(),0);assert.equal(handshakes.length,2);
  await emptyPreview.getByRole('button',{name:'关闭',exact:true}).click();await address.fill('ws://'+host+'/events');
  await page.getByText('握手设置',{exact:true}).click();await button('添加握手头').click();
  await page.getByLabel('握手头名称 1').fill('cOoKiE');await page.getByLabel('握手头值 1').fill('sid='+manual.token);
  await checkPreview('显式请求头','manual-preview',1);await connect(manual,3);
  assert.deepEqual(logins,['local-user','qa-user']);
  console.log('PASS: same HTTP/WS origin; two logins, zero preview handshakes, one upgrade for each environment and one explicit override; exact account, path and cookie header verified.');
}finally{
  try{await app?.close();}finally{
    for(const peer of sockets.clients)peer.terminate();sockets.close();server.closeAllConnections();server.close();
    await rm(profile,{recursive:true,force:true});
  }
}
