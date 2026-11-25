import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const profile=await mkdtemp(path.join(tmpdir(),'rei-ws-handshake-'));
const shots=path.resolve('docs/plans/assets/http-websocket-handshake');
const fixtures=[];
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function fixture(name,tenant){
  const token=randomUUID(),handshakes=[],messages=[];
  const server=new WebSocketServer({port:0,host:'127.0.0.1',handleProtocols:offered=>offered.has('events.v1') && 'events.v1',
    verifyClient:({req})=>{
      const h=req.headersDistinct,valid=h.authorization?.[0]==='Bearer '+token;
      handshakes.push({path:req.url,tenant:h['x-tenant-id'],client:h['x-client'],scope:h['x-scope'],paused:h['x-paused'],
        protocols:h['sec-websocket-protocol']?.join(',').split(',').map(v=>v.trim()),valid});
      return valid && h['x-tenant-id']?.[0]===tenant && h['sec-websocket-protocol']?.join(',').includes('events.v1');
    }});
  server.on('connection',socket=>socket.on('message',body=>{
    messages.push([socket.protocol,body.toString()]);socket.send(name+' 回显 '+body);
  }));
  await once(server,'listening');return {name,tenant,token,handshakes,messages,server,url:'ws://127.0.0.1:'+server.address().port};
}
const button=name=>page.getByRole('button',{name,exact:true});
const env=()=>page.getByLabel('当前环境',{exact:true});
const dialog=()=>page.getByRole('dialog');
async function shot(name,area){
  await page.mouse.move(2,2);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});fixtures.push(await fixture('本机','local-team'),await fixture('QA','qa-team'));
  await launch();await page.evaluate(async environments=>{
    const api=window.reiPanel.http;
    await api.saveProjectPolicy({headers:[['X-Client','workbench'],['X-Tenant-ID','project'],['X-Scope','project'],['X-Paused','unused']]});
    await api.saveProjectPolicy({auth:{kind:'bearer',variable:'session'}});
    const folder=await api.createFolder(null,'订阅');
    await api.updateFolder(folder.id,{headers:[['x-tenant-id','{{tenant}}'],['X-Scope','folder']]});
    for(const {name,tenant,token,url} of environments)await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[
      {key:'tenant',value:tenant,secret:false},{key:'wsBase',value:url,secret:false},{key:'session',value:token,secret:true}]});
    await api.save({id:crypto.randomUUID(),kind:'websocket',folderId:folder.id,name:'事件订阅',request:{url:'{{wsBase}}/events',format:'text',body:'ping'}});
  },fixtures.map(({name,tenant,token,url})=>({name,tenant,token,url})));
  await button('接口').click();await button('WS 事件订阅').click();await env().selectOption({label:'本机'});
  await page.getByText('握手设置',{exact:true}).click();
  const protocols=page.getByLabel('子协议',{exact:true});
  await protocols.fill('events.v1, events.v1');assert.ok(await button('连接').isDisabled());
  await protocols.fill('events.v2, events.v1');
  await button('覆盖 X-Scope').click();await page.getByLabel('握手头值 1').fill('request');
  await button('停用 X-Paused').click();
  await shot('settings',page.locator('.http-ws-settings'));
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();await dialog().waitFor({state:'hidden'});
  await button('关闭 事件订阅').click();await app.close();app=undefined;
  await launch();await button('接口').click();await button('WS 事件订阅').click();
  for(const [index,f] of fixtures.entries()){
    await env().selectOption({label:f.name});await button('预览握手').click();
    const preview=dialog().getByRole('table',{name:'握手头预览'});
    await preview.getByRole('cell',{name:f.tenant,exact:true}).waitFor();
    for(const value of ['workbench','request','••••'])await preview.getByRole('cell',{name:value,exact:true}).waitFor();
    assert.ok(!(await dialog().textContent()).includes(f.token));assert.ok(!(await preview.textContent()).includes('X-Paused'));
    await dialog().getByText('events.v2, events.v1',{exact:true}).waitFor();
    assert.deepEqual(fixtures.map(f=>f.handshakes.length),index===0?[0,0]:[1,0]);
    if(index===1)await shot('preview',dialog());
    await dialog().getByRole('button',{name:'关闭',exact:true}).click();
    await button('连接').click();await page.getByText('已连接',{exact:true}).waitFor();
    await page.locator('.http-ws-route').getByText('events.v1',{exact:true}).waitFor();
    await button('发送消息').click();await page.getByRole('cell',{name:f.name+' 回显 ping',exact:true}).waitFor();
    assert.deepEqual(f.handshakes,[{path:'/events',tenant:[f.tenant],client:['workbench'],scope:['request'],paused:undefined,
      protocols:['events.v2','events.v1'],valid:true}]);assert.deepEqual(f.messages,[['events.v1','ping']]);
    if(index===1)await shot('negotiated',page.locator('.http-layout'));
    await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
  }
  console.log('PASS: local and QA each received 1 handshake and 1 echo; scoped headers, masked preview, restored settings and server-selected events.v1 verified.');
}finally{
  try{await app?.close();}finally{
    for(const {server} of fixtures){for(const peer of server.clients)peer.terminate();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
