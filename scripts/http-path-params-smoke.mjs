import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-path-'));
const shots=path.resolve('docs/plans/assets/http-path-params');
const hits=[];
const server=createServer((req,res)=>{
  const segments=req.url.split('?')[0].slice(1).split('/').map(decodeURIComponent);
  hits.push({raw:req.url,segments});
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({orderId:segments[1],itemId:segments[3]}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByRole('textbox',{name:'路径参数 '+name,exact:true});
const url=()=>page.getByLabel('请求 URL');
const preview=()=>page.getByLabel('实际请求地址');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function shot(name){await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const template='{{baseUrl}}/orders/{orderId}/items/{itemId}?view=detail';
  const raw='/orders/42/items/%E4%B8%AD%E6%96%87%20A%2FB?view=detail';
  await mkdir(shots,{recursive:true});await launch();
  await newEnvironment(page);
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('环境名称').fill('本机');await dialog.getByLabel('变量值 1').fill(base);
  await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});
  // Only single braces in the path introduce fields; repeated names share one input.
  await url().fill('{{baseUrl}}/{id}/{id}?q={other}#fragment-{ignored}');
  assert.equal(await page.getByRole('group',{name:'路径参数'}).getByRole('textbox').count(),1);
  await field('id').fill('x%2Fy');
  assert.ok((await preview().innerText()).startsWith(base+'/x%252Fy/x%252Fy?'));
  await url().fill(template);
  await field('orderId').fill('42');assert.equal(await button('发送').isDisabled(),true);
  await field('itemId').fill('中文 A/B');
  assert.equal(await preview().innerText(),base+raw);
  assert.equal(await url().inputValue(),template);
  await shot('preview');assert.equal(hits.length,0);
  await button('保存请求').click();await dialog.getByLabel('请求名称').fill('查询订单商品');
  await button('保存').click();await dialog.waitFor({state:'hidden'});
  await app.close();app=undefined;await launch();
  await page.getByRole('complementary',{name:'已保存请求'}).getByRole('button',{name:/GET 查询订单商品/}).click();
  assert.equal(await url().inputValue(),template);
  assert.equal(await field('orderId').inputValue(),'42');
  assert.equal(await field('itemId').inputValue(),'中文 A/B');
  assert.equal(await preview().innerText(),base+raw);
  // Capture the normal Copy as cURL action without modifying the system clipboard.
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.testCurl=text;};});
  await button('复制为 cURL').click();await page.getByText('已复制 cURL',{exact:true}).waitFor();
  assert.ok((await app.evaluate(()=>globalThis.testCurl)).includes(base+raw));
  assert.equal(hits.length,0);
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[{raw,segments:['orders','42','items','中文 A/B']}]);
  await shot('received');
  await field('itemId').fill('另一个/B');
  assert.equal(await url().inputValue(),template);assert.ok((await preview().innerText()).includes('%2FB'));
  assert.equal(hits.length,1);
  console.log(JSON.stringify({requestsBeforeSend:0,requestsAfterSend:hits.length,...hits[0],restored:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
