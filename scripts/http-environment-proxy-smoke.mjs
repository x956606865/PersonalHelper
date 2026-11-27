import {editCurrentEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer,request} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-env-proxy-'));
const shots=path.resolve('docs/plans/assets/http-environment-proxy-fields');
const cert=path.join(temp,'test.pem'),servers=[],hits=[],forwarded=[],tunnels=[];
let app,page;
async function listen(server,protocol='http'){
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return protocol+'://127.0.0.1:'+server.address().port;
}
function target(name){
  return async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    hits.push([name,req.method,req.url,body,req.headers['x-env']]);
    res.setHeader('content-type','text/plain');res.end(name+' OK');
  };
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain'],env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const env=()=>page.getByLabel('当前环境',{exact:true});
async function preview(label,url){
  await button('预览请求').click();await dialog().getByText(label,{exact:true}).waitFor();
  await dialog().getByText(url+'/orders',{exact:true}).waitFor();
}
async function shot(name,area=page){
  await page.mouse.move(1,6);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});
  const key=path.join(temp,'test.key'),config=path.join(temp,'openssl.cnf');
  await writeFile(config,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,'-keyout',key,'-out',cert],{stdio:'ignore'});
  const local=await listen(createServer(target('LOCAL'))),qa=await listen(createServer(target('QA')));
  const tls=await listen(createSecureServer({cert:await readFile(cert),key:await readFile(key)},target('TLS')),'https');
  // This fixture only forwards to the two loopback listeners created by this script.
  const proxy=createServer((req,res)=>{
    const url=new URL(req.url);
    if(url.origin!==qa){res.writeHead(403).end();return;}
    forwarded.push(url.href);
    const upstream=request(url,{method:req.method,headers:req.headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
    upstream.on('error',()=>res.writeHead(502).end());req.pipe(upstream);
  });
  proxy.on('connect',(req,socket,head)=>{
    if(req.url!==new URL(tls).host){socket.destroy();return;}
    tunnels.push(req.url);
    const upstream=connect(Number(new URL(tls).port),'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if(head.length)upstream.write(head);upstream.pipe(socket);socket.pipe(upstream);
    });
    socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
    upstream.on('error',()=>socket.destroy());upstream.on('close',()=>socket.destroy());
  });
  const proxyUrl=await listen(proxy);
  await launch();
  await page.evaluate(async urls=>{
    const api=window.reiPanel.http;
    for(const [name,value] of Object.entries(urls))await api.saveEnvironment({id:crypto.randomUUID(),name,
      variables:[{key:'baseUrl',value,secret:false},{key:'env',value:name==='本机'?'local':'qa',secret:false}]});
    await api.saveEnvironment({id:crypto.randomUUID(),name:'已有环境',proxyUrl:'https://proxy.example.test:8443',variables:[]});
    await api.save({id:crypto.randomUUID(),name:'查订单',request:{method:'POST',url:'/orders',headers:[['X-Env','{{env}}']],body:'订单 42'}});
  },{'本机':local,QA:qa});
  await button('接口').click();await button('POST 查订单').click();await env().selectOption({label:'QA'});
  await editCurrentEnvironment(page);
  const protocol=()=>dialog().getByLabel('代理协议',{exact:true}),host=()=>dialog().getByLabel('IP / 主机名'),port=()=>dialog().getByLabel('端口',{exact:true});
  assert.equal(await protocol().inputValue(),'direct');assert.equal(await host().inputValue(),'127.0.0.1');
  assert.ok(await host().isDisabled());assert.ok(await port().isDisabled());
  await button('已有环境').click();assert.equal(await protocol().inputValue(),'https');
  assert.equal(await host().inputValue(),'proxy.example.test');assert.equal(await port().inputValue(),'8443');
  await protocol().selectOption('direct');await button('保存环境').click();
  await page.waitForFunction(async()=>(await window.reiPanel.http.listEnvironments()).find(e=>e.name==='已有环境').proxyUrl===undefined);
  await button('QA').click();await protocol().selectOption('http');assert.equal(await host().inputValue(),'127.0.0.1');
  await port().fill('65536');await button('保存环境').click();await dialog().getByRole('alert').getByText(/1 到 65535/).waitFor();
  await port().fill(new URL(proxyUrl).port);await host().fill('localhost/bad');
  await button('保存环境').click();await dialog().getByRole('alert').getByText(/代理 IP/).waitFor();
  await host().fill('127.0.0.1');await saveAndSelectEnvironment(page);
  await app.close();app=undefined;await launch();await button('接口').click();await editCurrentEnvironment(page);
  assert.equal(await protocol().inputValue(),'http');assert.equal(await host().inputValue(),'127.0.0.1');
  assert.equal(await port().inputValue(),new URL(proxyUrl).port);await shot('settings',dialog());await button('关闭').click();
  await env().selectOption({label:'本机'});await preview('直连',local);await button('返回编辑').click();
  assert.deepEqual(hits,[]);assert.deepEqual(forwarded,[]);
  await button('发送').click();await page.getByText('LOCAL OK',{exact:true}).waitFor();
  await env().selectOption({label:'QA'});await preview('经代理 '+proxyUrl,qa);await shot('preview',dialog());await button('返回编辑').click();
  assert.equal(hits.length,1);assert.deepEqual(forwarded,[]);
  await button('发送').click();await page.getByText('QA OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[['LOCAL','POST','/orders','订单 42','local'],['QA','POST','/orders','订单 42','qa']]);assert.deepEqual(forwarded,[qa+'/orders']);
  await page.getByLabel('请求 URL',{exact:true}).fill(tls+'/orders');await button('发送').click();
  await page.getByText('TLS OK',{exact:true}).waitFor();assert.deepEqual(tunnels,[new URL(tls).host]);
  assert.deepEqual(hits[2],['TLS','POST','/orders','订单 42','qa']);
  await page.getByLabel('请求 URL',{exact:true}).fill('/orders');
  await new Promise(resolve=>proxy.close(resolve));
  await button('发送').click();await page.getByText('无法通过代理 '+proxyUrl+' 连接到 '+new URL(qa).host+'，请检查代理连接。',{exact:true}).waitFor();
  await shot('unavailable');assert.equal(hits.length,3);assert.deepEqual(forwarded,[qa+'/orders']);
  console.log('PASS: preview sent zero; local direct 1, QA forwarded 1, separate HTTPS probe 1 CONNECT, proxy unavailable produced zero additional origin requests.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(temp,{recursive:true,force:true});}
}
