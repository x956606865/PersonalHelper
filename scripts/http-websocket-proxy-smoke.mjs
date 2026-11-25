import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const temp=await mkdtemp(path.join(tmpdir(),'rei-ws-proxy-'));
const shots=path.resolve('docs/plans/assets/http-websocket-proxy');
const servers=[],peers=new Set(),tunnels=[];
let app,page;
async function listen(server){
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return '127.0.0.1:'+server.address().port;
}
async function echo(name,server,scheme){
  const token=randomUUID(),messages=[],handshakes=[];
  const ws=new WebSocketServer({server,verifyClient:({req})=>{
    const valid=req.headers.authorization==='Bearer '+token;
    handshakes.push({path:req.url,valid});return valid;
  }});
  ws.on('connection',peer=>{
    peers.add(peer);peer.once('close',()=>peers.delete(peer));
    peer.on('message',data=>{messages.push(data.toString());peer.send(name+' 收到 '+data.toString());});
  });
  const host=await listen(server);
  return {name,host,url:scheme+'://'+host,token,messages,handshakes};
}
const button=name=>page.getByRole('button',{name,exact:true});
const phase=name=>page.getByText(name,{exact:true}).waitFor();
async function send(text,target){
  await page.getByLabel('消息正文').fill(text);await button('发送消息').click();
  await page.getByRole('cell',{name:target.name+' 收到 '+text,exact:true}).waitFor();
}
async function shot(name){
  await page.mouse.move(4,4);await page.locator('.http-layout').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});
  const cert=path.join(temp,'cert.pem'),key=path.join(temp,'key.pem'),config=path.join(temp,'openssl.cnf');
  await writeFile(config,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,'-out',cert,'-keyout',key],{stdio:'ignore'});
  const local=await echo('本机',createServer(),'ws');
  const qa=await echo('QA',createSecureServer({cert:await readFile(cert),key:await readFile(key)}),'wss');
  const proxy=createServer((req,res)=>res.writeHead(405).end());
  proxy.on('connect',(req,socket,head)=>{
    tunnels.push({host:req.url,authorization:req.headers.authorization});
    if(req.url!==qa.host){socket.destroy();return;}
    const upstream=connect(Number(new URL(qa.url).port),'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if(head.length)upstream.write(head);
      socket.pipe(upstream);upstream.pipe(socket);
    });
    socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
    upstream.on('error',()=>socket.destroy());upstream.on('close',()=>socket.destroy());
  });
  const proxyUrl='http://'+await listen(proxy);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain'],env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async environments=>{
    const api=window.reiPanel.http;
    for(const {name,url,token,proxyUrl} of environments)await api.saveEnvironment({id:crypto.randomUUID(),name,proxyUrl,
      variables:[{key:'wsBaseUrl',value:url,secret:false},{key:'token',value:token,secret:true}]});
    await api.save({id:crypto.randomUUID(),kind:'websocket',name:'环境回显',auth:{kind:'bearer',variable:'token'},
      request:{url:'{{wsBaseUrl}}/echo',format:'text',body:''}});
  },[local,{...qa,proxyUrl}]);
  await button('接口').click();await button('WS 环境回显').click();
  const env=page.getByLabel('当前环境',{exact:true});
  const localTab=page.getByRole('tab',{name:'环境回显',exact:true});
  await env.selectOption({label:'本机'});await phase('直连');
  assert.equal(await page.getByLabel('目标主机').textContent(),local.host);
  assert.deepEqual([local.handshakes.length,qa.handshakes.length,tunnels.length],[0,0,0]);
  await button('连接').click();await phase('已连接');await send('第一次回显',local);
  await button('复制草稿').click();await env.selectOption({label:'QA'});
  assert.equal(await page.getByLabel('目标主机').textContent(),qa.host);
  assert.ok((await page.locator('.http-ws-route').textContent()).includes('经代理 '+proxyUrl));
  assert.deepEqual([local.handshakes.length,qa.handshakes.length,tunnels.length],[1,0,0]);
  await shot('route');await button('连接').click();await phase('已连接');await send('代理回显',qa);await shot('connected');
  const expected=[{path:'/echo',valid:true}];
  assert.deepEqual(local.handshakes,expected);assert.deepEqual(qa.handshakes,expected);
  assert.deepEqual(tunnels,[{host:qa.host,authorization:undefined}]);
  await button('断开').click();await phase('已断开');await new Promise(resolve=>proxy.close(resolve));
  await button('连接').click();await page.getByText('无法通过代理 '+proxyUrl+' 建立 WebSocket 连接，请检查代理和目标服务。',{exact:true}).waitFor();
  await phase('已断开');await shot('unavailable');
  await localTab.click();await phase('已连接');await phase('直连');await send('第二次回显',local);await shot('local');
  assert.deepEqual(local.handshakes,expected);assert.deepEqual(qa.handshakes,expected);
  assert.deepEqual(tunnels,[{host:qa.host,authorization:undefined}]);
  assert.deepEqual(local.messages,['第一次回显','第二次回显']);assert.deepEqual(qa.messages,['代理回显']);
  await button('断开').click();await phase('已断开');
  console.log('PASS: local 1 handshake / 2 echoes; QA 1 TLS handshake / 1 echo / 1 CONNECT; failed retry did not reach QA.');
}finally{
  try{await app?.close();}finally{
    for(const peer of peers)peer.terminate();
    for(const server of servers){server.closeAllConnections();server.close();}
    await rm(temp,{recursive:true,force:true});
  }
}
