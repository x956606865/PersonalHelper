import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-folder-headers-'));
const shots=path.resolve('docs/plans/assets/http-folder-headers');
const hits=[],servers=[];
async function listen(name){
  const server=createServer((req,res)=>{
    const values=[];
    for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()==='x-tenant-id')values.push(req.rawHeaders[i+1]);
    hits.push({name,url:req.url,values,language:req.headers['accept-language']});
    res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('收到请求 '+hits.length);
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const selectEnv=name=>field('当前环境').selectOption({label:name});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function headers(name){
  await button('GET '+name).click();await button('请求头').click();
}
async function send(name,url,values,language){
  const next=hits.length+1;await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('收到请求 '+next,{exact:true}).waitFor();
  assert.equal(hits.length,next);assert.deepEqual(hits.at(-1),{name,url,values,language});
}
async function shot(area,name){
  await page.mouse.move(2,2);await page.locator('.toast').first().waitFor({state:'hidden'});
  await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function save(){
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();
  await dialog().waitFor({state:'hidden'});
}
try{
  await mkdir(shots,{recursive:true});
  const urls=[await listen('本机'),await listen('QA')];
  await launch();
  await page.evaluate(async urls=>{
    const api=window.reiPanel.http;
    for(const [i,name] of ['本机','QA'].entries())await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[
      {key:'baseUrl',value:urls[i],secret:false},{key:'tenantId',value:i?'qa-tenant':'local-tenant',secret:false}]});
    const orders=await api.createFolder(null,'订单'),reports=await api.createFolder(orders.id,'报表');
    await api.updateFolder(reports.id,{headers:[['accept-language','en-US']]});
    for(const [folderId,name,url] of [[orders.id,'查订单','/orders'],[reports.id,'导出订单','/orders/export']]){
      await api.save({id:crypto.randomUUID(),folderId,name,request:{method:'GET',url:'{{baseUrl}}'+url,body:'',headers:[]}});
    }
  },urls);
  await button('接口').click();await button('管理文件夹 订单').click();
  await page.getByRole('menuitem',{name:'公共请求头'}).click();
  await field('公共请求头名称 1').fill('X-Tenant-ID');await field('公共请求头值 1').fill('{{tenantId}}');
  await button('添加公共请求头').click();await field('公共请求头名称 2').fill('x-tenant-id');
  assert.ok(await dialog().getByRole('button',{name:'保存'}).isDisabled());
  await field('公共请求头名称 2').fill('Accept-Language');await field('公共请求头值 2').fill('zh-CN');
  await shot(dialog(),'folder-settings');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await headers('查订单');await selectEnv('本机');
  await page.locator('.http-header-value').getByText('local-tenant',{exact:true}).waitFor();
  assert.equal(hits.length,0);
  await send('本机','/orders',['local-tenant'],'zh-CN');
  await selectEnv('QA');await page.locator('.http-header-value').getByText('qa-tenant',{exact:true}).waitFor();
  await send('QA','/orders',['qa-tenant'],'zh-CN');
  await shot(page.locator('#http-request-panel > section.http-card').first(),'inherited');
  await headers('导出订单');await selectEnv('QA');
  await button('覆盖 X-Tenant-ID').click();
  assert.ok(await field('请求头值 1').evaluate(el=>el===document.activeElement));
  await field('请求头值 1').fill('report-tenant');await field('请求头名称 1').fill('x-tenant-id');
  await send('QA','/orders/export',['report-tenant'],'en-US');
  await shot(page.locator('#http-request-panel > section.http-card').first(),'override');
  await field('启用请求头 1').uncheck();await save();
  await app.close();app=undefined;await launch();await button('接口').click();
  await headers('导出订单');await selectEnv('QA');
  assert.ok(!await field('启用请求头 1').isChecked());assert.equal(await field('请求头值 1').inputValue(),'report-tenant');
  await send('QA','/orders/export',[],'en-US');
  await headers('查订单');await selectEnv('QA');await send('QA','/orders',['qa-tenant'],'zh-CN');
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.testFolderCurl=text;};});
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).waitFor();
  const curl=await app.evaluate(()=>globalThis.testFolderCurl);assert.match(curl,/X-Tenant-ID: qa-tenant/i);
  assert.equal(curl.match(/X-Tenant-ID:/ig).length,1);
  const file=path.join(profile,'orders.json');
  await chooseDestination(app,file,'订单.postman_collection.json');await button('管理文件夹 订单').click();
  await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 2 条 HTTP 请求',{exact:true}).waitFor();
  const items=JSON.parse(await readFile(file,'utf8')).item[0].item;
  const exported=name=>items.flatMap(i=>i.item??[i]).find(i=>i.name===name).request.header;
  const tenant=name=>exported(name).filter(h=>h.key.toLowerCase()==='x-tenant-id');
  assert.deepEqual(tenant('查订单'),[{key:'X-Tenant-ID',value:'{{tenantId}}'}]);
  assert.deepEqual(tenant('导出订单'),[{key:'x-tenant-id',value:'report-tenant',disabled:true}]);
  await headers('导出订单');await button('恢复继承 x-tenant-id').click();
  await button('停用 X-Tenant-ID').click();await button('恢复继承 X-Tenant-ID').click();
  assert.equal(hits.length,5);await send('QA','/orders/export',['qa-tenant'],'en-US');
  console.log('PASS: 6 sends; local and QA inheritance, case-insensitive override, one raw tenant header, restart with suppression, sibling unaffected, restore, cURL and collection export.');
}finally{
  try{await app?.close();}finally{
    for(const server of servers){server.closeAllConnections();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
