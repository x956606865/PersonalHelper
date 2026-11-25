import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-size-'));
const shots=path.resolve('docs/plans/assets/http-response-size');
const limit=2*1024*1024;
const json=Buffer.from(JSON.stringify({订单:Array.from({length:24},(_,i)=>({编号:i+1,商品:'青瓷茶杯',状态:'已发货'}))}));
const gzip=gzipSync(json);
const chunk=Buffer.from('订单已归档\n'.repeat(8192));
const hits=[];
const fixtures=[
  {url:'/plain',name:'订单列表 · 普通',body:json.length,declared:json.length},
  {url:'/gzip',name:'订单列表 · gzip',body:json.length,declared:gzip.length},
  {url:'/chunked',name:'订单归档 · 分段',body:limit,truncated:true},
  {url:'/head',name:'订单摘要 · HEAD',body:0,declared:json.length,method:'HEAD'},
].map(f=>({...f,id:randomUUID()}));

const server=createServer((req,res)=>{
  hits.push(req.method+' '+req.url);
  if(req.url==='/chunked'){
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});
    for(let i=0;i<20;i++)res.write(chunk);
    res.end();return;
  }
  const compressed=req.url==='/gzip',payload=compressed?gzip:json;
  res.writeHead(200,{'Content-Type':'application/json','Content-Length':payload.length,...compressed && {'Content-Encoding':'gzip'}});
  res.end(req.method==='HEAD'?undefined:payload);
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function checkDetails(area,f){
  const detail=area.getByRole('region',{name:'响应大小明细',exact:true});await detail.waitFor();
  const exact=n=>n.toLocaleString('zh-CN')+' 字节';
  assert.deepEqual(await detail.locator('dt').allTextContents(),[f.truncated?'已保留正文（已截断）':'解码后正文','服务器声明的 Content-Length']);
  assert.deepEqual(await detail.locator('dd').allTextContents(),[exact(f.body),f.declared===undefined?'未声明':exact(f.declared)]);
}
async function shot(area,name){
  await page.mouse.move(5,12);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  await launch();await page.evaluate(async({origin,fixtures})=>{
    for(const f of fixtures)await window.reiPanel.http.save({id:f.id,name:f.name,request:{method:f.method??'GET',url:origin+f.url,headers:[],body:''}});
  },{origin,fixtures});
  await button('接口').click();
  const response=page.getByRole('region',{name:'响应',exact:true});
  const expectedRequests=[];
  for(const f of fixtures){
    await button((f.method??'GET')+' '+f.name).click();assert.deepEqual(hits,expectedRequests);await button('发送').click();
    const size=response.getByRole('button',{name:/^响应大小，/});await size.waitFor();
    expectedRequests.push((f.method??'GET')+' '+f.url);
    const summary=await size.innerText();
    if(f.truncated)assert.match(summary,/2 MiB · 已截断/);
    if(f.method==='HEAD')assert.equal(summary,'0 B');
    await size.focus();await page.keyboard.press('Enter');await checkDetails(response,f);
    if(f.url==='/gzip' || f.truncated)await shot(response,f.truncated?'truncated':'gzip');
    await size.click();assert.equal(await response.getByRole('region',{name:'响应大小明细'}).count(),0);
    assert.deepEqual(hits,expectedRequests);
  }
  await app.close();app=undefined;await launch();await button('接口').click();
  for(const f of fixtures){
    await button((f.method??'GET')+' '+f.name).click();await button('历史').click();
    const dialog=page.getByRole('dialog');await dialog.locator('.http-history-row').click();await dialog.getByText('传输详情',{exact:true}).click();await checkDetails(dialog,f);
    if(f.url==='/gzip')await shot(dialog,'history');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  }
  assert.deepEqual(hits,expectedRequests);
  console.log(JSON.stringify({plain:json.length,gzip:gzip.length,chunked:20*chunk.length,retained:limit,headBytes:0,hits,historyAfterRestart:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
