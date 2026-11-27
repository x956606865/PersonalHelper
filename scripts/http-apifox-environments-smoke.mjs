import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-apifox-'));
const photos=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/apifox-environments');
const hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end('OK');});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain']});
  page=await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(win=>win.setContentSize(1260,850));
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function importDoc(doc){
  await button('导入').click();
  await dialog().getByLabel('导入文件').setInputFiles({name:'orders.apifox.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
}
async function removeFolder(){
  await button('管理文件夹 订单接口').click();await page.getByRole('menuitem',{name:'删除文件夹…'}).click();
  await dialog().getByRole('button',{name:'删除文件夹',exact:true}).click();
  await button('撤销').waitFor();
}
try{
  await mkdir(photos,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const doc={apifoxProject:'1.0',projectSetting:{servers:[{id:'default',moduleId:'101'}]},
    apiCollection:[{name:'订单接口',items:[{api:{name:'查询订单',method:'get',path:'/orders',cases:[{name:'成功',parameters:{query:[{name:'api_key',value:'{{sessionValue}}'}]}}]}}]}],
    environments:['本机','验收'].map((name,i)=>({name,baseUrls:{101:origin+(i?'/qa/':'/local')},variables:[
      {name:'region',value:'',initialValue:i?'east':'west'},{name:'authCode',value:'test-secret-only',securityType:'secret'},{name:'sessionValue',value:'test-opaque-key'}]}))};
  await launch();await importDoc(doc);await button('导入 1 条请求、2 个环境').waitFor();
  await dialog().screenshot({path:path.join(photos,'import.png')});
  await button('导入 1 条请求、2 个环境').click();await dialog().waitFor({state:'hidden'});
  await importDoc(doc);await dialog().getByLabel('全选请求').uncheck();await dialog().getByLabel('本机 (2)',{exact:true}).uncheck();
  await button('导入 1 个环境').click();await dialog().waitFor({state:'hidden'});
  const saved=await page.evaluate(async()=>({envs:await window.reiPanel.http.listEnvironments(),entries:await window.reiPanel.http.list()}));
  assert.equal(saved.entries.length,1);assert.deepEqual(saved.envs.map(e=>e.name).sort(),['本机','验收','验收 (2)'].sort());
  for(const env of saved.envs){
    const fields=Object.fromEntries(env.variables.map(v=>[v.key,v]));
    assert.equal(fields.baseUrl.value,origin+(env.name==='本机'?'/local':'/qa/'));
    assert.equal(fields.region.value,env.name==='本机'?'west':'east');
    assert.equal(fields.authCode.value,'');assert.equal(fields.authCode.secret,true);
    assert.equal(fields.sessionValue.value,'');assert.equal(fields.sessionValue.secret,true);
  }
  assert.deepEqual(hits,[]);await app.close();await launch();
  await page.getByLabel('当前环境').selectOption({label:'验收'});
  await button('GET 查询订单').click();await page.getByLabel('当前环境').selectOption({label:'验收'});
  await button('发送').click();await page.waitForFunction(()=>document.querySelector('.http-response')?.textContent?.includes('200'));
  assert.deepEqual(hits,['/qa/orders']);
  const expand=page.locator('button.http-example-toggle').first();await expand.hover();
  await page.getByRole('tooltip').waitFor();assert.match(await page.getByRole('tooltip').innerText(),/示例 · 查询订单/);
  const tip=page.getByRole('tooltip');
  const natural=await tip.boundingBox();
  await page.mouse.move(5,5);await tip.waitFor({state:'hidden'});
  const label=await expand.getAttribute('aria-label');
  await expand.evaluate(el=>el.setAttribute('aria-label','展开'));
  const row=expand.locator('xpath=..');
  await row.evaluate(el=>{el.style.position='fixed';el.style.right='0px';el.style.top='90px';el.style.width='16px';el.style.zIndex='100';});
  await expand.hover();await tip.waitFor();
  const atEdge=await tip.boundingBox();
  assert.ok(atEdge.x+atEdge.width<=await page.evaluate(()=>innerWidth-5));
  await page.mouse.move(5,5);await tip.waitFor({state:'hidden'});
  await row.evaluate(el=>el.removeAttribute('style'));
  await expand.evaluate((el,name)=>el.setAttribute('aria-label',name),label);
  await expand.hover();await tip.waitFor();
  assert.equal(Math.round((await tip.boundingBox()).width),Math.round(natural.width));
  await page.screenshot({path:path.join(photos,'hover.png')});await page.mouse.move(5,5);
  await page.getByRole('tooltip').waitFor({state:'hidden'});
  await removeFolder();await button('撤销').click();await button('管理文件夹 订单接口').waitFor();
  await removeFolder();await button('撤销').waitFor({state:'hidden',timeout:11000});
  assert.equal((await page.evaluate(()=>window.reiPanel.http.listFolders())).length,0);
  assert.deepEqual(hits,['/qa/orders']);
  await importDoc([{name:'空环境',variables:[]},{name:'开关',variables:[
    {key:'count',currentValue:0,initialValue:9},{key:'flag',currentValue:false,initialValue:true}]}]);
  await button('导入 2 个环境').click();await dialog().waitFor({state:'hidden'});
  const imported=await page.evaluate(()=>window.reiPanel.http.listEnvironments());
  assert.deepEqual(imported.find(e=>e.name==='开关').variables.map(v=>v.value),['0','false']);
  assert.deepEqual(imported.find(e=>e.name==='空环境').variables,[]);
  console.log('PASS project environments and environment-only import, secret blank, restart, routed QA request, icon hover, undo and automatic dismissal.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
