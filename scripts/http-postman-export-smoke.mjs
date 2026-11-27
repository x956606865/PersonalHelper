import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import {selectExample,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-postman-folder-'));
const shots=path.resolve('docs/plans/assets/http-postman-export');
const filename='订单.postman_collection.json',file=path.join(root,filename);
const sourceToken=randomUUID(),freshToken=randomUUID(),hits=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const authorized=req.headers.authorization==='Bearer '+freshToken;
  hits.push({authorized,url:req.url,method:req.method,body:Buffer.concat(chunks).toString(),team:req.headers['x-team']});
  res.writeHead(authorized?200:401,{'Content-Type':'application/json'});
  res.end(JSON.stringify({received:hits.length,source:'本地接口'}));
});
let app,page;
const field=name=>page.getByLabel(name,{exact:true});
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const menu=()=>page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'});
async function launch(profile){
  await mkdir(path.join(root,profile));
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,profile),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function shot(name,locator=page.locator('.http-layout')){
  await page.mouse.move(3,15);await locator.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
const archived=JSON.stringify({status:'completed',note:'订单已完成',token:'{{orderToken}}'},null,2);
const completedBody='{\n  "status": "completed",\n  "note": "已完成，待归档"\n}';
const pendingBody='{"status":"pending","note":"待付款"}';
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch('source');
  await page.evaluate(async ({base,sourceToken,pendingBody,completedBody})=>{
    const http=window.reiPanel.http;
    await http.saveEnvironment({id:crypto.randomUUID(),name:'来源环境',variables:[
      {key:'baseUrl',value:base,secret:false},{key:'orderToken',value:sourceToken,secret:true}]});
    const business=await http.createFolder(null,'业务');
    await http.updateFolder(business.id,{auth:{kind:'bearer',variable:'orderToken'}});
    const orders=await http.createFolder(business.id,'订单'),queries=await http.createFolder(orders.id,'查询');
    await http.createFolder(orders.id,'归档');
    const stock=await http.createFolder(business.id,'库存');
    for(const [folderId,name,route] of [[orders.id,'订单状态','/status'],[stock.id,'库存概览','/stock']]){
      await http.save({id:crypto.randomUUID(),folderId,name,request:{method:'GET',url:'{{baseUrl}}'+route,headers:[],body:''}});
    }
    const contentType='application/json';
    await http.save({id:crypto.randomUUID(),folderId:queries.id,name:'订单列表',
      request:{method:'POST',url:'{{baseUrl}}/orders/{account}?status=all',pathParams:[['account','default']],
        headers:[['Content-Type',contentType],['X-Team','orders']],body:'{"status":"all"}'},
      paused:{headers:[{index:1,pair:['X-Inactive','later']}],query:[{index:0,pair:['debug','off']}]},
      examples:[{id:crypto.randomUUID(),name:'待付款',query:'status=pending',pathParams:[['account','17']],body:pendingBody,contentType},
        {id:crypto.randomUUID(),name:'已完成',query:'status=completed&tag=one&tag=two',pathParams:[['account','42']],body:completedBody,
          headerOverrides:[['X-Team','archive']],contentType,response:{status:202,statusText:'Accepted',
            headers:[['X-Source','archive']],body:JSON.stringify({status:'completed',note:'订单已完成',token:sourceToken},null,2)}}]});
  },{base,sourceToken,pendingBody,completedBody});
  await button('接口').click();
  const folderMenu=()=>button('管理文件夹 业务 / 订单').click();
  await folderMenu();await chooseDestination(app,'',filename);await menu().click();
  await assert.rejects(stat(file),{code:'ENOENT'});
  await folderMenu();await menu().focus();await shot('folder-menu');
  await chooseDestination(app,file,filename);await menu().click();await page.getByText('已导出 2 条 HTTP 请求',{exact:true}).waitFor();
  const raw=await readFile(file,'utf8'),collection=JSON.parse(raw);
  assert.ok(!raw.includes(sourceToken) && !raw.includes(base));
  assert.equal(collection.info.schema,'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  assert.deepEqual(collection.item.map(f=>f.name),['业务']);
  const business=collection.item[0];assert.deepEqual(business.item.map(f=>f.name),['订单']);
  assert.deepEqual(business.auth.bearer,[{key:'token',value:'{{orderToken}}',type:'string'}]);
  const orders=business.item[0];assert.deepEqual(orders.item.map(f=>f.name).sort(),['归档','查询','订单状态'].sort());
  assert.deepEqual(orders.item.find(f=>f.name==='归档').item,[]);
  const item=orders.item.find(f=>f.name==='查询').item[0];
  assert.equal(item.name,'订单列表');assert.equal(item.request.url.raw,'{{baseUrl}}/orders/:account?status=all');
  assert.deepEqual(item.request.url.query[0],{key:'debug',value:'off',disabled:true});
  assert.deepEqual(item.response.map(r=>r.name),['待付款','已完成']);
  assert.equal('body' in item.response[0],false);assert.equal(item.response[1].body,archived);
  for(const [i,sample] of item.response.entries()){
    assert.equal(sample.originalRequest.body.raw,[pendingBody,completedBody][i]);
    assert.equal(sample.originalRequest.url.variable[0].value,['17','42'][i]);
  }
  assert.equal(hits.length,0);await app.close();app=undefined;
  await launch('fresh');
  const initial=await page.evaluate(async()=>{
    const http=window.reiPanel.http;return [(await http.list()).length,(await http.listFolders()).length,(await http.listEnvironments()).length,(await http.history({page:0})).items.length];
  });
  assert.deepEqual(initial,[0,0,0,0]);await button('接口').click();await button('导入').click();
  await field('导入文件').setInputFiles(file);await dialog().getByText('· 2 个示例',{exact:false}).waitFor();
  await shot('import-preview',dialog());await button('导入 2 条请求').click();await dialog().waitFor({state:'hidden'});
  const {folders,entries}=await page.evaluate(async()=>({folders:await window.reiPanel.http.listFolders(),entries:await window.reiPanel.http.list()}));
  function folderPath(id){const f=folders.find(f=>f.id===id);return f.parentId?folderPath(f.parentId)+' / '+f.name:f.name;}
  assert.deepEqual(folders.map(f=>folderPath(f.id)).sort(),['业务','业务 / 订单','业务 / 订单 / 查询','业务 / 订单 / 归档'].sort());
  assert.deepEqual(entries.map(e=>e.name).sort(),['订单状态','订单列表'].sort());
  const entry=entries.find(e=>e.name==='订单列表');
  assert.equal(folderPath(entry.folderId),'业务 / 订单 / 查询');
  assert.deepEqual(folders.find(f=>f.name==='业务').auth,{kind:'bearer',variable:'orderToken'});
  assert.equal(entry.request.body,'{"status":"all"}');assert.deepEqual(entry.paused.headers[0].pair,['X-Inactive','later']);
  assert.deepEqual(entry.paused.query[0].pair,['debug','off']);assert.equal(entry.examples[0].response,undefined);
  assert.deepEqual(entry.examples[1].response,{status:202,statusText:'Accepted',headers:[['X-Source','archive']],body:archived});
  await button('POST 订单列表').click();
  for(const [name,account,body] of [['待付款','17',pendingBody],['已完成','42',completedBody]]){
    await selectExample(page,name);assert.equal(await field('路径参数 account').inputValue(),account);
    assert.equal(await field('请求体').inputValue(),body);
  }
  await viewExampleResponse(page);await dialog().getByText(archived,{exact:true}).waitFor();
  await dialog().getByText('响应头',{exact:true}).click();
  await dialog().getByText('archive',{exact:true}).waitFor();await shot('static-response',dialog());await dialog().getByRole('button',{name:'关闭'}).click();
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,0);
  assert.equal(hits.length,0);
  await newEnvironment(page);
  await field('环境名称').fill('本地验收');await field('变量值 1').fill(base);await field('变量名 2').fill('orderToken');
  await field('变量值 2').fill(freshToken);await saveAndSelectEnvironment(page);await dialog().waitFor({state:'hidden'});
  assert.equal(hits.length,0);await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[{authorized:true,method:'POST',url:'/orders/42?status=completed&tag=one&tag=two',body:completedBody,team:'archive'}]);
  await shot('sent',page.getByRole('region',{name:'响应',exact:true}));
  await copyFile(file,path.join(shots,'orders.postman_collection.json'));
  console.log('PASS · 业务 / 订单 · 2 requests, 2 examples, 1 archived response, 1 empty folder; source Token absent; fresh Token verified. Server hits: export 0, import 0, preview 0, send 1.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
