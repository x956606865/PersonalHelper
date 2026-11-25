import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const text=Array.from({length:80},(_,i)=>{
  const status=i===2?'错误 [E.42]':i===72?'错误 [e.42]':'完成';
  return '部署记录 '+String(i+1).padStart(2,'0')+' · '+status;
}).join('\n');
const html='<!doctype html>\n<html lang="zh"><body>\n  <h1>订单服务</h1>\n  <!-- TRACE.73 仅存在于源码 -->\n</body></html>';
const json=JSON.stringify({items:Array.from({length:85},(_,i)=>({id:i+1,message:i===72?'订单未同步':'完成'}))});
const routes=new Map([['/log',['text/plain',text]],['/page',['text/html',html]],['/orders',['application/json',json]]]);
const hits=[];
const server=createServer((req,res)=>{
  hits.push(req.url);
  const fixture=routes.get(req.url);
  if(!fixture){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':fixture[0]+'; charset=utf-8'});res.end(fixture[1]);
});
const profile=await mkdtemp(path.join(tmpdir(),'rei-raw-response-find-'));
const shots=path.resolve('docs/plans/assets/http-raw-response-find');
let app;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const raw=response.getByLabel('响应原文',{exact:true});
  const find=response.getByRole('textbox',{name:'搜索响应原文'});
  const mark=raw.locator('mark');
  async function send(pathname){
    await page.getByLabel('请求 URL').fill(base+pathname);await button('发送').click();
    await response.getByText('200 OK',{exact:true}).waitFor();
  }
  async function checkHit(count,needle){
    await mark.waitFor();assert.equal(await mark.textContent(),needle);
    assert.equal(await response.getByRole('status').innerText(),count);
    assert.ok(await mark.evaluate(m=>{
      const hit=m.getBoundingClientRect(),view=m.closest('pre').getBoundingClientRect();
      return hit.left>=view.left-1 && hit.right<=view.right+1 && hit.top>=view.top-1 && hit.bottom<=view.bottom+1;
    }),'matched text should be visible in the response viewport');
  }
  async function screenshot(name){
    await page.mouse.move(5,5);await response.screenshot({path:path.join(shots,name+'.png')});
  }
  await button('接口').click();await send('/log');await raw.waitFor();
  await page.keyboard.press('Meta+f');await find.fill('[E.42]');await checkHit('1 / 2','[E.42]');
  await find.press('Enter');await checkHit('2 / 2','[e.42]');assert.ok(await raw.evaluate(el=>el.scrollTop>0));
  assert.equal(await raw.textContent(),text);await screenshot('text');
  const logTab=await page.getByRole('tab',{selected:true}).getAttribute('aria-label');
  await button('新建请求').click();await send('/page');
  await button('原文').click();await response.getByRole('button',{name:'查找',exact:true}).click();
  await find.fill('TRACE.73');await checkHit('1 / 1','TRACE.73');assert.equal(await raw.textContent(),html);
  await screenshot('html');
  await page.getByRole('tab',{name:logTab,exact:true}).click();
  assert.equal(await find.inputValue(),'[E.42]');await checkHit('2 / 2','[e.42]');
  await find.press('Enter');await checkHit('1 / 2','[E.42]');await find.press('Shift+Enter');await checkHit('2 / 2','[e.42]');
  await find.fill('absent');assert.equal(await response.getByRole('status').innerText(),'无匹配');
  assert.ok(await response.getByRole('button',{name:'下一处'}).isDisabled());
  await find.press('Escape');assert.equal(await raw.textContent(),text);assert.equal(await mark.count(),0);
  await button('新建请求').click();await send('/orders');await button('原文').click();
  await page.keyboard.press('Meta+f');await find.fill('订单未同步');await checkHit('1 / 1','订单未同步');
  assert.equal(await raw.textContent(),json);assert.ok(await raw.evaluate(el=>el.scrollLeft>0 && getComputedStyle(el).whiteSpace==='pre'));
  await screenshot('json');
  await button('格式化').click();await page.keyboard.press('Meta+f');
  await response.getByRole('textbox',{name:'搜索字段名或值'}).fill('订单未同步');
  await response.getByLabel('格式化 JSON').locator('mark').waitFor();
  assert.deepEqual(hits,['/log','/page','/orders']);
  console.log('PASS: plain text, HTML source, single-line JSON; match counts, wraparound, tab isolation, literal search and formatted search. One request per endpoint.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
