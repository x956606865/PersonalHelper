import {editCurrentEnvironment,exportCurrentEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-env-exchange-'));
const shots=path.resolve('docs/plans/assets/http-postman-environment');
const envFile=path.join(root,'QA.postman_environment.json'),collectionFile=path.join(root,'订单.postman_collection.json');
const oldToken=randomUUID(),newToken=randomUUID(),extraCredential=randomUUID(),qaId=randomUUID();
const services=[];
async function endpoint(name){
  const hits=[];
  const server=createServer((req,res)=>{
    const authorized=req.headers.authorization==='Bearer '+newToken;
    hits.push({path:req.url,method:req.method,authorized});
    res.writeHead(authorized?200:401,{'Content-Type':'application/json'});
    res.end(JSON.stringify({environment:name,requests:hits.length}));
  });
  services.push({hits,server});server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
const counts=()=>services.map(s=>s.hits.length);
let app,page;
const field=name=>page.getByLabel(name,{exact:true});
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const selectEnv=value=>field('当前环境').selectOption(value);
async function launch(profile){
  const dir=path.join(root,profile);await mkdir(dir,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+dir,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function close(){await app.close();app=undefined;}
async function shot(name,area){
  await page.mouse.move(4,15);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});
  const local=await endpoint('本机'),base=await endpoint('QA');
  await launch('source');
  await page.evaluate(async({local,base,qaId,oldToken,extraCredential})=>{
    const http=window.reiPanel.http;
    await http.saveEnvironment({id:crypto.randomUUID(),name:'本机',variables:[{key:'baseUrl',value:local,secret:false}]});
    await http.saveEnvironment({id:qaId,name:'QA',variables:[
      {key:'baseUrl',value:base,secret:false},{key:'orderToken',value:oldToken,secret:false},
      {key:'region',value:'华东',secret:false},{key:'legacy',value:'v1',secret:false,enabled:false},
      {key:'client',value:extraCredential,secret:false},
    ]});
    const folder=await http.createFolder(null,'订单');
    await http.updateFolder(folder.id,{auth:{kind:'bearer',variable:'orderToken'}});
    await http.save({id:crypto.randomUUID(),folderId:folder.id,name:'查订单',request:{method:'GET',url:'{{baseUrl}}/orders?region={{region}}',headers:[],body:''}});
    await http.save({id:crypto.randomUUID(),name:'其他接口',auth:{kind:'apiKey',header:'X-Access-Id',variable:'client'},
      request:{method:'GET',url:'{{baseUrl}}/other',headers:[],body:''}});
  },{local,base,qaId,oldToken,extraCredential});
  await button('接口').click();await selectEnv(qaId);
  await chooseDestination(app,'',path.basename(envFile));await exportCurrentEnvironment(page);await assert.rejects(stat(envFile),{code:'ENOENT'});
  await chooseDestination(app,envFile,path.basename(envFile));await exportCurrentEnvironment(page);
  await page.getByText('已导出环境「QA」，凭据值已留空',{exact:true}).waitFor();
  const raw=await readFile(envFile,'utf8');assert.ok(!raw.includes(oldToken) && !raw.includes(extraCredential));
  const doc=JSON.parse(raw);
  assert.equal(doc._postman_variable_scope,'environment');assert.equal(doc.name,'QA');
  assert.deepEqual(doc.values.map(v=>[v.key,v.value,v.type,v.enabled]),[
    ['baseUrl',base,'default',true],['orderToken','','secret',true],['region','华东','default',true],
    ['legacy','v1','default',false],['client','','secret',true]]);
  const original=await page.evaluate(async id=>(await window.reiPanel.http.listEnvironments()).find(e=>e.id===id),qaId);
  assert.equal(original.variables[1].value,oldToken);assert.equal(original.variables[4].value,extraCredential);
  await chooseDestination(app,collectionFile,path.basename(collectionFile));await button('管理文件夹 订单').click();
  await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  assert.deepEqual(counts(),[0,0]);await close();await launch('fresh');
  assert.deepEqual(await page.evaluate(async()=>[(await window.reiPanel.http.listEnvironments()).length,(await window.reiPanel.http.list()).length]),[0,0]);
  await button('接口').click();await button('导入').click();
  await field('导入文件').setInputFiles(collectionFile);await button('导入 1 条请求').waitFor();
  await button('取消').click();await button('导入').click();
  // A foreign file may contain a populated secret; clear even that value before preview.
  const foreign={...doc,values:doc.values.map(v=>v.key==='client'?{...v,value:extraCredential}:v)};
  await field('导入文件').setInputFiles({name:'external.postman_environment.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(foreign))});
  await dialog().locator('.http-import-variables summary').click();assert.equal(await dialog().locator('dd').nth(4).innerText(),'凭据留空');
  await button('取消').click();assert.equal((await page.evaluate(()=>window.reiPanel.http.listEnvironments())).length,0);
  await button('导入').click();await field('导入文件').setInputFiles(envFile);
  await dialog().locator('.http-import-variables summary').click();
  assert.deepEqual(await dialog().locator('dd').allTextContents(),[base,'凭据留空','华东','v1 · 已停用','凭据留空']);
  await shot('import-preview',dialog());await button('导入 1 个环境').click();await dialog().waitFor({state:'hidden'});
  await field('当前环境').selectOption({label:'QA'});const importedId=await field('当前环境').inputValue();
  assert.notEqual(importedId,qaId);
  await button('导入').click();await field('导入文件').setInputFiles(collectionFile);await button('导入 1 条请求').click();await dialog().waitFor({state:'hidden'});
  await button('GET 查订单').click();await page.getByText('缺少变量：orderToken',{exact:true}).waitFor();assert.ok(await button('发送').isDisabled());
  const saved=JSON.parse(await readFile(path.join(root,'fresh','http-environments',importedId+'.json'),'utf8'));
  assert.equal(saved.variables[0].value,base);assert.ok(saved.variables[1].secret);assert.equal(saved.variables[1].value,'');
  await button('导入').click();await field('导入文件').setInputFiles(envFile);await dialog().getByLabel('QA (2)',{exact:true}).waitFor();
  await button('取消').click();assert.equal(await field('当前环境').inputValue(),importedId);assert.deepEqual(counts(),[0,0]);
  await editCurrentEnvironment(page);await field('变量值 2').fill(newToken);await saveAndSelectEnvironment(page);await dialog().waitFor({state:'hidden'});
  const url=await field('请求 URL').inputValue();await field('请求 URL').fill(url+'&legacy={{legacy}}');
  await page.getByText('缺少变量：legacy',{exact:true}).waitFor();assert.ok(await button('发送').isDisabled());
  await field('请求 URL').fill(url);await close();await launch('fresh');await button('接口').click();await button('GET 查订单').click();
  assert.equal(await field('当前环境').inputValue(),importedId);assert.deepEqual(counts(),[0,0]);
  await button('发送').click();const response=page.getByRole('region',{name:'响应',exact:true});
  await response.getByText('200 OK',{exact:true}).waitFor();await shot('qa-response',response);
  assert.deepEqual(counts(),[0,1]);assert.deepEqual(services[1].hits,[{method:'GET',path:'/orders?region='+encodeURIComponent('华东'),authorized:true}]);
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,1);
  console.log('PASS: fresh profile imported QA environment and orders collection; ordinary and disabled variables retained, both credentials blank, source unchanged; before send LOCAL/QA 0/0, after send 0/1 using fresh Token.');
}finally{
  try{await app?.close();}finally{for(const {server} of services){server.closeAllConnections();server.close();}await rm(root,{recursive:true,force:true});}
}
