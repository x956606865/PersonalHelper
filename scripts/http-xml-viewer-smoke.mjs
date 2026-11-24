import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-xml-'));
const shots=path.resolve('docs/plans/assets/http-xml-viewer');
const source='<?xml version="1.0"?><Error service="ObjectStorage" region="ap-east-1"><Code>AccessDenied</Code><Message>当前账号无权读取这个对象。</Message><RequestId>REQ-74618</RequestId></Error>';
const feed='<s:items xmlns:s="urn:storage">'+Array.from({length:420},(_,i)=>'<s:item code="K'+i+'">第 '+i+' 条</s:item>').join('')+'</s:items>';
const malformed='<Error><Code>AccessDenied</Error>';
const hits=[];
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(req.url==='/object')res.writeHead(403,{'Content-Type':'application/xml; charset=UTF-8'}).end(source);
  else if(req.url==='/feed')res.writeHead(200,{'Content-Type':'application/vnd.store+xml'}).end(feed);
  else res.writeHead(200,{'Content-Type':'text/xml'}).end(malformed);
});
let app;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  const origin='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();await page.emulateMedia({reducedMotion:'reduce'});page.setDefaultTimeout(10000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const tree=response.getByLabel('格式化 XML',{exact:true});
  const search=page.getByRole('textbox',{name:'搜索标签、属性或文本'});
  async function send(endpoint){await page.getByLabel('请求 URL').fill(origin+endpoint);await button('发送').click();}
  await button('接口').click();
  assert.deepEqual(hits,[]);await send('/object');await tree.waitFor();
  await response.getByText('403 Forbidden',{exact:true}).waitFor();
  const colors=await tree.locator('.http-xml-tag,.http-xml-attribute,.http-xml-value').evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).color));
  assert.ok(new Set(colors).size>=3);
  await button('折叠元素 Error').click();assert.doesNotMatch(await tree.innerText(),/AccessDenied|REQ-74618/);
  await page.keyboard.press('Meta+f');await search.fill('AccessDenied');
  await tree.locator('mark').getByText('AccessDenied',{exact:true}).waitFor();
  const requestId=tree.getByText('REQ-74618',{exact:true});
  assert.equal(await requestId.evaluate(el=>{const row=el.getBoundingClientRect(),panel=el.closest('pre').getBoundingClientRect();return row.top>=panel.top && row.bottom<=panel.bottom;}),true);
  await response.screenshot({path:path.join(shots,'match.png')});
  for(const [query,count] of [['region','1 / 1'],['ObjectStorage','1 / 1'],['RequestId','1 / 2']]){
    await search.fill(query);await tree.locator('mark').getByText(query,{exact:true}).waitFor();
    assert.equal(await response.getByRole('status').innerText(),count);
  }
  await search.press('Enter');assert.equal(await response.getByRole('status').innerText(),'2 / 2');
  await search.press('Shift+Enter');assert.equal(await response.getByRole('status').innerText(),'1 / 2');
  await search.press('Escape');await button('原文').click();
  assert.equal(await response.getByLabel('响应原文').textContent(),source);
  await response.screenshot({path:path.join(shots,'raw.png')});await button('格式化').click();
  assert.deepEqual(hits,['/object']);

  await send('/feed');await button('折叠元素 s:items').click();
  await page.keyboard.press('Meta+f');await search.fill('K391');
  const mark=tree.locator('mark');await mark.getByText('K391',{exact:true}).waitFor();
  assert.equal(await mark.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('pre').getBoundingClientRect();return r.top>=p.top && r.bottom<=p.bottom;}),true);
  await send('/malformed');await response.getByLabel('响应原文').waitFor();
  assert.equal(await response.getByLabel('响应原文').textContent(),malformed);
  assert.deepEqual(hits,['/object','/feed','/malformed']);
  console.log(JSON.stringify({objectRequests:1,requestId:'REQ-74618',rawExact:true,syntaxColors:new Set(colors).size,largeFeedMatch:391,malformedRaw:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
