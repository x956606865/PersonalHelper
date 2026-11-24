import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-openapi-params-'));
const file=path.join(root,'orders.json'),profile=path.join(root,'profile');
const shots=path.resolve('docs/plans/assets/http-openapi-parameters');
const hits=[];
const server=createServer((req,res)=>{
  hits.push({method:req.method,url:req.url,header:req.headers['x-project']});
  res.setHeader('content-type','application/json');res.end(JSON.stringify({region:new URL(req.url,'http://localhost').searchParams.get('region')}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const region=()=>page.getByLabel('参数值 1',{exact:true});
const list=()=>page.evaluate(()=>window.reiPanel.http.list());
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function quit(){
  const closed=app.waitForEvent('close');await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;app=undefined;
}
async function preview(){
  await button('导入请求').click();await dialog().getByLabel('接口文件').setInputFiles(file);
  await dialog().getByRole('checkbox',{name:'查订单'}).waitFor();
}
async function confirm(){await button('导入 1 条请求').click();await dialog().waitFor({state:'hidden'});}
async function definition(label){
  await button(label).click();
  const panel=page.getByRole('group',{name:label,exact:true});await panel.waitFor();return panel;
}
async function shot(name){
  await page.mouse.move(12,20);await page.locator('main.http-page:visible').screenshot({path:path.join(shots,name+'.png')});
}
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
  const schema={type:'string',enum:['east','west']};
  const document={openapi:'3.0.3',info:{title:'订单接口',version:'1'},servers:[{url:base}],
    components:{schemas:{Region:schema},parameters:{OrderId:{in:'path',name:'id',required:true,description:'订单编号',schema:{type:'integer',enum:[42,73]},example:42}}},
    paths:{'/orders/{id}':{parameters:[{$ref:'#/components/parameters/OrderId'},{in:'query',name:'region',description:'旧说明'}],
      get:{summary:'查订单',tags:['订单'],parameters:[{in:'query',name:'region',required:true,description:'订单所属区域',schema:{$ref:'#/components/schemas/Region'},example:'east'}]}}}};
  await writeFile(file,JSON.stringify(document));await launch();await preview();await confirm();await button('GET 查订单').click();
  const [initial]=await list();assert.equal(initial.parameters.length,2);
  const pathLabel='路径参数 id 的定义',queryLabel='查询参数 region 的定义';
  assert.equal(await button(pathLabel).innerText(),'必填');assert.equal(await button(queryLabel).innerText(),'必填');
  const pathPanel=await definition(pathLabel);
  await pathPanel.getByText('integer',{exact:true}).waitFor();await pathPanel.getByText('订单编号',{exact:true}).waitFor();
  await pathPanel.getByRole('button',{name:'73',exact:true}).click();
  assert.equal(await page.getByLabel('路径参数 id',{exact:true}).inputValue(),'73');
  await page.getByLabel('路径参数 id',{exact:true}).fill('42');
  let panel=await definition(queryLabel);
  assert.deepEqual(await panel.getByRole('button').allTextContents(),['east','west']);
  await panel.getByText('string',{exact:true}).waitFor();await panel.getByText('订单所属区域',{exact:true}).waitFor();
  await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
  await button('请求头').click();await button('添加请求头').click();await page.getByLabel('请求头名称 1').fill('X-Project');await page.getByLabel('请求头值 1').fill('orders');
  await button('保存请求').click();await dialog().getByRole('button',{name:'保存',exact:true}).click();await dialog().waitFor({state:'hidden'});
  await button('查询参数').click();await region().fill('outside-enum');assert.equal(await button('发送').isEnabled(),true);
  // The v2 file differs only by one enum value, even its version and example stay the same.
  schema.enum.push('north');await writeFile(file,JSON.stringify(document));await preview();
  await dialog().getByText('更新',{exact:true}).waitFor();await confirm();
  const [updated]=await list();assert.equal(updated.id,initial.id);assert.deepEqual(updated.request.headers,[['X-Project','orders']]);
  assert.equal(new URL(updated.request.url).searchParams.get('region'),'east');
  assert.equal(await region().inputValue(),'outside-enum');
  await quit();await launch();await preview();await dialog().getByText('跳过',{exact:true}).waitFor();await button('取消').click();
  assert.equal(await region().inputValue(),'outside-enum');
  panel=await definition(queryLabel);assert.deepEqual(await panel.getByRole('button').allTextContents(),['east','west','north']);
  await shot('enum-definition');await panel.getByRole('button',{name:'north',exact:true}).click();
  assert.equal(await region().inputValue(),'north');assert.deepEqual(hits,[]);
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();await shot('sent');
  assert.deepEqual(hits,[{method:'GET',url:'/orders/42?region=north',header:'orders'}]);
  // An entry saved before parameter definitions existed has the same source fingerprint.
  await page.evaluate(async()=>{
    const client=window.reiPanel.http;
    const [{parameters,...legacy}]=await client.list();await client.save(legacy);
  });
  await quit();await launch();assert.equal(await button(queryLabel).count(),0);
  await preview();await dialog().getByText('更新',{exact:true}).waitFor();await confirm();
  const [backfilled]=await list();assert.equal(backfilled.id,updated.id);
  assert.deepEqual(backfilled.request,updated.request);assert.deepEqual(backfilled.parameters,updated.parameters);
  assert.equal(await region().inputValue(),'north');
  await preview();await dialog().getByText('跳过',{exact:true}).waitFor();await button('取消').click();
  assert.equal(hits.length,1);
  console.log('PASS: path/query metadata, references, overrides, integer and string enums, manual input, enum-only reimport, saved header and unsent draft preserved; zero requests before send and one GET /orders/42?region=north after.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
