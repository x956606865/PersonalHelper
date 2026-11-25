import {selectExample,selectedExample,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-save-response-example-'));
const shots=path.resolve('docs/plans/assets/http-save-response-example');
const envId=randomUUID(),token=randomUUID(),session=randomUUID();
const headers=[['Content-Type','application/json'],['X-Team','orders']];
const savedBody='{"quantity": 5}';
const body=(n)=>JSON.stringify({quantity:n,token:'{{orderToken}}'},null,2);
const hits=[];
const server=createServer(async(req,res)=>{
  const parts=[];for await(const part of req)parts.push(part);
  const sent=JSON.parse(Buffer.concat(parts).toString());
  hits.push({method:req.method,url:req.url,quantity:sent.quantity,bodyToken:sent.token===token,
    auth:req.headers.authorization==='Bearer '+token,team:req.headers['x-team']});
  res.writeHead(422,{'Content-Type':'application/json','X-Order-Error':'quantity','Set-Cookie':'sid='+session+'; HttpOnly'});
  res.end(JSON.stringify({error:'数量必须大于零',quantity:sent.quantity,token:sent.token,sessionEcho:session},null,2));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const response=()=>page.getByRole('region',{name:'响应',exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function shot(name,area){
  await page.mouse.move(4,15);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  await page.evaluate(async({envId,base,token,headers,savedBody})=>{
    const http=window.reiPanel.http,folder=await http.createFolder(null,'订单');
    await http.updateFolder(folder.id,{auth:{kind:'bearer',variable:'orderToken'}});
    await http.saveEnvironment({id:envId,name:'订单 QA',variables:[{key:'baseUrl',value:base,secret:false},{key:'orderToken',value:token,secret:true},{key:'checkoutSource',value:'checkout',secret:false}]});
    await http.save({id:crypto.randomUUID(),folderId:folder.id,name:'创建订单',
      request:{method:'POST',url:'{{baseUrl}}/orders?source=default',headers,body:savedBody}});
  },{envId,base,token,headers,savedBody});
  await button('接口').click();await button('POST 创建订单').click();await field('当前环境').selectOption(envId);
  const sentUrl='{{baseUrl}}/orders?source=checkout&tag=one&tag=two';
  await field('请求 URL').fill(sentUrl.replace('source=checkout','source={{checkoutSource}}'));await field('请求体').fill(body(0));
  await button('请求头').click();await field('请求头值 2').fill('checkout');await button('请求体').click();
  await button('发送').click();await response().getByText('422 Unprocessable Entity',{exact:true}).waitFor();
  assert.deepEqual(hits,[{method:'POST',url:'/orders?source=checkout&tag=one&tag=two',quantity:0,bodyToken:true,auth:true,team:'checkout'}]);
  await field('请求体').fill(body(1));const editedUrl='{{baseUrl}}/orders?source=edited';await field('请求 URL').fill(editedUrl);
  await response().getByRole('button',{name:'响应头',exact:true}).click();await shot('response-action',response());
  await response().getByRole('button',{name:'保存为示例'}).click();await field('示例名称').fill('取消保存');await dialog().getByRole('button',{name:'取消'}).click();
  assert.equal((await page.evaluate(()=>window.reiPanel.http.list()))[0].examples?.length??0,0);
  await response().getByRole('button',{name:'保存为示例'}).click();await field('示例名称').fill('数量无效');
  await button('保存示例').click();await dialog().waitFor({state:'hidden'});
  assert.equal(await field('请求体').inputValue(),body(1));assert.equal(await field('请求 URL').inputValue(),editedUrl);
  assert.equal(await selectedExample(page),'接口默认值');
  await app.close();app=undefined;await launch();await button('接口').click();
  assert.equal(await field('请求体').inputValue(),body(1));assert.equal(await field('请求 URL').inputValue(),editedUrl);
  assert.equal(await selectedExample(page),'接口默认值');
  const [entry]=await page.evaluate(()=>window.reiPanel.http.list());
  assert.equal(entry.request.body,savedBody);assert.equal(entry.examples.length,1);
  const [example]=entry.examples;
  assert.equal(example.name,'数量无效');assert.equal(example.body,body(0));
  assert.deepEqual(example.source.auth,{kind:'bearer',variable:'orderToken'});
  assert.deepEqual(JSON.parse(example.response.body),{error:'数量必须大于零',quantity:0,token:'{{orderToken}}',sessionEcho:'••••'});
  const storage=path.join(profile,'http-requests'),file=(await readdir(storage)).find(f=>f.endsWith('.json'));
  const disk=await readFile(path.join(storage,file),'utf8');assert.ok(!disk.includes(token) && !disk.includes(session));
  await selectExample(page,'数量无效');
  assert.equal(await field('请求体').inputValue(),body(0));assert.equal(await field('请求 URL').inputValue(),sentUrl);
  await button('请求头').click();assert.equal(await field('请求头值 2').inputValue(),'checkout');
  await viewExampleResponse(page);await dialog().getByText('422 Unprocessable Entity',{exact:true}).waitFor();
  assert.equal(await dialog().locator('pre').textContent(),example.response.body);
  await shot('archived-response',dialog());await dialog().getByText('响应头',{exact:true}).click();
  await dialog().getByText('x-order-error',{exact:true}).waitFor();await dialog().getByText('quantity',{exact:true}).waitFor();
  await dialog().getByRole('button',{name:'关闭'}).click();
  const filePath=path.join(profile,'订单.postman_collection.json');
  await chooseDestination(app,filePath,'订单.postman_collection.json');
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  const json=await readFile(filePath,'utf8');assert.ok(!json.includes(token) && !json.includes(session));
  const [archived]=JSON.parse(json).item[0].item[0].response;
  assert.equal(archived.originalRequest.body.raw,body(0));assert.equal(archived.body,example.response.body);
  await button('导入请求').click();await field('接口文件').setInputFiles(filePath);
  await button('导入 1 条请求').click();await dialog().waitFor({state:'hidden'});
  const imported=await page.evaluate(async id=>(await window.reiPanel.http.list()).find(item=>item.id!==id),entry.id);
  assert.deepEqual(imported.examples[0].response,example.response);assert.equal(imported.examples[0].body,body(0));
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,1);assert.equal(hits.length,1);
  console.log('PASS · 422 · sent quantity=0, restored draft=1 and default=5; named example, query order, headers, Token references and cookie masking verified on disk. Server hits=1, history=1.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
