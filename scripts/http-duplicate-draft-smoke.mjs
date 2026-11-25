import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-copy-http-draft-'));
const shots=path.resolve('docs/plans/assets/http-duplicate-draft'),servers=[],hits=[];
let app,page;
async function listen(name){
  const server=createServer(async(req,res)=>{
    const body=[];for await(const chunk of req)body.push(chunk);
    hits.push({name,route:req.url,body:Buffer.concat(body).toString(),team:req.headers['x-team'],auth:req.headers.authorization});
    res.setHeader('Content-Type','text/plain');res.end(name+' order '+req.url.split('/')[2].split('?')[0]);
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const env=()=>page.getByLabel('当前环境');
const idField=()=>page.getByLabel('路径参数 id');
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const saved=()=>page.evaluate(()=>window.reiPanel.http.list());
async function shot(name){
  await page.mouse.move(0,8);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});const urls=[await listen('LOCAL'),await listen('QA')];await launch();
  const [local,qa]=await page.evaluate(async urls=>{
    const api=window.reiPanel.http,ids=[];
    for(const [i,name] of ['本机','QA'].entries()){
      const id=crypto.randomUUID();ids.push(id);
      await api.saveEnvironment({id,name,variables:[{key:'origin',value:urls[i],secret:false},{key:'testToken',value:'test-'+i,secret:true}]});
    }
    const folder=await api.createFolder(null,'订单');
    await api.updateFolder(folder.id,{auth:{kind:'bearer',variable:'testToken'}});
    await api.updateFolder(folder.id,{headers:[['X-Team','orders']]});
    await api.updateFolder(folder.id,{query:[{pair:['lang','zh'],enabled:true}]});
    await api.save({id:crypto.randomUUID(),folderId:folder.id,name:'查订单',
      request:{method:'POST',url:'{{origin}}/orders/{id}?tag=a&tag=b',pathParams:[['id','42']],headers:[],body:'原始正文'},
      paused:{query:[{index:1,pair:['trace','1'],raw:'trace=1'}],headers:[{index:0,pair:['X-Paused','off']}]}});
    return ids;
  },urls);
  const before=await saved();assert.equal(before.length,1);
  await button('接口').click();await button('POST 查订单').click();await env().selectOption(local);
  await button('发送').click();await response().getByText('LOCAL order 42',{exact:true}).waitFor();
  await idField().fill('73');await body().fill('本机草稿');
  await button('复制草稿').click();
  const copyTitle=await page.getByRole('tab',{selected:true}).getAttribute('aria-label');assert.match(copyTitle,/查订单 · 副本/);
  assert.equal(await env().inputValue(),local);assert.equal(await idField().inputValue(),'73');
  assert.equal(await body().inputValue(),'本机草稿');await response().getByText('发送请求后在这里查看响应。').waitFor();
  assert.equal(hits.length,1);assert.deepEqual(await saved(),before);
  await env().selectOption(qa);await idField().fill('75');await body().fill('QA 草稿');
  await button('查询参数').click();assert.equal(await page.getByLabel('参数名称 2',{exact:true}).inputValue(),'trace');
  assert.equal(await page.getByLabel('启用参数 2',{exact:true}).isChecked(),false);
  await button('请求体').click();
  assert.equal(hits.length,1);await button('发送').click();await response().getByText('QA order 75',{exact:true}).waitFor();
  await shot('qa');await tab('查订单').click();assert.equal(await env().inputValue(),local);
  assert.equal(await idField().inputValue(),'73');assert.equal(await body().inputValue(),'本机草稿');
  await response().getByText('LOCAL order 42',{exact:true}).waitFor();await shot('local');
  const expectedHits=[
    {name:'LOCAL',route:'/orders/42?tag=a&tag=b&lang=zh',body:'原始正文',team:'orders',auth:'Bearer test-0'},
    {name:'QA',route:'/orders/75?tag=a&tag=b&lang=zh',body:'QA 草稿',team:'orders',auth:'Bearer test-1'},
  ];
  assert.deepEqual(hits,expectedHits);assert.deepEqual(await saved(),before);
  await app.close();app=undefined;await launch();await button('接口').click();await tab(copyTitle).click();
  assert.equal(await env().inputValue(),qa);assert.equal(await body().inputValue(),'QA 草稿');assert.equal(await idField().inputValue(),'75');
  await button('预览请求').click();await page.getByRole('dialog').getByText('X-Team',{exact:true}).waitFor();await button('返回编辑').click();
  await button('保存请求').click();assert.equal(await page.getByRole('dialog').getByLabel('保存到文件夹').inputValue(),before[0].folderId);
  await button('取消').click();assert.deepEqual(await saved(),before);assert.deepEqual(hits,expectedHits);
  // The main scenario is complete. Check that deleting the source folder leaves this draft usable.
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'删除文件夹…'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'删除文件夹',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});assert.deepEqual(await saved(),[]);
  await button('预览请求').click();
  await page.getByRole('dialog').getByRole('rowheader',{name:'X-Team',exact:true}).waitFor();
  await page.getByRole('dialog').getByRole('cell',{name:'orders',exact:true}).waitFor();await button('返回编辑').click();
  await button('关闭 '+copyTitle).click();await button('继续编辑').click();assert.equal(await body().inputValue(),'QA 草稿');
  assert.deepEqual(hits,expectedHits);
  console.log('PASS: LOCAL 42 and QA 75 once each; original draft 73 and original response retained, duplicate isolated; template and paused rows retained, inherited folder policy and drafts restored.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
