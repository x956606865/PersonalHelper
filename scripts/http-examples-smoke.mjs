import {selectExample,requestMenu,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-examples-'));
const shots=path.resolve('docs/plans/assets/http-examples');
const hits=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const part of req)chunks.push(part);
  hits.push({url:req.url,body:Buffer.concat(chunks).toString(),team:req.headers['x-team']});
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({received:hits.length}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const field=name=>page.getByLabel(name,{exact:true});
const pick=name=>selectExample(page,name);
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function saveExample(name){
  await requestMenu(page,'保存为新示例');await field('示例名称').fill(name);await button('保存示例').click();await dialog().waitFor({state:'hidden'});
}
async function importFile(name,content,count){
  await button('导入请求').click();await field('接口文件').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(content))});
  await dialog().getByText('· '+count+' 个示例',{exact:false}).waitFor();
  await button('导入 1 条请求').click();await dialog().waitFor({state:'hidden'});
}
async function shot(name,target=page.locator('.http-layout')){
  await page.mouse.move(5,15);await target.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();await field('请求 URL').fill(base+'/orders?status=all&page=1');await button('保存请求').click();
  await field('请求名称').fill('订单列表');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await field('参数值 1').fill('pending');await saveExample('待付款');
  await field('参数值 1').fill('completed');await saveExample('已完成');
  const req=(stage,id)=>({method:'POST',url:base+'/import/'+id+'?stage='+stage,
    header:[{key:'Content-Type',value:'application/json'},{key:'X-Team',value:stage}],
    body:{mode:'raw',raw:JSON.stringify({stage})}});
  const invoice='Postman 发票';
  const collection={info:{name:'调试集合',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
    item:[{name:'财务',item:[{name:invoice,request:{...req('default',':id'),url:{raw:base+'/import/:id?stage=default',variable:[{key:'id',value:'1'}]}},
      response:['draft','issued'].map((stage,i)=>({name:i?'已开票':'草稿',originalRequest:req(stage,String(20+i)),code:200,status:'OK',
      header:[{key:'X-Source',value:'archive'}],body:JSON.stringify({archived:stage})}))}]}]};
  const apifox={apiCollection:[{name:'业务',items:[{api:{name:'Apifox 商品',method:'post',path:base+'/product',
    parameters:{query:[{name:'sku',example:'base'}]},requestBody:{type:'application/json',examples:[{name:'商品一',value:'{"id":1}'},{name:'商品二',value:'{"id":2}'}]},
    cases:[{name:'特殊商品',parameters:{query:[{name:'sku',value:'A 42'},{name:'unused',enable:false,value:'0'}]},
      requestBody:{type:'application/json',data:'{"id":42}'}}]}}]}]};
  const oas={openapi:'3.0.3',info:{title:'商品',version:'1'},servers:[{url:base}],components:{examples:{bulk:{summary:'批量',value:{qty:10}}}},
    paths:{'/stock':{post:{summary:'Apifox 库存',parameters:[{in:'query',name:'mode',examples:{single:{value:'one'},bulk:{value:'many'}}}],
      requestBody:{content:{'application/json':{examples:{single:{summary:'单件',value:{qty:1}},bulk:{$ref:'#/components/examples/bulk'}}}}}}}}};
  await importFile('examples.postman_collection.json',collection,2);
  await importFile('project.apifox.json',apifox,3);
  await importFile('apifox.openapi.json',oas,2);
  await app.close();app=undefined;await launch();
  assert.equal(hits.length,0);
  await button('GET 订单列表').click();await pick('待付款');assert.equal(await field('参数值 1').inputValue(),'pending');
  await pick('已完成');assert.equal(await field('参数值 2').inputValue(),'1');await field('参数值 2').fill('2');
  assert.equal(hits.length,0);await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();
  assert.equal(hits.length,1);assert.equal(hits[0].url,'/orders?status=completed&page=2');await shot('order');
  await pick('待付款');assert.equal(await field('参数值 1').inputValue(),'pending');assert.equal(await field('参数值 2').inputValue(),'1');
  await pick('已完成');assert.equal(await field('参数值 2').inputValue(),'1');
  await pick('接口默认值');assert.equal(await field('参数值 1').inputValue(),'all');
  // Editing the endpoint once keeps both examples attached and leaves the default query intact.
  await pick('已完成');await field('请求 URL').fill(base+'/v2/orders?status=completed&page=3');
  await button('保存请求').click();await button('保存').click();await dialog().waitFor({state:'hidden'});
  await button('关闭 订单列表').click();await button('GET 订单列表').click();
  assert.equal(await field('请求 URL').inputValue(),base+'/v2/orders?status=all&page=1');
  await pick('已完成');assert.equal(await field('请求 URL').inputValue(),base+'/v2/orders?status=completed&page=3');
  await pick('待付款');assert.equal(await field('请求 URL').inputValue(),base+'/v2/orders?status=pending&page=1');
  await button('POST '+invoice).click();await pick('已开票');assert.equal(await field('路径参数 id').inputValue(),'21');
  assert.equal(await field('请求体').inputValue(),'{"stage":"issued"}');await viewExampleResponse(page);
  await dialog().getByText('{"archived":"issued"}',{exact:true}).waitFor();await dialog().getByText('响应头',{exact:true}).click();
  await dialog().getByText('archive',{exact:true}).waitFor();await shot('imported-response',dialog());await dialog().getByRole('button',{name:'关闭'}).click();
  assert.equal(hits.length,1);await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits[1],{url:'/import/21?stage=issued',body:'{"stage":"issued"}',team:'issued'});
  await button('POST Apifox 商品').click();await pick('商品二');assert.equal(await field('请求体').inputValue(),'{"id":2}');
  await pick('特殊商品');assert.equal(await field('请求体').inputValue(),'{"id":42}');await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();assert.equal(hits[2].url,'/product?sku=A+42');assert.equal(hits[2].body,'{"id":42}');
  await button('POST Apifox 库存').click();await pick('批量');assert.deepEqual(JSON.parse(await field('请求体').inputValue()),{qty:10});
  await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();assert.equal(hits[3].url,'/stock?mode=many');
  assert.deepEqual(JSON.parse(hits[3].body),{qty:10});assert.equal(hits.length,4);
  console.log(JSON.stringify({hits,manualExamples:2,postmanExamples:2,apifoxExamples:3,openApiExamples:2}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
