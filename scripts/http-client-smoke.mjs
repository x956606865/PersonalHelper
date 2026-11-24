import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-client-'));
const shots=process.env.REI_TEST_SCREENSHOTS??path.resolve('docs/plans/assets/http-client');
const received=[];
const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const entry={method:req.method,path:req.url,trace:req.headers['x-trace'],body:Buffer.concat(chunks).toString()};
  received.push(entry);
  const url=new URL(req.url,'http://localhost');
  res.writeHead(url.pathname==='/missing'?404:200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({method:entry.method,tags:url.searchParams.getAll('tag'),trace:entry.trace,
    data:entry.body?JSON.parse(entry.body):null},null,2));
});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByRole('button',{name:'接口',exact:true}).click();
}
const btn=name=>page.getByRole('button',{name,exact:true});
const shot=name=>page.locator('main.http-page').screenshot({path:path.join(shots,name+'.png')});
async function fillCurl(command){
  await btn('导入 cURL').click();
  await page.getByRole('textbox',{name:'cURL 命令'}).fill(command);
  await btn('填入请求').click();
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/echo?tag=ops&tag=api';
  await launch();
  const command=["curl '"+url+"'","-H 'Content-Type: application/json'","-H 'X-Trace: fixture'","--data-raw '{\"服务\":\"库存\",\"状态\":\"草稿\"}'"].join(' '+String.fromCharCode(92)+'\n  ');
  await fillCurl(command);
  assert.equal(await page.getByLabel('请求 URL').inputValue(),url);
  assert.equal(await page.getByLabel('请求方法').inputValue(),'POST');
  const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
  assert.deepEqual(JSON.parse(await body().inputValue()),{'服务':'库存','状态':'草稿'});
  const edited=JSON.stringify({'服务':'库存','状态':'已修改'},null,2);
  await body().fill(edited);await btn('查询参数').click();await page.getByLabel('参数值 2').fill('release');
  await btn('请求头').click();await page.getByLabel('请求头值 2').fill('workbench');
  await btn('请求体').click();assert.equal(received.length,0);
  await btn('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  const result=()=>page.getByRole('region',{name:'响应'}).locator('pre');
  assert.deepEqual(JSON.parse(await result().innerText()),{method:'POST',tags:['ops','release'],trace:'workbench',data:JSON.parse(edited)});
  assert.match(await page.locator('.http-summary').innerText(),/\d+ ms/);
  assert.deepEqual(received,[{method:'POST',path:'/echo?tag=ops&tag=release',trace:'workbench',body:edited}]);
  await btn('保存请求').click();await page.getByLabel('请求名称').fill('库存状态回显');await btn('保存').click();
  await page.getByRole('heading',{name:'库存状态回显'}).waitFor();await shot('response');
  await app.close();app=undefined;await launch();
  await page.getByRole('button',{name:/POST.*库存状态回显/}).click();
  assert.equal(await body().inputValue(),edited);
  assert.equal(await page.getByLabel('请求 URL').inputValue(),origin+'/echo?tag=ops&tag=release');
  await btn('请求头').click();assert.equal(await page.getByLabel('请求头值 2').inputValue(),'workbench');
  assert.equal(await result().count(),0);assert.equal(received.length,1);await shot('restored');
  await fillCurl("curl '"+origin+"/missing'");
  assert.equal(await page.getByLabel('请求方法').inputValue(),'GET');assert.equal(received.length,1);
  await btn('发送').click();await page.getByText('404 Not Found',{exact:true}).waitFor();
  assert.deepEqual(received[1],{method:'GET',path:'/missing',trace:undefined,body:''});assert.equal(received.length,2);
  console.log('PASS: import/edit 0 requests, POST 1, save/relaunch/reopen still 1; manual GET 404 with response body.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
