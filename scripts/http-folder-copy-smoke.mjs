import {selectExample} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-api-folder-copy-'));
const shots=path.resolve('docs/plans/assets/http-folder-copy'),servers=[],hits=[];
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const menu=name=>page.getByRole('menuitem',{name,exact:true}).click();
const root=name=>button(name).locator('xpath=ancestor::li[1]');
const child=name=>root(name).getByRole('button',{name:'结算',exact:true}).locator('xpath=ancestor::li[1]');
const post=name=>child(name).getByRole('button',{name:'POST 提交订单',exact:true});
const visibleOrder=name=>child(name).locator(':scope > ul > li > button.http-item, :scope > ul > li > div.http-library-row > button.http-item:not(.http-folder-toggle)').allTextContents();
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function service(version){
  const server=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    hits.push({version,url:req.url,method:req.method,headers:req.headers,body});
    res.end(version+' accepted');
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function state(){return page.evaluate(async()=>{
  const c=window.reiPanel.http;return {folders:await c.listFolders(),entries:await c.list()};
});}
async function preview(version,url){
  await button('预览请求').click();
  assert.ok((await dialog().locator('.http-preview-target code').innerText()).startsWith(url+'/orders?'));
  await dialog().getByText('服务基址 · '+version+'Url · 订单 '+version,{exact:true}).waitFor();
  await dialog().getByRole('button',{name:'返回编辑'}).click();
}
try{
  await mkdir(shots,{recursive:true});const v1=await service('v1'),v2=await service('v2');
  await launch();await page.evaluate(async({v1,v2})=>{
    const c=window.reiPanel.http,folder=await c.createFolder(null,'订单 v1'),child=await c.createFolder(folder.id,'结算');
    await c.createFolder(child.id,'留档');
    await c.updateFolder(folder.id,{auth:{kind:'apiKey',header:'X-Order-Key',variable:'orderKey'}});
    await c.updateFolder(folder.id,{baseUrlVariable:'v1Url'});
    await c.updateFolder(folder.id,{headers:[['X-Scope','orders'],['X-Off','unused']],disabledHeaders:['X-Off']});
    await c.updateFolder(child.id,{query:[{pair:['tenant','north'],enabled:true},{pair:['hidden','skip'],enabled:false}]});
    await c.saveEnvironment({id:crypto.randomUUID(),name:'验收',variables:[{key:'v1Url',value:v1,secret:false},
      {key:'v2Url',value:v2,secret:false},{key:'orderKey',value:'fixture-key',secret:true}]});
    await c.save({id:crypto.randomUUID(),folderId:folder.id,name:'状态订阅',kind:'websocket',request:{url:'ws://localhost/events',body:'subscribe',format:'text'}});
    await c.save({id:crypto.randomUUID(),folderId:child.id,name:'查询状态',request:{method:'GET',url:'/status',headers:[],body:''}});
    await c.save({id:crypto.randomUUID(),folderId:child.id,name:'提交订单',request:{method:'POST',url:'/orders',headers:[['Content-Type','application/json']],body:'{}'},
      examples:[{id:crypto.randomUUID(),name:'测试订单',query:'mode=trial',body:'{"version":1}',contentType:'application/json',
        response:{status:200,headers:[],body:'saved example'}}]});
  },{v1,v2});
  await button('接口').click();await post('订单 v1').waitFor();
  const before=await state();
  const rows=child('订单 v1').locator(':scope > ul > li > button.http-item, :scope > ul > li > div.http-library-row > button.http-item:not(.http-folder-toggle)');
  const oldOrder=await visibleOrder('订单 v1');
  await rows.nth(1).dragTo(rows.nth(0),{targetPosition:{x:15,y:2}});
  const order=await visibleOrder('订单 v1');assert.deepEqual(order,[...oldOrder].reverse());
  async function openCopy(){await button('管理文件夹 订单 v1').click();await menu('复制文件夹…');}
  await openCopy();
  assert.equal(await dialog().getByLabel('文件夹名称').inputValue(),'订单 v1 副本');
  await page.mouse.move(5,5);await dialog().screenshot({path:path.join(shots,'copy.png')});
  await dialog().getByRole('button',{name:'取消'}).click();assert.deepEqual(await state(),before);
  await openCopy();const name=dialog().getByLabel('文件夹名称');
  await name.fill('订单 v1');await dialog().getByRole('button',{name:'复制',exact:true}).click();
  await dialog().getByText('这个位置已有同名文件夹。',{exact:true}).waitFor();assert.deepEqual(await state(),before);
  await name.fill('订单 v2');await name.press('Enter');await dialog().waitFor({state:'hidden'});
  await post('订单 v2').waitFor();assert.deepEqual(await visibleOrder('订单 v2'),order);
  const clone=await state();
  assert.equal(clone.folders.length,before.folders.length*2);assert.equal(clone.entries.length,before.entries.length*2);
  const mapping=new Map();
  for(const folder of before.folders){
    const copy=clone.folders.find(item=>item.name===(folder.parentId?folder.name:'订单 v2') && item.parentId===(mapping.get(folder.parentId)??null));
    assert.ok(copy);assert.notEqual(copy.id,folder.id);mapping.set(folder.id,copy.id);
    assert.deepEqual(copy,{...folder,id:copy.id,name:copy.name,parentId:copy.parentId});
  }
  for(const entry of before.entries){
    const copy=clone.entries.find(item=>item.name===entry.name && item.folderId===mapping.get(entry.folderId));
    assert.ok(copy);assert.notEqual(copy.id,entry.id);
    const expected={...entry,id:copy.id,folderId:copy.folderId};
    if(entry.examples){
      assert.notEqual(copy.examples[0].id,entry.examples[0].id);expected.examples=entry.examples.map((e,i)=>({...e,id:copy.examples[i].id}));
    }
    assert.deepEqual(copy,expected);
  }
  await button('管理文件夹 订单 v2').click();await menu('服务基址');
  await dialog().getByLabel('服务基址变量').fill('v2Url');await dialog().getByRole('button',{name:'保存',exact:true}).click();
  await post('订单 v2').click();await page.getByLabel('当前环境').selectOption({label:'验收'});
  await selectExample(page,'测试订单');await button('请求体').click();
  await page.getByRole('textbox',{name:'请求体',exact:true}).fill('{"version":2}');
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();await dialog().waitFor({state:'hidden'});
  await app.close();app=undefined;await launch();await button('接口').click();
  const restored=await state();
  for(const group of ['folders','entries'])
    for(const row of before[group])assert.deepEqual(restored[group].find(item=>item.id===row.id),row);
  for(const version of ['v1','v2']){
    const group='订单 '+version;assert.deepEqual(await visibleOrder(group),order);
    await post(group).click();await page.getByLabel('当前环境').selectOption({label:'验收'});
    await selectExample(page,'测试订单');await button('请求体').click();
    assert.deepEqual(JSON.parse(await page.getByRole('textbox',{name:'请求体',exact:true}).inputValue()),{version:version==='v1'?1:2});
    await preview(version,version==='v1'?v1:v2);
  }
  await page.mouse.move(5,5);await page.locator('main.http-page').screenshot({path:path.join(shots,'restored.png')});
  assert.equal(hits.length,0);await button('发送').click();await page.getByText('v2 accepted',{exact:true}).waitFor();
  assert.equal(hits.length,1);const [hit]=hits;
  assert.deepEqual([hit.version,hit.method,hit.body],['v2','POST','{"version":2}']);
  const url=new URL(hit.url,v2);assert.equal(url.pathname,'/orders');assert.deepEqual(Object.fromEntries(url.searchParams),{mode:'trial',tenant:'north'});
  assert.equal(hit.headers['x-off'],undefined);assert.equal(hit.headers['x-scope'],'orders');assert.equal(hit.headers['x-order-key'],'fixture-key');
  await page.locator('main.http-page').screenshot({path:path.join(shots,'sent.png')});
  console.log('PASS: cancel, name conflict, nested and empty folders, custom order, independent saved requests and examples, WebSocket definition, policies and disabled rows. Restart preserved v1/v2; zero before send, one v2 POST.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
