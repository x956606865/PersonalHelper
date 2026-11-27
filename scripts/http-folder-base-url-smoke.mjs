import {openProjectDefaults,saveSettingsAndClose} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-folder-base-url-'));
const shots=path.resolve('docs/plans/assets/http-folder-base-url'),servers=[],hits=[];
let app,page;
async function listen(name){
  const server=createServer((req,res)=>{hits.push([name,req.method,req.url]);res.setHeader('Content-Type','text/plain');res.end(name);});
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});page=await app.firstWindow();page.setDefaultTimeout(12000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.testBaseCurl=text;};});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const selectEnv=name=>page.getByLabel('当前环境',{exact:true}).selectOption({label:name});
async function shot(name,area){await page.mouse.move(5,5);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function configure(folder,key){
  if(folder){await button('管理文件夹 '+folder).click();await page.getByRole('menuitem',{name:'服务基址',exact:true}).click();}
  else await openProjectDefaults(page,'服务基址');
  await dialog().getByLabel('服务基址变量').fill(key);
  if(folder==='订单')await shot('settings',dialog());
  await saveSettingsAndClose(page);
}
async function preview(url,source,shotName){
  assert.equal(await page.getByLabel('请求 URL',{exact:true}).inputValue(),'/health');
  await button('预览请求').click();
  assert.equal(await dialog().locator('.http-preview-target code').innerText(),url);
  await dialog().getByText('服务基址 · '+source,{exact:true}).waitFor();
  if(shotName)await shot(shotName,dialog());
  await dialog().getByRole('button',{name:'返回编辑'}).click();
}
async function override(value){
  await button('请求设置').click();await page.getByRole('group',{name:'请求设置'}).getByLabel('服务基址变量').fill(value);
  await page.keyboard.press('Escape');
}
try{
  await mkdir(shots,{recursive:true});
  const local=await listen('本机'),orders=await listen('orders-qa'),inventory=await listen('inventory-qa');
  await launch();await page.evaluate(async({local,orders,inventory})=>{
    const api=window.reiPanel.http,order=await api.createFolder(null,'订单'),child=await api.createFolder(order.id,'查询'),stock=await api.createFolder(null,'库存');
    for(const [name,values] of [['本机',[local+'/general',local+'/orders',local+'/stock']],['QA',[local+'/general',orders+'/v1/',inventory+'/api']]]){
      await api.saveEnvironment({id:crypto.randomUUID(),name,variables:['baseUrl','ordersUrl','inventoryUrl'].map((key,i)=>({key,value:values[i],secret:false}))});
    }
    for(const [name,folderId] of [['订单健康',child.id],['库存健康',stock.id],['默认健康',undefined]])
      await api.save({id:crypto.randomUUID(),name,folderId,request:{method:'GET',url:'/health',headers:[],body:''}});
  },{local,orders,inventory});
  await button('接口').click();await button('GET 默认健康').click();await selectEnv('本机');
  await preview(local+'/general/health','baseUrl · 环境默认');
  await configure(null,'inventoryUrl');await preview(local+'/stock/health','inventoryUrl · 项目');
  await configure('订单','ordersUrl');await configure('库存','inventoryUrl');
  await button('GET 订单健康').click();await selectEnv('本机');await preview(local+'/orders/health','ordersUrl · 订单');
  await selectEnv('QA');await preview(orders+'/v1/health','ordersUrl · 订单','orders');
  await override('missingService');assert.ok(await button('发送').isDisabled());assert.ok(await button('预览请求').isDisabled());
  await override('inventoryUrl');await preview(inventory+'/api/health','inventoryUrl · 接口');
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();await dialog().waitFor({state:'hidden'});
  await app.close();app=undefined;await launch();await button('接口').click();await button('GET 订单健康').click();
  await selectEnv('QA');await preview(inventory+'/api/health','inventoryUrl · 接口');
  await override('');await preview(orders+'/v1/health','ordersUrl · 订单');
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();await dialog().waitFor({state:'hidden'});
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).waitFor();
  assert.ok((await app.evaluate(()=>globalThis.testBaseCurl)).includes(orders+'/v1/health'));
  const file=path.join(profile,'orders.json');await chooseDestination(app,file,'订单.postman_collection.json');
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  assert.equal(JSON.parse(await readFile(file,'utf8')).item[0].item[0].item[0].request.url.raw,'{{ordersUrl}}/health');
  await button('GET 库存健康').click();await selectEnv('本机');await preview(local+'/stock/health','inventoryUrl · 库存');
  await selectEnv('QA');await preview(inventory+'/api/health','inventoryUrl · 库存','inventory');
  assert.deepEqual(hits,[]);
  for(const [name,result] of [['订单健康','orders-qa'],['库存健康','inventory-qa']]){
    await button('GET '+name).click();await button('发送').click();await page.getByRole('region',{name:'响应'}).getByText(result,{exact:true}).waitFor();
  }
  assert.deepEqual(hits,[['orders-qa','GET','/v1/health'],['inventory-qa','GET','/api/health']]);
  console.log('PASS: scoped base URLs, environment switching, request override and reset, missing key blocked, restart, cURL and Postman export; 0 preview hits, 1 GET per QA service.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
