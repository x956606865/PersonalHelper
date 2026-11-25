import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {selectExample,viewExampleResponse} from './http-example-tree.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-undo-library-'));
const shots=path.resolve('docs/plans/assets/http-undo-delete');
const hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end('unexpected request');});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1440,880));
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const menu=name=>page.getByRole('menuitem',{name,exact:true}).click();
const root=name=>button(name).locator('xpath=ancestor::li[1]');
const orders=name=>root(name).getByRole('button',{name:'订单',exact:true}).locator('xpath=ancestor::li[1]');
const orderRows=name=>orders(name).locator(':scope > ul > li > .http-library-row > button.http-item, :scope > ul > li.http-library-row > button.http-item');
const rows=name=>orderRows(name).allTextContents();
const undo=()=>button('撤销').click();
async function confirm(name){
  await dialog().getByRole('button',{name,exact:true}).click();await dialog().waitFor({state:'hidden'});
}
async function state(){return page.evaluate(async()=>{
  const c=window.reiPanel.http,byId=(a,b)=>a.id.localeCompare(b.id);
  return {folders:(await c.listFolders()).sort(byId),entries:(await c.list()).sort(byId)};
});}
async function shot(name){
  await page.mouse.move(4,4);
  await page.locator('main.http-page').screenshot({path:path.join(shots,name+'.png')});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');await launch();
  await page.evaluate(async origin=>{
    const c=window.reiPanel.http;
    for(const version of ['旧版','新版']){
      const root=await c.createFolder(null,version),orders=await c.createFolder(root.id,'订单');
      await c.updateFolder(root.id,{headers:[['X-Version',version==='旧版'?'old':'new'],['X-Unused','off']],disabledHeaders:['X-Unused']});
      await c.updateFolder(orders.id,{query:[{pair:['tenant',version==='旧版'?'old':'new'],enabled:true}]});
      await c.createFolder(root.id,'归档');
      for(const name of ['查详情','查状态']){
        const examples=name==='查详情'?[{id:crypto.randomUUID(),name:'库存不足',query:'mode=example',body:'{"qty":5}',contentType:'application/json',
          response:{status:409,headers:[],body:version+'订单库存不足'}}]:undefined;
        await c.save({id:crypto.randomUUID(),folderId:orders.id,name,request:{url:origin+'/orders',method:'POST',headers:[['Content-Type','application/json']],body:'{}'},examples});
      }
    }
  },'http://127.0.0.1:'+server.address().port);
  await button('接口').click();await orders('旧版').waitFor();
  const before=await state(),initial=await rows('旧版');assert.equal(initial.length,2);
  await orderRows('旧版').nth(1).dragTo(orderRows('旧版').first(),{targetPosition:{x:15,y:2}});
  await page.waitForFunction(expected=>{
    const group=[...document.querySelectorAll('.http-folder-toggle')].find(b=>b.textContent==='旧版')?.closest('li');
    const folder=[...(group?.querySelectorAll('.http-folder-toggle')??[])].find(b=>b.textContent==='订单')?.closest('li');
    return folder?.querySelector('button.http-item')?.textContent===expected;
  },initial[1]);
  const order=await rows('旧版');assert.deepEqual(order,[...initial].reverse());
  const newOrder=await rows('新版');
  // Verify the single-request and cross-folder batch entry points first.
  await button('管理请求 查详情（旧版 / 订单）').click();await menu('删除');await confirm('删除请求');
  assert.equal((await state()).entries.length,3);await undo();await button('管理请求 查详情（旧版 / 订单）').waitFor();
  assert.deepEqual(await state(),before);assert.deepEqual(await rows('旧版'),order);
  await button('多选').click();
  for(const version of ['旧版','新版'])await page.getByRole('checkbox',{name:'选择 查状态（'+version+' / 订单）',exact:true}).check();
  await button('删除所选请求').click();await confirm('删除请求');assert.equal((await state()).entries.length,2);
  await undo();await button('管理请求 查状态（新版 / 订单）').waitFor();assert.deepEqual(await state(),before);
  await root('新版').getByRole('button',{name:'POST 查状态',exact:true}).click();
  await button('管理文件夹 旧版').click();await menu('删除文件夹…');await confirm('删除文件夹');
  const deleted=await state();assert.equal(deleted.folders.length,3);assert.equal(deleted.entries.length,2);
  assert.deepEqual(await rows('新版'),newOrder);await button('撤销').waitFor();await shot('undo');
  await undo();await button('管理请求 查详情（旧版 / 订单）').waitFor();
  assert.deepEqual(await state(),before);assert.deepEqual(await rows('新版'),newOrder);assert.deepEqual(await rows('旧版'),order);
  await orders('旧版').getByRole('button',{name:/^POST 查详情/}).click();await selectExample(page,'库存不足');
  await viewExampleResponse(page);await dialog().getByText('旧版订单库存不足',{exact:true}).waitFor();
  await dialog().getByRole('button',{name:'关闭',exact:true}).click();await button('预览请求').click();
  await dialog().getByRole('cell',{name:'old',exact:true}).first().waitFor();
  await dialog().getByRole('rowheader',{name:'X-Version',exact:true}).waitFor();await confirm('返回编辑');
  await button('请求头').click();await shot('restored');
  await app.close();app=undefined;await launch();await button('接口').click();await orders('旧版').waitFor();
  assert.deepEqual(await state(),before);assert.deepEqual(await rows('旧版'),order);assert.deepEqual(await rows('新版'),newOrder);
  // An occupied original name must leave both the new folder and the saved undo action intact.
  await button('管理文件夹 旧版').click();await menu('删除文件夹…');await confirm('删除文件夹');
  await button('新建文件夹').click();await dialog().getByLabel('文件夹名称').fill('旧版');await confirm('创建');
  const occupied=await state();await undo();await button('重试撤销').waitFor();assert.deepEqual(await state(),occupied);
  await button('管理文件夹 旧版').click();await menu('重命名');await dialog().getByLabel('文件夹名称').fill('临时归档');await confirm('保存');
  await button('重试撤销').click();await button('管理请求 查详情（旧版 / 订单）').waitFor();
  const retried=await state();assert.deepEqual(retried.entries,before.entries);
  assert.deepEqual(retried.folders.filter(f=>f.name!=='临时归档'),before.folders);
  assert.deepEqual(hits,[]);console.log('PASS: single, batch and folder undo; IDs, manual order, static response, inherited header, restart, name conflict and retry verified. HTTP requests=0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
