import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-openapi-body-'));
const shots=path.resolve('docs/plans/assets/http-openapi-body');
const file=path.join(root,'orders.json');
const hits=[];
const server=createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  hits.push({method:req.method,url:req.url,type:req.headers['content-type'],body});
  res.writeHead(201,{'content-type':'application/json'});
  res.end(JSON.stringify({quantity:JSON.parse(body).items[0].quantity}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const preview=async()=>JSON.parse(await dialog().getByLabel('JSON 预览').innerText());
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function load(expected){
  await button('导入请求').click();await dialog().getByLabel('接口文件').setInputFiles(file);
  await dialog().getByText(expected,{exact:true}).waitFor();
  if(expected==='跳过')await button('取消').click();
  else await button('导入 1 条请求').click();
  await dialog().waitFor({state:'hidden'});
}
async function shot(name){
  await page.mouse.move(10,20);
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,name+'.png')});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const item={type:'object',required:['sku','quantity','id'],properties:{
    sku:{type:'string'},quantity:{type:'integer',default:1},id:{type:'integer',readOnly:true}}};
  const order={type:'object',required:['items'],properties:{items:{type:'array',items:{$ref:'#/components/schemas/Item'}},
    delivery:{type:'object',required:['speed'],properties:{speed:{type:'string',enum:['standard','express']}}}}};
  const spec={openapi:'3.0.3',info:{title:'订单',version:'1'},servers:[{url:'http://127.0.0.1:'+server.address().port}],
    components:{schemas:{Item:item,Order:order}},paths:{'/orders':{post:{summary:'创建订单',
      requestBody:{required:true,content:{'application/json':{schema:{$ref:'#/components/schemas/Order'}}}}}}}};
  await writeFile(file,JSON.stringify(spec));await launch();await load('新增');await button('POST 创建订单').click();
  await button('请求体').click();assert.equal(await body().inputValue(),'');
  const original='{ "note": "我的草稿" }';await body().fill(original);
  await button('生成草稿').click();assert.deepEqual(await preview(),{items:[{sku:'',quantity:1}]});
  assert.equal(await dialog().getByRole('checkbox',{name:'sku',exact:true}).isDisabled(),true);
  await page.keyboard.press('Escape');assert.equal(await body().inputValue(),original);
  await button('生成草稿').click();await button('替换当前正文').click();
  await button('撤销填入').click();assert.equal(await body().inputValue(),original);
  order.properties.delivery.properties.speed.enum.push('pickup');await writeFile(file,JSON.stringify(spec));
  await load('更新');assert.equal(await body().inputValue(),original);
  const closed=app.waitForEvent('close');await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;
  await launch();await load('跳过');assert.equal(await body().inputValue(),original);
  await body().fill('');await button('生成草稿').click();
  await dialog().getByRole('checkbox',{name:'delivery',exact:true}).check();
  await dialog().getByLabel('speed 枚举值').selectOption({label:'pickup'});
  const selected={items:[{sku:'',quantity:1}],delivery:{speed:'pickup'}};
  assert.deepEqual(await preview(),selected);assert.equal(hits.length,0);await shot('preview');
  await button('填入请求体').click();assert.deepEqual(JSON.parse(await body().inputValue()),selected);
  selected.items[0]={sku:'TS-42',quantity:3};
  const edited=JSON.stringify(selected,null,2);await body().fill(edited);assert.equal(hits.length,0);
  await button('发送').click();await page.getByText('201 Created',{exact:true}).waitFor();
  assert.deepEqual(hits,[{method:'POST',url:'/orders',type:'application/json',body:edited}]);
  await shot('sent');
  console.log('PASS: schema references, required and optional fields, readOnly omission, enum-only update, restart, cancel, undo, zero requests before send, one POST /orders with quantity 3.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
