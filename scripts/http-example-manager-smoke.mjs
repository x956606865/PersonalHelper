import {exampleList,selectExample,selectedExample,requestMenu,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-example-manager-'));
const shots=path.resolve('docs/plans/assets/http-example-manager');
const hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end('unexpected request');});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const pick=name=>selectExample(page,name);
const saved=()=>page.evaluate(async()=>(await window.reiPanel.http.list())[0]);
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function shot(name){
  await page.mouse.move(4,8);await dialog().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  const url='http://127.0.0.1:'+server.address().port+'/orders';
  const cases=[['成功','ok',200,'OK'],['失败','insufficient',409,'Conflict'],['旧版','legacy',410,'Gone']];
  const request=mode=>({method:'POST',url:url+'?mode='+mode,header:[{key:'Content-Type',value:'application/json'}],
    body:{mode:'raw',raw:JSON.stringify({mode})}});
  const collection={info:{name:'库存',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:[{
    name:'订单校验',request:request('default'),response:cases.map(([name,mode,code,status])=>({
      name,code,status,originalRequest:request(mode),header:[{key:'X-Result',value:mode}],body:JSON.stringify({result:mode})}))}]};
  await launch();await button('导入请求').click();
  await field('接口文件').setInputFiles({name:'orders.postman_collection.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(collection))});
  await dialog().getByText('· 3 个示例',{exact:false}).waitFor();
  await button('导入 1 条请求').click();await button('POST 订单校验').click();
  const original=await saved();assert.equal(original.examples.length,3);
  await pick('失败');await field('请求体').fill('{"unsaved":true}');
  await requestMenu(page,'管理示例');await button('重命名 失败').click();
  await field('示例名称').fill('成功');await button('保存名称').click();
  await dialog().getByText('此接口中已有同名示例。').waitFor();
  await field('示例名称').fill('库存不足');await button('保存名称').click();
  await button('重命名 库存不足').waitFor();await shot('manager');
  await button('删除 旧版').click();await button('取消').click();
  await button('删除 旧版').click();await shot('delete');await button('删除示例').click();
  await button('删除 旧版').waitFor({state:'hidden'});await button('关闭').click();
  assert.equal(await selectedExample(page),'库存不足');
  assert.equal(await field('请求体').inputValue(),'{"unsaved":true}');
  const expected={...original,examples:[original.examples[0],{...original.examples[1],name:'库存不足'}]};
  assert.deepEqual(await saved(),expected);assert.deepEqual(hits,[]);
  await app.close();app=undefined;await launch();await page.getByRole('tab',{name:'订单校验'}).click();
  assert.deepEqual(await saved(),expected);
  assert.deepEqual(await (await exampleList(page)).locator('button.http-item').allTextContents(),['成功','库存不足']);
  for(const [name,mode,status] of [['成功','ok','200 OK'],['库存不足','insufficient','409 Conflict']]){
    await pick(name);assert.equal(await field('请求 URL').inputValue(),url+'?mode='+mode);
    assert.equal(await field('请求体').inputValue(),JSON.stringify({mode}));
    await viewExampleResponse(page);await dialog().getByText(status,{exact:true}).waitFor();
    assert.equal(await dialog().locator('pre').innerText(),JSON.stringify({result:mode}));
    await dialog().getByText('响应头',{exact:true}).click();await dialog().getByRole('cell',{name:mode,exact:true}).waitFor();
    if(mode==='insufficient')await shot('response');
    await button('关闭').click();
  }
  await field('请求体').fill('{"unsaved":2}');await requestMenu(page,'管理示例');await button('删除 库存不足').click();
  await button('删除示例').click();await button('重命名 成功').waitFor();await button('关闭').click();
  assert.equal(await selectedExample(page),'接口默认值');assert.equal(await field('请求体').inputValue(),'{"unsaved":2}');
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,0);
  assert.deepEqual(hits,[]);console.log('PASS: imported 3 Postman examples, renamed and removed by ID, unaffected drafts, reopened 2 original requests/responses, server hits 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
