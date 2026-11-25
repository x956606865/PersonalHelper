import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const failed=new Map([[7,'订单'],[52,'库存'],[93,'支付']]);
const largeId=i=>String(9100000000000000000n+BigInt(i));
const deployments=Array.from({length:100},(_,i)=>JSON.stringify({
  id:'ID',service:failed.get(i+1)??'网关',status:failed.has(i+1)?'failed':'ready'
}).replace('"ID"',largeId(i+1)));
const body='{"data":{"deployments":['+deployments.join(',')+'],"regions":[{"region":"本机"}]}}';
const expectedIds=[...failed.keys()].map(largeId);
const expectedClipboard='['+expectedIds.join(', ')+']';
const profile=await mkdtemp(path.join(tmpdir(),'rei-http-records-'));
const shots=path.resolve('docs/plans/assets/http-json-filter');
let requests=0,app,page;
const server=createServer((req,res)=>{
  requests++;assert.equal(req.url,'/deployments');
  res.writeHead(200,{'Content-Type':'application/json'}).end(body);
});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1440,880));
  const button=name=>page.getByRole('button',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const field=name=>response.getByLabel(name,{exact:true});
  const ids=()=>field('匹配记录').locator('tbody tr td:first-child').allTextContents();
  await button('接口').click();
  await page.getByLabel('请求 URL').fill('http://127.0.0.1:'+server.address().port+'/deployments');
  assert.equal(requests,0);await button('发送').click();await button('筛选').click();
  await field('记录数组').selectOption({label:'data.regions'});
  assert.deepEqual(await ids(),['本机']);
  await field('记录数组').selectOption({label:'data.deployments'});
  await response.getByText('100 / 100 条记录',{exact:true}).waitFor();
  await button('下一页').click();assert.equal((await ids())[0],largeId(41));
  await field('筛选字段').selectOption('status');await field('匹配值').fill('FAILED');
  await response.getByText('没有匹配的记录').waitFor();
  await field('匹配值').fill('failed');await response.getByText('3 / 100 条记录',{exact:true}).waitFor();
  assert.deepEqual(await ids(),expectedIds);
  assert.deepEqual(await field('匹配记录').locator('tbody tr td:nth-child(2)').allTextContents(),[...failed.values()]);
  await field('要复制的字段').selectOption('id');
  await app.evaluate(async({clipboard,ClipboardItem})=>{
    globalThis.priorFilterClipboard=await Promise.all((await clipboard.read()).map(async item=>
      new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
  });
  await page.bringToFront();await button('复制 3 个值').click();await page.getByText('已复制 3 个值',{exact:true}).waitFor();
  assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),expectedClipboard);
  await page.mouse.move(1,1);await page.locator('.toast:visible').last().waitFor({state:'hidden'});
  await response.screenshot({path:path.join(shots,'failed-records.png'),animations:'disabled'});
  await button('清除筛选').click();await field('格式化 JSON').waitFor();await page.keyboard.press('Meta+f');
  await field('搜索字段名或值').fill('status');await response.getByText('1 / 100',{exact:true}).waitFor();
  await button('原文').click();assert.equal(await field('响应原文').textContent(),body);
  assert.equal(requests,1);
  console.log(JSON.stringify({records:100,matchingIds:expectedIds,clipboardExact:true,originalRestored:true,requests}));
}catch(error){
  console.error(await page?.getByRole('region',{name:'响应',exact:true}).innerText().catch(()=>''));throw error;
}finally{
  try{
    if(app)await app.evaluate(async({clipboard},expected)=>{
      if(globalThis.priorFilterClipboard && await clipboard.readText()===expected){
        if(globalThis.priorFilterClipboard.length)await clipboard.write(globalThis.priorFilterClipboard);else clipboard.clear();
      }
    },expectedClipboard);
  }finally{await app?.close();server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
