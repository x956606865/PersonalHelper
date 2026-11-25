import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-api-split-'));
const shots=path.resolve('docs/plans/assets/http-split-layout');
const sent=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks).toString());
  sent.push(body);
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({page:body.page,count:90,orders:Array.from({length:90},(_,i)=>({id:'ORD-'+(1001+i),status:'ready'}))}));
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const separator=()=>page.getByRole('separator',{name:'调整请求与响应宽度'});
const request=()=>page.getByRole('region',{name:'请求编辑器'});
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const editor=()=>request().getByRole('textbox',{name:'请求体',exact:true});
const viewer=()=>response().getByLabel('格式化 JSON');
const top=locator=>locator.evaluate(el=>el.scrollTop);
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(8000);await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
}
async function resize(width,height){
  const win=await app.browserWindow(page);
  await win.evaluate((window,[w,h])=>window.setContentSize(w,h),[width,height]);
  await page.waitForFunction(width=>innerWidth===width,width);
}
async function quit(){const closed=app.waitForEvent('close');await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;app=undefined;}
async function shot(name){await page.mouse.move(12,15);await page.locator('main.http-page:visible').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function wheel(locator,delta){
  const bounds=await locator.boundingBox();assert.ok(bounds);
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+Math.min(65,bounds.height/2));await page.mouse.wheel(0,delta);
  await page.waitForFunction(el=>el.scrollTop>100,await locator.elementHandle());
}
function draft(pageNumber){return JSON.stringify({page:pageNumber,limit:90,status:'ready',region:'ap-northeast',orderIds:Array.from({length:80},(_,i)=>'ORD-'+(1001+i))},null,2);}
async function shown(n){
  await viewer().locator('.http-json-line').filter({hasText:new RegExp('"page": '+n+',')}).waitFor();
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  await launch();await resize(1440,820);
  await page.evaluate(async({url,body})=>window.reiPanel.http.save({id:crypto.randomUUID(),name:'查询待发订单',
    request:{method:'POST',url,headers:[['Content-Type','application/json']],body}}),
    {url:'http://127.0.0.1:'+server.address().port+'/orders/search',body:draft(1)});
  await button('接口').click();await button('POST 查询待发订单').click();await separator().waitFor();
  assert.equal(sent.length,0);
  const left=await request().boundingBox(),right=await response().boundingBox();assert.ok(Math.abs(left.y-right.y)<2 && right.x>=left.x+left.width);
  await button('发送').click();await shown(1);await editor().fill(draft(2));
  await editor().press('Meta+Home');await editor().evaluate(el=>{el.scrollTop=0;});
  assert.equal(await editor().inputValue(),draft(2));await shown(1);assert.deepEqual(sent,[JSON.parse(draft(1))]);
  const bar=await separator().boundingBox(),old=Number(await separator().getAttribute('aria-valuenow'));
  await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);await page.mouse.down();
  await page.mouse.move(bar.x+bar.width/2+65,bar.y+bar.height/2,{steps:8});await page.mouse.up();
  await page.waitForFunction(old=>Number(document.querySelector('.http-pane-divider')?.getAttribute('aria-valuenow'))>old+2,old);
  const dragged=Number(await separator().getAttribute('aria-valuenow'));
  await separator().press('ArrowLeft');const ratio=Number(await separator().getAttribute('aria-valuenow'));assert.equal(ratio,dragged-2);
  assert.ok(await editor().evaluate(el=>el.clientHeight>250));
  assert.ok(await response().evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await shot('wide');
  await button('发送').click();await shown(2);assert.deepEqual(sent,[JSON.parse(draft(1)),JSON.parse(draft(2))]);
  await wheel(editor(),245);const requestTop=await top(editor());assert.equal(await top(viewer()),0);
  await wheel(viewer(),330);const responseTop=await top(viewer());assert.equal(await top(editor()),requestTop);
  await button('新建请求').click();await response().getByText('发送请求后在这里查看响应。').waitFor();
  await page.getByRole('tab',{name:'查询待发订单',exact:true}).click();
  assert.equal(await editor().inputValue(),draft(2));assert.equal(await top(editor()),requestTop);assert.equal(await top(viewer()),responseTop);
  await resize(960,680);await separator().waitFor({state:'hidden'});
  await page.waitForFunction(()=>{
    const panel=document.querySelector('.http-tab-panel');
    const left=panel.querySelector('.http-request-pane').getBoundingClientRect();
    const right=[...panel.querySelectorAll('.http-response')].find(el=>el.checkVisibility()).getBoundingClientRect();
    return right.top>=left.bottom-1 && Math.abs(left.x-right.x)<2;
  });
  assert.equal(await top(editor()),requestTop);assert.equal(await top(viewer()),responseTop);
  await page.locator('main.http-page:visible').evaluate(el=>{el.scrollTop=215;});
  await shot('stacked');
  await page.getByRole('tab',{name:'新请求 2',exact:true}).click();await page.getByRole('tab',{name:'查询待发订单',exact:true}).click();
  assert.equal(await top(editor()),requestTop);assert.equal(await top(viewer()),responseTop);
  await resize(1440,820);await separator().waitFor();assert.equal(Number(await separator().getAttribute('aria-valuenow')),ratio);
  assert.equal(await top(editor()),requestTop);assert.equal(await top(viewer()),responseTop);assert.equal(sent.length,2);
  await quit();await launch();await resize(1440,820);await button('接口').click();await separator().waitFor();
  assert.equal(Number(await separator().getAttribute('aria-valuenow')),ratio);assert.equal(await editor().inputValue(),draft(2));assert.equal(sent.length,2);
  console.log(JSON.stringify({pages:sent.map(body=>body.page),wide:[1440,820],narrow:[960,680],initial:old,dragged,restoredRatio:ratio,requestTop,responseTop}));
}finally{try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}}
