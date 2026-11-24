import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const profile=await mkdtemp(path.join(tmpdir(),'rei-ws-library-'));
const shots=process.env.REI_TEST_SCREENSHOTS??path.resolve('docs/plans/assets/http-websocket-library');
const server=new WebSocketServer({host:'127.0.0.1',port:0});
const handshakes=[],messages=[];
const subscription='{\n  "subscribe": "部署进度",\n  "environment": "QA"\n}';
const ack='{"subscribed":"部署进度"}';
server.on('connection',(socket,req)=>{
  handshakes.push(req.url);
  socket.on('message',data=>{messages.push(data.toString());socket.send(ack);});
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const search=()=>page.getByLabel('搜索已保存请求');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
async function shot(name){
  await page.mouse.move(90,24);
  await page.locator('.http-layout').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await once(server,'listening');await mkdir(shots,{recursive:true});
  const resource='/deployments/stream?team=ops';
  const url='ws://127.0.0.1:'+server.address().port+resource;
  await launch();
  await button('新建文件夹').click();await dialog().getByLabel('文件夹名称').fill('运维');await button('创建').click();
  await button('管理文件夹 运维').click();await page.getByRole('menuitem',{name:'新建子文件夹'}).click();
  await dialog().getByLabel('文件夹名称').fill('部署');await button('创建').click();
  await button('新建 WebSocket').click();
  await page.getByLabel('WebSocket 地址').fill(url);await page.getByLabel('消息格式').selectOption('json');
  await page.getByLabel('消息正文').fill(subscription);
  await button('保存请求').click();await dialog().getByLabel('请求名称').fill('部署进度');
  await dialog().getByLabel('保存到文件夹').selectOption({label:'运维 / 部署'});await button('保存').click();
  await button('关闭 部署进度').click();assert.equal(await page.getByRole('tab',{name:'部署进度'}).count(),0);
  assert.equal(handshakes.length,0);await app.close();await launch();
  assert.equal(await page.getByRole('tab',{name:'部署进度'}).count(),0);
  const result=button('WS 部署进度 运维 / 部署');
  await search().fill('/deployments/stream');await result.waitFor();await search().fill('部署进度');await result.click();
  assert.equal(await page.getByLabel('WebSocket 地址').inputValue(),url);
  assert.equal(await page.getByLabel('消息格式').inputValue(),'json');
  assert.equal(await page.getByLabel('消息正文').inputValue(),subscription);
  await page.getByText('未连接',{exact:true}).waitFor();
  assert.equal(handshakes.length,0);assert.equal(messages.length,0);await shot('restored');
  await button('连接').click();await page.getByText('已连接',{exact:true}).waitFor();
  // Reopening a saved request also keeps the active socket and in-progress edits.
  await page.getByLabel('消息正文').fill(subscription+' ');
  await page.getByRole('tab',{name:'新请求 1',exact:true}).click();await result.click();
  assert.equal(await page.getByLabel('消息正文').inputValue(),subscription+' ');
  await page.getByLabel('消息正文').fill(subscription);
  assert.deepEqual(handshakes,[resource]);assert.equal(messages.length,0);
  await button('发送消息').click();
  const rows=page.getByRole('table',{name:'WebSocket 消息记录'}).locator('tbody tr');
  await rows.nth(1).waitFor();assert.equal(await rows.nth(1).locator('td').last().textContent(),ack);
  assert.deepEqual(messages,[subscription]);await shot('subscribed');await button('断开').click();
  await page.getByText('已断开',{exact:true}).waitFor();assert.deepEqual(handshakes,[resource]);assert.deepEqual(messages,[subscription]);
  console.log(JSON.stringify({url,restoredConnections:0,messagesBeforeSend:0,handshakes,messages}));
}finally{
  try{await app?.close();}finally{
    for(const socket of server.clients)socket.terminate();server.close();await rm(profile,{recursive:true,force:true});
  }
}
