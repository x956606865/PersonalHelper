import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-example-layout-'));
const shots=path.resolve('docs/plans/assets/http-example-library-layout');
const hits=[];
const server=createServer(async(req,res)=>{
  const data=[];for await(const chunk of req)data.push(chunk);
  hits.push([req.url,Buffer.concat(data).toString()]);res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');
});
let app;
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow(),win=await app.browserWindow(page);page.setDefaultTimeout(9000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await win.evaluate(w=>w.setContentSize(1420,870));
  await page.evaluate(async(base)=>{
    const api=window.reiPanel.http,folder=await api.createFolder(null,'业务接口');
    for(const [name,key] of [['本机','local'],['QA','qa']])await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[{key:'baseUrl',value:base+'/'+key,secret:false}]});
    for(const [name,route,modes] of [['提交订单','orders',['paid','insufficient']],['查询库存','stock',['available']]]){
      const example=(mode,i)=>({id:crypto.randomUUID(),name:i?'失败':'成功',query:'mode='+mode,body:JSON.stringify({mode},null,2),contentType:'application/json',
        response:{status:i?409:200,statusText:i?'Conflict':'OK',headers:[],body:JSON.stringify({result:mode})}});
      await api.save({id:crypto.randomUUID(),folderId:folder.id,name,request:{method:'POST',url:'{{baseUrl}}/'+route,body:'{}',headers:[['Content-Type','application/json']]},
        examples:modes.map(example)});
    }
  },'http://127.0.0.1:'+server.address().port);
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
  const env=page.getByLabel('当前环境',{exact:true}),body=page.getByRole('textbox',{name:'请求体',exact:true});
  const list=name=>page.getByRole('list',{name:name+'的示例',exact:true});
  const shot=async name=>{await page.mouse.move(6,10);await page.locator('.http-page').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});};
  await button('接口').click();
  await button('展开示例 · 提交订单').press('Enter');
  await button('失败',list('提交订单')).press('Space');
  await page.getByRole('heading',{name:'提交订单 / 失败'}).waitFor();
  assert.equal(JSON.parse(await body.inputValue()).mode,'insufficient');
  await env.selectOption({label:'QA'});
  await button('展开示例 · 查询库存').click();await button('成功',list('查询库存')).click();
  assert.equal(JSON.parse(await body.inputValue()).mode,'available');await env.selectOption({label:'本机'});
  await page.getByRole('tab',{name:'提交订单'}).click();
  assert.equal(await env.locator('option:checked').innerText(),'QA');
  await button('示例操作 失败',list('提交订单')).click();await page.getByRole('menuitem',{name:'查看示例响应'}).click();
  const dialog=page.getByRole('dialog');assert.equal(await dialog.locator('pre').innerText(),'{"result":"insufficient"}');
  await button('关闭',dialog).click();
  await button('示例操作 失败',list('提交订单')).click();await page.getByRole('menuitem',{name:'重命名示例'}).click();
  await page.getByLabel('示例名称').fill('库存不足');await button('保存名称',dialog).click();
  await page.getByRole('heading',{name:'提交订单 / 库存不足'}).waitFor();
  await body.fill('{"draft":true}');await button('成功',list('提交订单')).click();
  await button('保留草稿',dialog).click();assert.equal(await body.inputValue(),'{"draft":true}');
  await button('成功',list('提交订单')).click();await button('放弃并切换',dialog).click();
  assert.equal(JSON.parse(await body.inputValue()).mode,'paid');assert.deepEqual(hits,[]);
  await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[['/qa/orders?mode=paid',JSON.stringify({mode:'paid'},null,2)]]);
  const header=page.locator('.http-page .page-head');assert.equal(await header.getByLabel('当前环境').count(),1);
  assert.equal(await page.getByRole('region',{name:'请求编辑器'}).getByRole('combobox',{name:'请求示例'}).count(),0);
  const selectedRow=list('提交订单').locator('li[data-selected=true]');
  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
    const appearance=await selectedRow.evaluate(row=>{
      const style=getComputedStyle(row);
      return {shadow:style.boxShadow,left:style.borderLeftWidth,right:style.borderRightWidth,
        background:style.backgroundColor,sibling:getComputedStyle(row.nextElementSibling).backgroundColor};
    });
    assert.equal(appearance.shadow,'none');assert.equal(appearance.left,appearance.right);
    assert.notEqual(appearance.background,appearance.sibling);
  }
  await shot('desktop');
  await win.evaluate(w=>w.setContentSize(960,780));await page.locator('.http-page[data-compact=true]').waitFor();
  if(await list('提交订单').isVisible())await button('请求库').click();
  assert.ok(await env.isVisible());
  const width=await page.locator('.http-page').evaluate(e=>[e.scrollWidth,e.clientWidth]);assert.ok(width[0]<=width[1]+1);
  await shot('narrow');
  await button('请求库').click();await button('库存不足',list('提交订单')).click();
  assert.equal(JSON.parse(await body.inputValue()).mode,'insufficient');
  await page.getByRole('tab',{name:'查询库存'}).click();
  assert.equal(await env.locator('option:checked').innerText(),'本机');assert.equal(JSON.parse(await body.inputValue()).mode,'available');
  assert.equal(hits.length,1);
  console.log('PASS: independent examples and environments, response preview, rename, draft guard, desktop and narrow layouts. QA 1, local 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
