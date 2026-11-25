import assert from 'node:assert/strict';
import {once,EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-timeout-'));
const shots=path.resolve('docs/plans/assets/http-timeout');
const hits=[],events=new EventEmitter();
const server=createServer((req,res)=>{
  const hit={path:req.url,disconnected:false,ms:0};
  const start=performance.now();hits.push(hit);events.emit('arrived');
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  if(req.url==='/download')res.write('第一段');
  const timer=setTimeout(()=>res.end('完整响应'),3000);
  res.once('close',()=>{
    clearTimeout(timer);hit.disconnected=!res.writableEnded;hit.ms=Math.round(performance.now()-start);events.emit('closed');
  });
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const seconds=()=>page.getByLabel('请求超时秒数');
const dialog=()=>page.getByRole('dialog');
const response=()=>page.getByRole('region',{name:'响应',exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
async function closed(index){
  if(!hits[index]?.ms)await once(events,'closed',{signal:AbortSignal.timeout(5000)});
  assert.ok(hits[index].disconnected,'server saw disconnect');
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  await page.getByLabel('请求 URL').fill(base+'/slow');
  await button('请求设置').click();assert.equal(await seconds().inputValue(),'');await seconds().fill('0');assert.ok(await button('发送').isDisabled());
  await seconds().fill('1');await button('保存请求').click();
  await dialog().getByLabel('请求名称').fill('报表查询');await dialog().getByRole('button',{name:'保存',exact:true}).click();
  await dialog().waitFor({state:'hidden'});assert.equal(hits.length,0);
  await button('发送').click();await response().getByText('请求已超时（1 秒）',{exact:true}).waitFor();
  await closed(0);assert.equal(hits.length,1);assert.ok(hits[0].ms<3000);
  await page.locator('#http-request-panel').screenshot({path:path.join(shots,'timeout.png')});

  await button('请求设置').click();await seconds().fill('5');await app.close();app=undefined;await launch();
  assert.equal(await seconds().inputValue(),'5');
  assert.equal(await page.evaluate(async()=>(await window.reiPanel.http.list()).find(r=>r.name==='报表查询').request.timeoutSeconds),1);
  assert.equal(hits.length,1);
  await button('发送').click();await response().getByText('200 OK',{exact:true}).waitFor();
  assert.equal(await response().locator('pre').textContent(),'完整响应');assert.equal(hits.length,2);
  assert.ok(!hits[1].disconnected);
  const arrived=once(events,'arrived',{signal:AbortSignal.timeout(5000)});
  await button('发送').click();await arrived;await button('取消请求').click();await response().getByText('已取消',{exact:true}).waitFor();
  await closed(2);assert.equal(hits.length,3);
  await button('历史').click();const statuses=dialog().locator('.http-history-result b');
  await statuses.first().waitFor();assert.deepEqual(await statuses.allTextContents(),['已取消','200','已超时']);
  await dialog().locator('.http-history-row').last().click();await dialog().getByText('请求已超时（1 秒）',{exact:true}).waitFor();
  await dialog().screenshot({path:path.join(shots,'history.png')});
  await dialog().getByRole('button',{name:'在新标签编辑'}).click();assert.equal(await seconds().inputValue(),'1');
  await app.evaluate(({clipboard})=>{clipboard.writeText=async text=>{globalThis.timeoutCurl=text;};});
  await button('复制为 cURL').click();await page.getByText('已复制 cURL',{exact:true}).waitFor();
  const curl=await app.evaluate(()=>globalThis.timeoutCurl);assert.match(curl,/--max-time 1\b/);
  await button('导入请求').click();await dialog().getByLabel('导入内容').fill(curl);
  await dialog().getByRole('button',{name:'填入请求',exact:true}).click();await dialog().waitFor({state:'hidden'});
  assert.equal(await seconds().inputValue(),'1');assert.equal(hits.length,3);

  // An explicit timeout also interrupts an in-progress download without leaving a partial file.
  await page.getByLabel('请求 URL').fill(base+'/download');
  const output=path.join(temp,'downloads');await mkdir(output);
  await chooseDestination(app,path.join(output,'download.txt'),'download');await button('发送并下载').click();
  await response().getByText('请求已超时（1 秒）',{exact:true}).waitFor();await closed(3);
  assert.deepEqual(await readdir(output),[]);assert.equal(hits.length,4);
  console.log(JSON.stringify({hits,history:['已取消','200','已超时'],saved:1,restoredDraft:5,reopenedHistory:1,downloadFiles:0}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
