import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-import-'));
const shots=path.resolve('docs/plans/assets/http-import');
let document='',documentReads=0,app,page;
const calls=[];
const server=createServer((req,res)=>{
  if(req.url==='/docs/openapi.yaml'){
    documentReads++;res.setHeader('Content-Type','application/yaml');res.end(document);return;
  }
  calls.push({url:req.url,team:req.headers['x-team'],method:req.method});
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({orderId:42}));
});
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const list=()=>page.evaluate(()=>window.reiPanel.http.list());
const open=()=>button('导入请求').click();
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function paste(text){
  await open();await dialog().getByLabel('导入内容').fill(text);await button('预览').click();
}
async function confirm(count){
  await button('导入 '+count+' 条请求').click();await dialog().waitFor({state:'hidden'});
}
async function shot(name){await page.mouse.move(10,20);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const host=server.address(),base='http://127.0.0.1:'+host.port;
  document=`openapi: 3.0.3
info: {title: 业务接口, version: '1'}
servers: [{url: '/'}]
components:
  parameters:
    Order: {in: path, name: orderId, required: true, schema: {type: integer}, example: 42}
paths:
  /orders/{orderId}:
    get:
      summary: 查询订单详情
      tags: [订单]
      parameters:
        - {$ref: '#/components/parameters/Order'}
        - {in: query, name: view, example: full}
        - {in: header, name: X-Team, example: qa}
  /orders/archive:
    post: {summary: 归档订单, tags: [订单]}
  /inventory:
    post:
      summary: 登记库存
      tags: [库存]
      requestBody:
        content:
          application/json:
            example: {name: 中文商品, quantity: 2}
`;
  await launch();
  await button('新建文件夹').click();await dialog().getByLabel('文件夹名称').fill('业务接口');
  await button('创建').click();await dialog().waitFor({state:'hidden'});
  await paste('{"unexpected":true}');await dialog().getByText(/未识别接口格式/).waitFor();
  await button('取消').click();assert.equal((await list()).length,0);
  await open();await button('文档 URL').click();await dialog().getByLabel('文档地址').fill(base+'/docs/openapi.yaml');
  assert.equal(documentReads,0);
  await button('读取并预览').click();await dialog().getByText('OpenAPI 3.0.3',{exact:true}).waitFor();
  await dialog().getByLabel('导入到文件夹').selectOption({label:'业务接口'});
  await dialog().getByRole('checkbox',{name:'归档订单'}).uncheck();
  assert.equal(documentReads,1);assert.equal((await list()).length,0);assert.equal(calls.length,0);
  await shot('preview');await confirm(2);
  const primary=await list();
  assert.equal(primary.length,2);
  const order=primary.find(r=>r.name==='查询订单详情'),stock=primary.find(r=>r.name==='登记库存');
  assert.equal(order.request.url,base+'/orders/{orderId}?view=full');
  assert.deepEqual(order.request.pathParams,[['orderId','42']]);
  assert.deepEqual(order.request.headers,[['X-Team','qa']]);
  assert.deepEqual(JSON.parse(stock.request.body),{name:'中文商品',quantity:2});
  const folders=await page.evaluate(()=>window.reiPanel.http.listFolders());
  for(const [entry,group] of [[order,'订单'],[stock,'库存']]){
    const folder=folders.find(f=>f.id===entry.folderId);
    assert.equal(folder.name,group);assert.equal(folders.find(f=>f.id===folder.parentId).name,'业务接口');
  }

  const cases=[
    {format:'Swagger 2.0',name:'Swagger 查询',source:{swagger:'2.0',schemes:['http'],host:'127.0.0.1:'+host.port,basePath:'/v2',paths:{'/status':{get:{summary:'Swagger 查询'}}}},url:base+'/v2/status'},
    {format:'Postman Collection',name:'Postman 详情',source:{info:{name:'集合'},item:[{name:'外层',item:[{name:'内层',item:[{name:'Postman 详情',request:{method:'POST',url:{raw:base+'/items/:id',variable:[{key:'id',value:'88'}]},body:{mode:'raw',raw:'{"note":"样例"}'}}}]}]}]},url:base+'/items/{id}',verify:(r,groups)=>{assert.deepEqual(r.pathParams,[['id','88']]);assert.deepEqual(groups,['外层','内层']);assert.equal(r.body,'{"note":"样例"}');}},
    {format:'Apifox',name:'Apifox 新建',source:{apiCollection:[{name:'商品',items:[{api:{name:'Apifox 新建',path:'/products',method:'post',requestBody:{type:'json',example:{sku:7}}}}]}]},url:'{{baseUrl}}/products',verify:r=>assert.deepEqual(JSON.parse(r.body),{sku:7})},
    {format:'Insomnia',name:'Insomnia v4',source:{_type:'export',resources:[{_type:'request_group',_id:'g',name:'监控'},{_type:'request',parentId:'g',name:'Insomnia v4',method:'GET',url:'{{ _.baseUrl }}/health'}]},url:'{{baseUrl}}/health'},
    {format:'Insomnia',name:'Insomnia v5',source:'type: collection.insomnia.rest/5.0\ncollection:\n  - name: 健康检查\n    children:\n      - name: Insomnia v5\n        method: GET\n        url: '+base+'/ping',url:base+'/ping'},
    {format:'HAR',name:'/captured',source:{log:{entries:[{request:{method:'GET',url:base+'/captured',headers:[{name:'X-Trace',value:'123'}]},response:{content:{text:'NOT_IMPORTED_RESPONSE'}}}]}},url:base+'/captured',verify:r=>assert.deepEqual(r.headers,[['X-Trace','123']])},
    {format:'YApi',name:'YApi 服务',source:[{name:'服务',list:[{title:'YApi 服务',method:'GET',path:'/services',req_query:[{name:'view',example:'full'}]}]}],url:'{{baseUrl}}/services?view=full'},
    {format:'HTTP 文件',name:'检查状态',source:'@base = '+base+'\n### 检查状态\nGET {{base}}/status HTTP/1.1\nX-Scope: test\n\n### 上报状态\nPOST {{base}}/report\nContent-Type: application/json\n\n{"ok":true}',url:base+'/status',count:2},
    {format:'cURL',name:'GET '+base+'/curl',source:'curl '+base+'/curl',url:base+'/curl'},
  ];
  for(const [index,item] of cases.entries()){
    const text=typeof item.source==='string'?item.source:JSON.stringify(item.source);
    const before=await list();
    if(index===0){
      await open();await dialog().getByLabel('接口文件').setInputFiles({name:'swagger.json',mimeType:'application/json',buffer:Buffer.from(text)});
    }else await paste(text);
    await dialog().getByText(item.format,{exact:true}).waitFor();
    assert.equal((await list()).length,before.length);
    await confirm(item.count??1);
    const after=await list(),entry=after.find(row=>row.name===item.name);
    assert.equal(after.length,before.length+(item.count??1));assert.equal(entry.request.url,item.url);
    const all=await page.evaluate(()=>window.reiPanel.http.listFolders()),groups=[];
    for(let folder=all.find(f=>f.id===entry.folderId);folder;folder=all.find(f=>f.id===folder.parentId))groups.unshift(folder.name);
    item.verify?.(entry.request,groups);
  }
  assert.equal(JSON.stringify(await list()).includes('NOT_IMPORTED_RESPONSE'),false);
  const beforeClose=await list();assert.equal(calls.length,0);
  await app.close();app=undefined;await launch();
  assert.deepEqual(await list(),beforeClose);assert.equal(calls.length,0);
  const library=page.getByRole('complementary',{name:'已保存请求'});
  await library.getByRole('searchbox').fill('查询订单详情');await library.locator('button.http-item').click();
  assert.equal(await page.getByRole('textbox',{name:'路径参数 orderId',exact:true}).inputValue(),'42');
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(calls,[{url:'/orders/42?view=full',team:'qa',method:'GET'}]);assert.equal(documentReads,1);
  await shot('sent');
  console.log(JSON.stringify({sourceCases:1+cases.length,saved:beforeClose.length,documentReads,businessBeforeSend:0,calls}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
