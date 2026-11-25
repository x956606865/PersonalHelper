import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-path-'));
const shots=path.resolve('docs/plans/assets/http-environment-path');
const route='/orders?tag=a&tag=b';
const hits=[],servers=[];
let app,page;
async function listen(name){
  const server=createServer((req,res)=>{
    hits.push([name,req.url]);
    res.setHeader('Content-Type','text/plain; charset=utf-8');res.end(name+' 收到 '+req.url);
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1440,920));
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.envPathCurl=text;};});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const address=()=>page.getByLabel('请求 URL',{exact:true});
const selectEnv=name=>page.getByLabel('当前环境',{exact:true}).selectOption({label:name});
async function copy(){
  await page.locator('.toast:visible').last().waitFor({state:'hidden'});
  await app.evaluate(()=>{globalThis.envPathCurl=null;});
  await button('复制为 cURL').click();
  await page.getByText(/已复制 cURL/).waitFor();
  return app.evaluate(()=>globalThis.envPathCurl);
}
async function preview(url){
  await button('预览请求').click();assert.equal(await dialog().locator('.http-preview-target code').innerText(),url);
  await dialog().getByRole('button',{name:'返回编辑'}).click();
}
async function screenshot(file){
  await page.mouse.move(0,0);await page.locator('.toast:visible').last().waitFor({state:'hidden'});
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,file+'.png'),animations:'disabled'});
}
async function blocked(){
  for(const name of ['预览请求','复制为 cURL','发送'])assert.ok(await button(name).isDisabled(),name);
}
try{
  await mkdir(shots,{recursive:true});
  const local=await listen('本机'),qa=await listen('QA');
  await launch();
  await page.evaluate(async({local,qa})=>{
    const api=window.reiPanel.http;
    await api.createFolder(null,'订单');
    for(const [name,value,enabled,secret] of [
      ['本机',local+'/api',true,false],['QA',qa+'/gateway/v2/',true,false],['停用',local,false,false],
      ['基址错误',qa+'/api?x=1',true,false],['保密基址',qa+'/private/',true,true]]){
      await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[{key:'baseUrl',value,enabled,secret}]});
    }
  },{local,qa});
  await button('接口').click();await address().fill(route);
  await blocked();
  await button('保存请求').click();await dialog().getByLabel('请求名称').fill('查询订单');
  await dialog().getByLabel('保存到文件夹').selectOption({label:'订单'});await button('保存').click();await dialog().waitFor({state:'hidden'});
  await app.close();app=undefined;await launch();await button('接口').click();await button('GET 查询订单').click();
  assert.equal(await address().inputValue(),route);
  for(const [name,base] of [['本机',local+'/api'],['QA',qa+'/gateway/v2']]){
    await selectEnv(name);await preview(base+route);assert.ok((await copy()).includes(base+route));
    assert.equal(await address().inputValue(),route);
  }
  await screenshot('qa-path');
  await selectEnv('停用');await blocked();
  await selectEnv('基址错误');await blocked();await page.getByText(/请将当前环境的 baseUrl/).waitFor();
  await selectEnv('保密基址');const protectedCurl=await copy();
  assert.ok(protectedCurl.includes('BASEURL') && !protectedCurl.includes(qa) && !protectedCurl.includes('/private'));
  await selectEnv('本机');
  for(const [input,want] of [[qa+'/fixed',qa+'/fixed'],['{{baseUrl}}/explicit',local+'/api/explicit']]){
    await address().fill(input);await preview(want);assert.ok((await copy()).includes(want));
  }
  await address().fill('/orders/{id}?tag=a&tag=b');
  await page.getByLabel('路径参数 id',{exact:true}).fill('中文 A/B');
  await preview(local+'/api/orders/'+encodeURIComponent('中文 A/B')+'?tag=a&tag=b');
  await address().fill(route);
  const collectionFile=path.join(profile,'orders.json');
  await chooseDestination(app,collectionFile,'订单.postman_collection.json');
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  const collection=JSON.parse(await readFile(collectionFile,'utf8'));
  assert.equal(collection.item[0].item[0].request.url.raw,'{{baseUrl}}'+route);
  assert.equal(hits.length,0);
  for(const [name,prefix] of [['本机','/api'],['QA','/gateway/v2']]){
    await selectEnv(name);await button('发送').click();
    await page.getByRole('region',{name:'响应',exact:true}).getByText(name+' 收到 '+prefix+route,{exact:true}).waitFor();
  }
  assert.deepEqual(hits,[['本机','/api'+route],['QA','/gateway/v2'+route]]);
  await screenshot('qa-sent');
  console.log(JSON.stringify({beforeSend:0,hits,restored:route,postmanUrl:collection.item[0].item[0].request.url.raw}));
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
