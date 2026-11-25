import {selectExample,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-openapi-update-'));
const file=path.join(root,'orders.json'),other=path.join(root,'other','orders.json');
const shots=path.resolve('docs/plans/assets/http-openapi-update');
const hits=[];
let base,app,page,documentReads=0;
const server=createServer((req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url==='/docs'){documentReads++;res.end(JSON.stringify(doc(2)));return;}
  hits.push(req.url);res.end('{"order":42,"source":"本机"}');
});
function doc(v){
  const read={summary:'查详情',tags:['订单'],parameters:[{in:'path',name:'id',example:42}],
    responses:{200:{content:{'application/json':{examples:{good:{summary:'文档示例',value:{version:v}}}}}}}};
  if(v===2)read.parameters.push({in:'query',name:'region',example:'east'});
  const get=summary=>({get:{summary,tags:['订单']}});
  return {openapi:'3.0.3',info:{title:'订单 API',version:String(v)},servers:[{url:base}],paths:{
    '/orders/{id}':{get:read},'/health':get('检查状态'),
    '/search':{get:{summary:'搜索',tags:['订单'],parameters:[{in:'query',name:'q',example:'v'+v}]}},
    ...(v===1?{'/old':get('旧接口')}:{'/orders/{id}/cancel':{post:{summary:'取消订单',tags:['订单']}}})}};
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const check=name=>dialog().getByRole('checkbox',{name,exact:true});
const status=async name=>check(name).locator('..').locator('.http-import-action').innerText();
const list=()=>page.evaluate(()=>window.reiPanel.http.list());
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function quit(){
  const closed=app.waitForEvent('close');await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;app=undefined;
}
async function preview(filePath=file){
  await button('导入请求').click();await dialog().getByLabel('接口文件').setInputFiles(filePath);
  await check('查详情').waitFor();
}
async function online(){
  await button('导入请求').click();await button('文档 URL').click();await dialog().getByLabel('文档地址').fill(base+'/docs');
  await button('读取并预览').click();await check('查详情').waitFor();
}
async function confirm(n){
  await button('导入 '+n+' 条请求').click();await dialog().waitFor({state:'hidden'});
}
try{
  await mkdir(shots,{recursive:true});await mkdir(path.dirname(other));
  server.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
  await writeFile(file,JSON.stringify(doc(1)));await launch();
  await button('新建文件夹').click();await dialog().getByLabel('文件夹名称').fill('业务接口');await button('创建').click();
  await preview();await dialog().getByLabel('导入到文件夹').selectOption({label:'业务接口'});await confirm(4);
  const first=await list(),old=first.find(r=>r.name==='查详情');
  assert.equal(await list().then(rows=>rows.length),4);
  await button('GET 查详情').click();await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  await button('保存为示例').click();await dialog().getByLabel('示例名称').fill('手动 · 本机订单');await button('保存示例').click();
  await dialog().waitFor({state:'hidden'});
  const manual=(await list()).find(r=>r.id===old.id).examples.find(e=>e.name==='手动 · 本机订单');
  await button('GET 搜索').click();await page.getByLabel('请求 URL').fill(base+'/search?q=my-draft');
  await quit();await launch();await writeFile(file,JSON.stringify(doc(2)));await preview();
  assert.deepEqual(await Promise.all(['查详情','检查状态','搜索','取消订单'].map(status)),['更新','跳过','更新','新增']);
  await check('取消订单').uncheck();assert.equal(await status('取消订单'),'跳过');
  await button('取消').click();assert.equal((await list()).find(r=>r.id===old.id).request.url,old.request.url);
  await preview();await page.mouse.move(10,20);await dialog().screenshot({path:path.join(shots,'preview.png')});
  assert.equal(await dialog().getByLabel('导入到文件夹').locator('option:checked').innerText(),'业务接口');
  await check('搜索').uncheck();await confirm(2);
  assert.equal((await list()).find(r=>r.name==='搜索').request.url,base+'/search?q=v1');
  await preview();assert.equal(await status('搜索'),'更新');assert.equal(await status('取消订单'),'跳过');await confirm(1);
  const after=await list();
  assert.equal(after.length,5);assert.equal(after.filter(r=>r.name==='查详情').length,1);
  assert.equal(after.filter(r=>r.name==='取消订单').length,1);
  assert.equal(after.find(r=>r.name==='取消订单').folderId,old.folderId);
  const updated=after.find(r=>r.id===old.id);
  assert.equal(updated.request.url,base+'/orders/{id}?region=east');
  assert.equal(after.find(r=>r.name==='旧接口').id,first.find(r=>r.name==='旧接口').id);
  assert.deepEqual(updated.examples.find(e=>e.name===manual.name),manual);
  const imported=updated.examples.find(e=>e.name==='文档示例');
  assert.equal(imported.id,old.examples[0].id);assert.equal(JSON.parse(imported.response.body).version,2);
  assert.equal(await page.getByLabel('请求 URL').inputValue(),base+'/search?q=my-draft');
  await button('GET 查详情').click();assert.equal(await page.getByLabel('参数名称 1').inputValue(),'region');
  await button('历史').click();const rows=dialog().locator('.http-history-row');await rows.first().waitFor();assert.equal(await rows.count(),1);
  await rows.first().click();await dialog().getByText(/"source":"本机"/).waitFor();await button('关闭').first().click();
  await selectExample(page,manual.name);await viewExampleResponse(page);
  await dialog().getByText(/"source":"本机"/).waitFor();await dialog().screenshot({path:path.join(shots,'manual-example.png')});
  await button('关闭').first().click();await preview();assert.equal(await button('导入 0 条请求').isDisabled(),true);
  assert.equal(await status('查详情'),'跳过');await button('取消').click();
  await writeFile(other,JSON.stringify(doc(2)));await preview(other);assert.equal(await status('查详情'),'新增');await button('取消').click();
  await button('导入请求').click();await dialog().getByLabel('导入内容').fill(JSON.stringify(doc(2)));await button('预览').click();
  await check('查详情').waitFor();assert.equal(await status('查详情'),'新增');
  await dialog().getByLabel('来源文档').selectOption(updated.openApi.documentId);assert.equal(await status('查详情'),'跳过');await button('取消').click();

  const projectId=randomUUID(),legacyId=randomUUID();
  await page.evaluate(async({id,legacyId,base})=>{
    const p=await window.reiPanel.projects.create({id,name:'另一个项目',category:'software'});if(!p.ok)throw Error(p.error.message);
    await window.reiPanel.httpForProject(id).save({id:legacyId,name:'旧版详情',request:{method:'GET',url:base+'/orders/{id}',headers:[],body:''}});
  },{id:projectId,legacyId,base});
  await page.getByRole('combobox',{name:'接口所属项目'}).selectOption(projectId);await button('GET 旧版详情').waitFor();
  await preview();assert.equal(await status('查详情'),'新增');await button('取消').click();
  await online();assert.equal(await status('查详情'),'新增');
  await dialog().getByLabel('关联已有请求 · 查详情').selectOption(legacyId);
  assert.equal(await status('查详情'),'更新');await confirm(4);
  await online();assert.equal(await status('查详情'),'跳过');await button('取消').click();
  const separate=await page.evaluate(id=>window.reiPanel.httpForProject(id).list(),projectId);
  assert.equal(separate.length,4);assert.equal(separate.find(r=>r.name==='查详情').id,legacyId);
  assert.deepEqual(await list(),after);assert.deepEqual(hits,['/orders/42']);assert.equal(documentReads,2);
  console.log('PASS: file v1/v2 across restart, stable request and example IDs, manual sample, history, draft, unchanged/removed operations, file identity, pasted selection, URL reimport and explicit legacy link; business requests = 1.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{force:true,recursive:true});}
}
