import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-methods-'));
const shots=process.env.REI_TEST_SCREENSHOTS??path.resolve('docs/plans/assets/http-methods');
const requests=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  requests.push({method:req.method,url:req.url,type:req.headers['content-type'],body:Buffer.concat(chunks).toString()});
  res.writeHead(req.method==='DELETE'?204:200,{'Content-Type':'application/json','ETag':'"v7"','X-Request-Method':req.method,
    'Allow':'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS','Set-Cookie':['sid=fixture-a; HttpOnly','prefs=fixture-b; Path=/']});
  res.end(JSON.stringify({method:req.method,path:req.url}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const method=()=>page.getByLabel('请求方法');
const response=()=>page.getByRole('region',{name:'响应',exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
async function fillCurl(command){
  await button('导入 cURL').click();await page.getByLabel('cURL 命令').fill(command);
  await button('填入请求').click();await page.getByRole('dialog').waitFor({state:'hidden'});
}
async function send(expected){
  assert.equal(await method().inputValue(),expected);
  const before=requests.length;
  await button('发送').click();
  const headers=response().getByRole('button',{name:'响应头',exact:true});await headers.click();
  const table=response().getByRole('table',{name:'响应头'});
  await table.getByRole('row').filter({hasText:'x-request-method'}).getByText(expected,{exact:true}).waitFor();
  assert.equal(requests.length,before+1);assert.equal(requests.at(-1).method,expected);
  assert.equal(await table.getByRole('row').filter({hasText:'set-cookie'}).count(),2);
  assert.equal((await table.innerText()).includes('fixture-a'),false);
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/v1/services/42';
  await launch();
  const methods=['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'];
  assert.deepEqual(await method().locator('option').allTextContents(),methods);
  await fillCurl("curl -G '"+url+"' --data-urlencode 'name=库存 & API'");
  assert.equal(requests.length,0);await send('GET');assert.equal(new URL(requests[0].url,url).searchParams.get('name'),'库存 & API');

  await fillCurl("curl '"+url+"' --data-urlencode 'state=中 文' --data-urlencode 'state=a&b'");
  assert.equal(await page.getByLabel('正文格式').inputValue(),'application/x-www-form-urlencoded');
  await page.getByLabel('表单字段值 2').fill('已改 & +');await send('POST');
  assert.equal(requests[1].type,'application/x-www-form-urlencoded');
  assert.deepEqual(new URLSearchParams(requests[1].body).getAll('state'),['中 文','已改 & +']);

  await fillCurl("curl -X PUT '"+url+"'");
  await button('请求体').click();await page.getByLabel('正文格式').selectOption('application/json');
  const edited='{"服务":"库存","数量":3}';
  await page.getByRole('textbox',{name:'请求体'}).fill(edited);await send('PUT');
  assert.equal(requests[2].body,edited);assert.equal(requests[2].type,'application/json');

  await fillCurl("curl --request PATCH '"+url+"' --json '{\"状态\":\"草稿\"}'");
  await page.getByRole('textbox',{name:'请求体'}).fill(edited);
  await button('保存请求').click();await page.getByLabel('请求名称').fill('更新库存服务');await button('保存').click();
  await page.getByRole('heading',{name:'更新库存服务'}).waitFor();
  await app.close();app=undefined;await launch();
  await button('PATCH 更新库存服务').click();assert.equal(requests.length,3);
  assert.equal(await page.getByRole('textbox',{name:'请求体'}).inputValue(),edited);await send('PATCH');
  assert.equal(requests[3].type,'application/json');assert.equal(requests[3].body,edited);
  await response().getByRole('button',{name:'正文',exact:true}).click();
  assert.equal(JSON.parse(await response().locator('pre').innerText()).method,'PATCH');
  await page.locator('main.http-page').screenshot({path:path.join(shots,'patch.png')});

  await method().selectOption('DELETE');await page.getByLabel('正文格式').selectOption('text/plain');
  await page.getByRole('textbox',{name:'请求体'}).fill('移除库存');
  await send('DELETE');assert.equal(requests[4].body,'移除库存');assert.equal(requests[4].type,'text/plain');
  await method().selectOption('HEAD');assert.equal(await button('请求体').isDisabled(),true);
  await fillCurl("curl -sI '"+url+"'");await send('HEAD');assert.equal(requests[5].body,'');
  await response().getByRole('button',{name:'正文',exact:true}).click();assert.equal(await response().locator('pre').innerText(),'（空正文）');
  await response().getByRole('button',{name:'响应头',exact:true}).click();
  await page.locator('main.http-page').screenshot({path:path.join(shots,'head.png')});

  await fillCurl("curl -XOPTIONS '"+url+"'");await send('OPTIONS');assert.equal(requests[6].body,'');
  assert.equal(await response().getByRole('row',{name:/^allow /i}).locator('td').innerText(),methods.join(', '));
  assert.deepEqual(requests.map(r=>r.method),methods);
  console.log('PASS: seven HTTP methods, one send each, encoded query and duplicate form fields, JSON/text bodies, saved PATCH after restart, HEAD headers, repeated masked cookies and OPTIONS Allow.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
