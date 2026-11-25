import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-reopen-'));
const shots=path.resolve('docs/plans/assets/http-reopen-tab');
const hits=[],qa=randomUUID(),other=randomUUID(),health='查库存',order='提交订单',progress='查进度';
const message='QA_ORDER_UNAVAILABLE · 订单服务维护中';
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  hits.push([req.method,req.url,Buffer.concat(chunks).toString()]);
  res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'});res.end(message);
});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1420,850));
}
const button=name=>page.getByRole('button',{name,exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const close=name=>button('关闭 '+name).click();
const names=()=>page.getByRole('tablist',{name:'请求标签'}).getByRole('tab').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
const menu=()=>page.getByRole('menu',{name:'请求标签菜单'}).getByRole('menuitem',{name:/重新打开刚关闭的标签/});
const shortcut=()=>page.keyboard.press('Meta+Shift+t');
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const url=()=>page.getByRole('textbox',{name:'请求 URL',exact:true});
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
async function checkRestored(){
  await response().getByText('503 Service Unavailable',{exact:true}).waitFor();
  assert.deepEqual(await names(),[health,order,progress]);assert.equal(await tab(order).getAttribute('aria-selected'),'true');
  assert.equal(await page.getByRole('combobox',{name:'当前环境',exact:true}).inputValue(),qa);
  assert.equal(await url().inputValue(),'{{baseUrl}}/orders?sku=42');assert.equal(await body().inputValue(),'{"qty":3}');
  await response().getByText(message,{exact:true}).waitFor();assert.deepEqual(hits,[['POST','/qa/orders?sku=42','{"qty":3}']]);
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});await launch();
  await page.evaluate(async({base,qa,other,order,health,progress})=>{
    const api=window.reiPanel.http;
    await window.reiPanel.projects.create({id:other,name:'独立项目',category:'software'});
    await api.saveEnvironment({id:qa,name:'QA',variables:[{key:'baseUrl',value:base+'/qa',secret:false}]});
    for(const [name,route,method] of [[health,'stock','GET'],[order,'orders?sku=42','POST'],[progress,'progress','GET']]){
      await api.save({id:crypto.randomUUID(),name,request:{method,url:(method==='POST'?'{{baseUrl}}':base)+'/'+route,headers:method==='POST'?[['Content-Type','application/json']]:[],body:method==='POST'?'{"qty":3}':''}});
    }
  },{base:'http://127.0.0.1:'+server.address().port,qa,other,order,health,progress});
  await button('接口').click();await button('GET '+health).click();await button('POST '+order).click();await button('GET '+progress).click();
  await tab(order).click();await page.getByLabel('当前环境',{exact:true}).selectOption(qa);await button('发送').click();await checkRestored();
  await close(order);await tab(order).waitFor({state:'detached'});await shortcut();await checkRestored();
  await page.mouse.move(5,10);await page.locator('.http-page').screenshot({path:path.join(shots,'restored.png')});
  await close(order);await tab(progress).click({button:'right'});assert.ok(await menu().isEnabled());
  await page.locator('.http-page').screenshot({path:path.join(shots,'menu.png')});
  await menu().click();await checkRestored();
  const picker=page.getByRole('combobox',{name:'接口所属项目'});
  const originalProject=await picker.inputValue();
  await close(order);await picker.selectOption(other);
  await page.getByRole('tab',{selected:true}).click({button:'right'});assert.ok(await menu().isDisabled());
  await page.keyboard.press('Escape');await shortcut();assert.equal((await names()).length,1);
  await picker.selectOption(originalProject);await tab(progress).waitFor();await shortcut();await checkRestored();
  // Closing twice unwinds in reverse, without disturbing the original tab order.
  await close(order);await close(health);await shortcut();assert.deepEqual(await names(),[health,progress]);await shortcut();await checkRestored();
  await close(health);await close(progress);await close(order);await shortcut();assert.deepEqual(await names(),[order]);
  await response().getByText(message,{exact:true}).waitFor();await close(order);
  await app.close();app=undefined;await launch();await button('接口').click();
  await page.getByRole('tab',{selected:true}).click({button:'right'});assert.ok(await menu().isDisabled());
  assert.equal(hits.length,1);console.log('PASS: QA 503 restored from shortcut and tab menu, original tab order, parameters and body, project isolation, LIFO, last tab, empty after restart, requests=1.');
}finally{try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}}
