import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:https';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const temp=await mkdtemp(path.join(tmpdir(),'rei-ws-'));
const shots=path.resolve('docs/plans/assets/http-websocket');
const subscription='{\n  "subscribe": "deployments"\n}';
const ack='{"subscribed":"deployments"}';
const pushes=['{"seq":1,"status":"构建中"}','{"seq":2,"status":"已完成"}'];
const server=new WebSocketServer({host:'127.0.0.1',port:0});
const inputs=[];let peer,connections=0,app,secure,https;
server.on('connection',socket=>{
  connections++;peer=socket;
  socket.on('message',data=>{inputs.push(data.toString());socket.send(ack);});
});
const launch=()=>_electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
  args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
try{
  await once(server,'listening');await mkdir(shots,{recursive:true});
  app=await launch();let page=await app.firstWindow();
  page.setDefaultTimeout(8000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const rows=()=>page.getByRole('table',{name:'WebSocket 消息记录'}).locator('tbody tr');
  const readRows=()=>rows().evaluateAll(list=>list.map(row=>({
    iso:row.querySelector('time').dateTime,time:row.cells[0].textContent,
    direction:row.cells[1].textContent,body:row.cells[2].textContent})));
  await button('接口').click();await button('新建 WebSocket').click();
  const url='ws://127.0.0.1:'+server.address().port+'/deployments';
  await page.getByLabel('WebSocket 地址').fill(url);
  await page.getByLabel('消息格式').selectOption('json');await page.getByLabel('消息正文').fill('{');
  assert.equal(connections,0);await button('连接').click();await page.getByText('已连接',{exact:true}).waitFor();
  assert.ok(await button('发送消息').isDisabled());await page.getByLabel('消息正文').fill(subscription);
  const start=Date.now();await button('发送消息').click();await rows().nth(1).waitFor();
  const first=await readRows();assert.deepEqual(first.map(row=>row.body),[subscription,ack]);
  await tab('新请求 1').click();assert.equal(await rows().count(),0);
  const pushTimes=[];
  for(const body of pushes){
    pushTimes.push(Date.now());peer.send(body);await new Promise(resolve=>setTimeout(resolve,180));
  }
  const returned=Date.now();await tab('WebSocket 2').click();await rows().nth(3).waitFor();
  const before=await readRows();
  assert.deepEqual(before.slice(0,2),first);assert.deepEqual(before.map(row=>row.direction),['发送','接收','接收','接收']);
  assert.deepEqual(before.map(row=>row.body),[subscription,ack,...pushes]);
  const times=before.map(row=>Date.parse(row.iso));assert.deepEqual(times,[...times].sort((a,b)=>a-b));
  assert.ok(times[0]>=start && times[2]>=pushTimes[0] && times[3]>=pushTimes[1] && times[3]<=returned);
  const fmt=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
  before.forEach((row,i)=>assert.equal(row.time,fmt.format(times[i])));
  await page.locator('.http-work').screenshot({path:path.join(shots,'connected.png')});
  const done=once(peer,'close',{signal:AbortSignal.timeout(5000)});
  await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
  const [code]=await done;assert.equal(code,1000);assert.deepEqual(await readRows(),before);
  assert.equal(connections,1);assert.deepEqual(inputs,[subscription]);
  await page.locator('.http-work').screenshot({path:path.join(shots,'disconnected.png')});
  // A fresh instance restores the draft and never reopens the socket itself.
  await app.close();app=await launch();page=await app.firstWindow();page.setDefaultTimeout(8000);
  await button('接口').click();assert.equal(await page.getByLabel('WebSocket 地址').inputValue(),url);
  assert.equal(await page.getByLabel('消息正文').inputValue(),subscription);assert.equal(connections,1);
  // Independent WSS fixture. Trust just its test certificate in this isolated process.
  const key=path.join(temp,'server.key'),cert=path.join(temp,'server.pem'),config=path.join(temp,'cert.cnf');
  await writeFile(config,'[req]\ndistinguished_name=dn\nx509_extensions=v3\n[dn]\n[v3]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-config',config],{stdio:'ignore'});
  const pem=await readFile(cert,'utf8');
  await app.evaluate((_,pem)=>{
    const tls=process.getBuiltinModule('node:tls');
    tls.setDefaultCACertificates([...tls.getCACertificates('default'),pem]);
  },pem);
  https=createServer({key:await readFile(key),cert:pem});secure=new WebSocketServer({server:https});
  let secureHits=0;const received=[];
  secure.on('connection',socket=>{secureHits++;socket.on('message',data=>{received.push(data.toString());socket.send('已收到');});});
  https.listen(0,'127.0.0.1');await once(https,'listening');
  await page.getByLabel('WebSocket 地址').fill('wss://127.0.0.1:'+https.address().port);
  await page.getByLabel('消息格式').selectOption('text');await page.getByLabel('消息正文').fill('你好 WebSocket');
  await button('连接').click();await page.getByText('已连接',{exact:true}).waitFor();
  await button('发送消息').click();await rows().nth(1).waitFor();
  assert.deepEqual((await readRows()).map(row=>row.body),['你好 WebSocket','已收到']);
  assert.deepEqual(received,['你好 WebSocket']);assert.equal(secureHits,1);
  await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
  console.log(JSON.stringify({connections,subscriptions:inputs.length,closeCode:code,rows:before.map(r=>[r.time,r.direction]),secureConnections:secureHits}));
}finally{
  try{await app?.close();}finally{
    for(const ws of [server,secure])if(ws){for(const socket of ws.clients)socket.terminate();ws.close();}
    https?.close();await rm(temp,{recursive:true,force:true});
  }
}
