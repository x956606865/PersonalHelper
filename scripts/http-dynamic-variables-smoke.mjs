import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-dynamic-'));
const shots=path.resolve('docs/plans/assets/http-dynamic-variables');
const guid='{{$guid}}',timestamp='{{$timestamp}}',hits=[];
const body='{"requestId":"'+guid+'","timestamp":'+timestamp+'}';
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const text=Buffer.concat(chunks).toString();
  hits.push({at:Date.now(),method:req.method,url:req.url,headers:req.headers,text});
  res.writeHead(201,{'Content-Type':'application/json'}).end(text);
});
let app;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  const address='http://127.0.0.1:'+server.address().port+'/orders?requestId='+guid+'&ts='+timestamp;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1440,880));
  const button=name=>page.getByRole('button',{name,exact:true}),field=name=>page.getByLabel(name,{exact:true});
  await page.evaluate(async({address,body,guid,timestamp})=>window.reiPanel.http.save({id:crypto.randomUUID(),name:'创建订单',
    request:{method:'POST',url:address,body,headers:[['Content-Type','application/json'],['X-Request-ID',guid],['X-Request-Time',timestamp]]}}),{address,body,guid,timestamp});
  await button('接口').click();await button('POST 创建订单').click();await button('请求体').click();
  const url=field('请求 URL'),editor=field('请求体');
  await url.fill(address.slice(0,-timestamp.length)+'{{$t');
  await page.getByRole('option',{name:/\$timestamp/}).waitFor();await url.press('Tab');assert.equal(await url.inputValue(),address);
  await page.getByRole('button',{name:'格式化',exact:true}).click();
  const draft=await editor.inputValue();assert.match(draft,/\n/);assert.ok(draft.includes(timestamp) && draft.includes(guid));
  assert.equal(hits.length,0);
  const identities=[];
  for(let i=0;i<2;i++){
    if(i)await delay(1050);
    const start=Date.now();await button('发送').click();
    // Wait for the new exchange even if the second status code is identical.
    await page.waitForFunction(old=>{
      const code=document.querySelector('.http-response .http-json-code')?.textContent??'';
      return /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(code) && (!old || !code.includes(old));
    },identities.at(-1)??null);
    assert.equal(hits.length,i+1);const hit=hits[i],json=JSON.parse(hit.text),actual=new URL(hit.url,address);
    assert.equal(hit.method,'POST');assert.equal(actual.pathname,'/orders');
    assert.match(json.requestId,/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
    assert.equal(actual.searchParams.get('requestId'),json.requestId);assert.equal(hit.headers['x-request-id'],json.requestId);
    assert.ok(Number.isInteger(json.timestamp) && json.timestamp>=Math.floor(start/1000) && json.timestamp<=Math.floor(hit.at/1000));
    assert.equal(actual.searchParams.get('ts'),String(json.timestamp));assert.equal(hit.headers['x-request-time'],String(json.timestamp));
    identities.push(json.requestId);assert.equal(await editor.inputValue(),draft);assert.equal(await url.inputValue(),address);
  }
  assert.notEqual(identities[0],identities[1]);assert.notEqual(hits[0].headers['x-request-time'],hits[1].headers['x-request-time']);
  await page.mouse.move(1,1);await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'draft-and-response.png'),animations:'disabled'});
  await button('请求头').click();assert.equal(await field('请求头值 2').inputValue(),guid);assert.equal(await field('请求头值 3').inputValue(),timestamp);
  await button('历史').click();const history=page.getByRole('dialog',{name:'请求历史'}),rows=history.locator('.http-history-row');
  await rows.nth(1).waitFor();assert.equal(await rows.count(),2);
  for(const [i,hit] of [...hits].reverse().entries()){
    await rows.nth(i).click();await history.getByRole('button',{name:'实际请求',exact:true}).click();
    const snap=history.getByLabel('实际请求快照'),guid=hit.headers['x-request-id'];
    assert.equal(await snap.locator('.http-sent-target code').textContent(),new URL(hit.url,address).href);
    await snap.getByRole('cell',{name:guid,exact:true}).waitFor();await snap.getByRole('cell',{name:hit.headers['x-request-time'],exact:true}).waitFor();
    assert.equal(await snap.locator('pre').textContent(),hit.text);
  }
  assert.equal(hits.length,2);console.log(JSON.stringify({requests:hits.length,ids:identities,timestamps:hits.map(h=>h.headers['x-request-time']),draftIntact:true,historyExact:true}));
}finally{try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}}
