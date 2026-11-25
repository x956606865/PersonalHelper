import {selectExample} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-unsaved-'));
const shots=path.resolve('docs/plans/assets/http-unsaved-close');
let app,page,hits=0;
const server=createServer((_req,res)=>{hits++;res.end();});
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const tab=id=>page.locator('#http-tab-'+id);
const close=id=>tab(id).locator('..').getByRole('button',{name:/^关闭 /}).click();
const saved=()=>page.evaluate(()=>window.reiPanel.http.list());
async function open(group){
  const menu=button('管理请求 查详情（'+group+'）');
  await menu.locator('..').locator('button.http-item').click();
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function shot(area,name){
  await page.mouse.move(3,12);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
function marker(id){return tab(id).locator('.http-tab-dirty');}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  const [order,stock]=await page.evaluate(async base=>{
    const api=window.reiPanel.http,ids=[];
    for(const [folderName,route] of [['订单','orders'],['库存','stock']]){
      const folder=await api.createFolder(null,folderName),id=crypto.randomUUID();
      await api.save({id,folderId:folder.id,name:'查详情',request:{method:'POST',url:base+'/'+route,
        headers:[['Content-Type','application/json']],body:'{"id":42}'},examples:[{id:crypto.randomUUID(),name:'样例',query:'',body:'{"id":50}',contentType:'application/json'}]});
      ids.push(id);
    }
    return ids;
  },base);
  const before=await saved();
  await button('接口').click();await open('订单');await open('库存');await tab(order).click();
  assert.equal(await page.locator('.http-tab-dirty').count(),0);
  await body().fill('{"id":73}');await marker(order).waitFor();assert.equal(await marker(stock).count(),0);
  await shot(page,'dirty');await close(order);await dialog().getByText('订单 / 查详情 · 有未保存的修改。').waitFor();
  await shot(dialog(),'confirm');await button('继续编辑').click();assert.equal(await body().inputValue(),'{"id":73}');
  await body().fill('{"id":42}');await marker(order).waitFor({state:'detached'});await close(order);
  await tab(order).waitFor({state:'detached'});assert.equal(await dialog().count(),0);
  await open('订单');await body().fill('{"id":74}');await close(order);await button('放弃修改').click();await tab(order).waitFor({state:'detached'});
  await open('订单');assert.equal(await body().inputValue(),'{"id":42}');assert.deepEqual(await saved(),before);
  await body().fill('{"id":75}');await tab(stock).click();await close(order);await button('保存并关闭').click();
  await tab(order).waitFor({state:'detached'});assert.equal(await tab(stock).getAttribute('aria-selected'),'true');
  assert.equal(await body().inputValue(),'{"id":42}');await open('订单');assert.equal(await body().inputValue(),'{"id":75}');
  assert.equal(await marker(order).count(),0);assert.deepEqual((await saved()).find(r=>r.id===stock),before.find(r=>r.id===stock));
  await selectExample(page,'样例');assert.equal(await body().inputValue(),'{"id":50}');assert.equal(await marker(order).count(),0);
  await body().fill('{"id":51}');await marker(order).waitFor();
  await app.close();app=undefined;await launch();await button('接口').click();await marker(order).waitFor();assert.equal(await body().inputValue(),'{"id":51}');
  await close(order);await button('保存并关闭').click();await tab(order).waitFor({state:'detached'});
  const updated=(await saved()).find(r=>r.id===order);assert.equal(updated.request.body,'{"id":75}');assert.equal(updated.examples[0].body,'{"id":51}');
  await open('订单');
  const url=page.getByRole('textbox',{name:'请求 URL'});
  await url.fill('invalid-address');await close(order);await button('保存并关闭').click();
  await dialog().getByRole('alert').waitFor();await button('继续编辑').click();
  assert.equal(await url.inputValue(),'invalid-address');
  assert.equal((await saved()).find(r=>r.id===order).request.url,base+'/orders');
  await url.fill(base+'/orders');await marker(order).waitFor({state:'detached'});
  await button('新建 WebSocket').click();
  await page.getByLabel('WebSocket 地址').fill(base.replace('http:','ws:')+'/events');
  const newTab=page.getByRole('tab',{selected:true});await newTab.locator('..').getByRole('button',{name:/^关闭 /}).click();
  await dialog().getByLabel('请求名称').fill('事件订阅');await button('保存并关闭').click();await dialog().waitFor({state:'hidden'});
  assert.equal((await saved()).find(r=>r.name==='事件订阅').kind,'websocket');
  assert.equal(hits,0);
  console.log('PASS: same-name tabs isolated, three close actions, revert to clean, background save, restored example draft and new WebSocket saved. HTTP requests: 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
