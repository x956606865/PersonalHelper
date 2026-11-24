import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const profile=await mkdtemp(path.join(tmpdir(),'rei-ws-env-'));
const shots=path.resolve('docs/plans/assets/http-websocket-environment');
const urlTemplate='{{wsBaseUrl}}/deployments';
const subscription='{"subscribe":"部署进度"}';
const fixtures=[];
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
function counts(){return fixtures.map(f=>[f.handshakes.length,f.messages.length]);}
async function shot(name){
  await page.mouse.move(90,24);await page.locator('.http-layout').screenshot({path:path.join(shots,name+'.png')});
}
try{
  await mkdir(shots,{recursive:true});
  for(const name of ['本机','QA']){
    const token=randomUUID(),handshakes=[],messages=[];
    const server=new WebSocketServer({port:0,host:'127.0.0.1',verifyClient:({req})=>{
      const valid=req.headers.authorization==='Bearer '+token;
      handshakes.push({path:req.url,valid});return valid;
    }});
    server.on('connection',socket=>socket.on('message',data=>{messages.push(data.toString());socket.send(name+' 已订阅');}));
    await once(server,'listening');
    fixtures.push({name,id:randomUUID(),url:'ws://127.0.0.1:'+server.address().port,token,handshakes,messages,server});
  }
  await launch();
  for(const {id,name,url,token} of fixtures)await page.evaluate(async({id,name,url,token})=>{
    await window.reiPanel.http.saveEnvironment({id,name,variables:[
      {key:'wsBaseUrl',value:url,secret:false},{key:'token',value:token,secret:true}]});
  },{id,name,url,token});
  await button('接口').click();await button('新建 WebSocket').click();
  await page.getByLabel('WebSocket 地址').fill(urlTemplate);await page.getByLabel('消息格式').selectOption('json');
  await page.getByLabel('消息正文').fill(subscription);
  await page.locator('.http-ws-auth summary').click();await page.getByLabel('鉴权方式').selectOption('bearer');
  assert.equal(await page.getByLabel('环境变量名').inputValue(),'token');
  assert.ok(await button('连接').isDisabled());
  await page.getByText(/缺少环境变量：wsBaseUrl、token/).waitFor();
  await button('保存请求').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('请求名称').fill('部署订阅');await button('保存').click();await dialog.waitFor({state:'hidden'});
  const [entry]=await page.evaluate(()=>window.reiPanel.http.list());
  const stored=await readFile(path.join(profile,'http-requests',entry.id+'.json'),'utf8');
  assert.deepEqual(JSON.parse(stored),{id:entry.id,name:'部署订阅',kind:'websocket',auth:{kind:'bearer',variable:'token'},
    request:{url:urlTemplate,format:'json',body:subscription}});
  for(const f of fixtures){assert.ok(!stored.includes(f.token));assert.ok(!stored.includes(f.url));}
  await button('关闭 部署订阅').click();await app.close();app=undefined;await launch();
  await button('接口').click();await button('WS 部署订阅').click();await page.locator('.http-ws-auth summary').click();
  assert.equal(await page.getByLabel('鉴权方式').inputValue(),'bearer');
  for(const [i,f] of fixtures.entries()){
    await page.getByLabel('当前环境').selectOption(f.id);
    assert.equal(await page.getByLabel('目标主机').textContent(),new URL(f.url).host);
    assert.equal(await page.getByLabel('WebSocket 地址').inputValue(),urlTemplate);
    assert.deepEqual(counts(),i===0?[[0,0],[0,0]]:[[1,1],[0,0]]);
    if(i===1){
      await page.locator('.http-stream header').getByText('本机 · '+new URL(fixtures[0].url).host+' · 2 条').waitFor();
      await shot('qa-before-connect');
    }
    await button('连接').click();await page.getByText('已连接',{exact:true}).waitFor();
    assert.ok(await page.getByLabel('当前环境').isDisabled());
    assert.deepEqual(f.handshakes,[{path:'/deployments',valid:true}]);assert.deepEqual(f.messages,[]);
    await button('发送消息').click();await page.getByRole('cell',{name:f.name+' 已订阅'}).waitFor();
    assert.deepEqual(f.messages,[subscription]);
    if(i===1)await shot('qa-subscribed');
    await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
  }
  assert.deepEqual(counts(),[[1,1],[1,1]]);
  assert.equal(await readFile(path.join(profile,'http-requests',entry.id+'.json'),'utf8'),stored);
  console.log(JSON.stringify(fixtures.map(({name,url,handshakes,messages})=>({name,host:new URL(url).host,handshakes,messages}))));
}finally{
  try{await app?.close();}finally{
    for(const {server} of fixtures){for(const socket of server.clients)socket.terminate();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
