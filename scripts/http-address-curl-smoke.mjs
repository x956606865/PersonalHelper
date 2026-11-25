import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-address-curl-'));
const shots=path.resolve('docs/plans/assets/http-address-curl');
const requests=[];
const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  requests.push({method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString()});
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.end('收到修改后的订单');
});
let app,lastPaste;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const url=page.getByLabel('请求 URL',{exact:true});
  const method=page.getByLabel('请求方法');
  const body=page.getByLabel('请求体',{exact:true}).filter({visible:true});
  const tabs=page.getByRole('tablist',{name:'请求标签'}).getByRole('tab');
  const selected=tabs.and(page.getByRole('tab',{selected:true}));
  async function paste(text){
    await url.focus();
    await app.evaluate(async({clipboard,ClipboardItem},source)=>{
      if(!globalThis.beforeAddressPaste){
        globalThis.beforeAddressPaste=await Promise.all((await clipboard.read()).map(async item=>
          new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
      }
      await clipboard.writeText(source);
    },text);
    lastPaste=text;
    await page.keyboard.press('Meta+v');
  }
  await button('接口').click();
  const originalId=await selected.getAttribute('id');
  await paste("curl '"+base+"/health'");
  assert.equal(await url.inputValue(),base+'/health');
  assert.equal(await selected.getAttribute('id'),originalId);assert.equal(await tabs.count(),1);
  await url.selectText();await paste(base+'/ordinary?name=untouched');
  assert.equal(await url.inputValue(),base+'/ordinary?name=untouched');assert.equal(await tabs.count(),1);
  const original='{"note":"待处理","items":[1,2]}',edited=original.replace('待处理','已完成');
  const target=base+'/orders?tag=first&tag=second';
  const command=["curl '"+target+"'","  -H 'Content-Type: application/json'","  -H 'X-Trace: order-73'","  --data-raw '"+original+"'"].join(' '+String.fromCharCode(92)+'\n');
  await paste(command);
  assert.equal(await tabs.count(),2);assert.equal(await method.inputValue(),'POST');
  assert.equal(await body.inputValue(),original);assert.equal(await url.inputValue(),target);
  assert.equal(await url.evaluate(el=>document.activeElement===el),true);
  await button('查询参数').click();
  assert.deepEqual(await Promise.all([1,2].map(i=>page.getByLabel('参数名称 '+i,{exact:true}).inputValue())),['tag','tag']);
  assert.deepEqual(await Promise.all([1,2].map(i=>page.getByLabel('参数值 '+i,{exact:true}).inputValue())),['first','second']);
  await button('请求头').click();assert.equal(await page.getByLabel('请求头值 2').inputValue(),'order-73');
  await tabs.nth(0).click();assert.equal(await url.inputValue(),base+'/ordinary?name=untouched');
  await tabs.nth(1).click();await button('请求体').click();await body.fill(edited);
  assert.equal(requests.length,0);
  await page.mouse.move(10,20);await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'draft.png')});
  await button('发送').click();await page.getByText('收到修改后的订单',{exact:true}).waitFor();
  assert.equal(requests.length,1);
  const [sent]=requests;
  assert.deepEqual([sent.method,sent.url,sent.headers['content-type'],sent.headers['x-trace'],sent.body],
    ['POST','/orders?tag=first&tag=second','application/json','order-73',edited]);
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'sent.png')});
  await button('新建请求').click();await button('请求设置').click();await page.getByLabel('请求超时秒数').fill('14');await page.keyboard.press('Escape');
  await paste("curl '"+base+"/timeout-draft'");assert.equal(await tabs.count(),4);
  await tabs.nth(2).click();assert.equal(await url.inputValue(),'');assert.equal(await page.getByLabel('请求超时秒数').inputValue(),'14');
  assert.equal(requests.length,1);
  await tabs.nth(0).click();await paste("curl '"+base+"/unclosed");
  await page.getByText('命令中的引号未闭合。',{exact:true}).waitFor();
  assert.equal(await url.inputValue(),base+'/ordinary?name=untouched');assert.equal(await tabs.count(),4);
  assert.equal(requests.length,1);
  console.log('PASS: native URL and multi-line cURL paste, blank tab reused, existing drafts preserved, invalid input rejected, 0 before send, 1 edited POST.');
}finally{
  try{
    if(app && lastPaste)await app.evaluate(async({clipboard},last)=>{
      if(await clipboard.readText()!==last)return;
      if(globalThis.beforeAddressPaste.length)await clipboard.write(globalThis.beforeAddressPaste);
      else await clipboard.clear();
    },lastPaste);
  }finally{
    try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
  }
}
