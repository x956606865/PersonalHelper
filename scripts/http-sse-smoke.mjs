import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-sse-'));
const shots=path.resolve('docs/plans/assets/http-sse');
const sent=[],hits=[];
const names=['queued','progress','result'];
const payloads=['{"seq":1,"状态":"排队"}','{"seq":2,\n"状态":"处理中"}','{"seq":3,"状态":"完成"}'];
let finishedThird,closed,app;
const third=new Promise(resolve=>{finishedThird=resolve;});
const disconnected=new Promise(resolve=>{closed=resolve;});
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(req.url!=='/events'){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache'});
  res.write('\uFEFF: connected\r\n\r\n');
  let tail;
  const interval=setInterval(()=>{
    const seq=sent.length+1;
    const data=payloads[seq-1]??JSON.stringify({seq});
    const newline=seq===3?'\r':'\r\n';
    const frame=[': heartbeat','event: '+(names[seq-1]??'progress'),'id: '+seq,...data.split('\n').map(value=>'data: '+value),'',''].join(newline);
    sent.push(Date.now());
    const bytes=Buffer.from(frame);
    // Split one Chinese code point and one CRLF across separate writes.
    const cut=seq===1?bytes.indexOf(Buffer.from('排'))+1:seq===2?bytes.length-3:bytes.length;
    res.write(bytes.subarray(0,cut));
    tail=setTimeout(()=>{
      if(!res.destroyed && cut<bytes.length)res.write(bytes.subarray(cut));
      if(seq===3)finishedThird();
    },15);
  },1000);
  res.once('close',()=>{clearInterval(interval);clearTimeout(tail);closed(!res.writableEnded);});
});
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+temp,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async base=>{
    for(const [name,route] of [['任务进度','/events'],['查状态','/status']])await window.reiPanel.http.save({
      id:crypto.randomUUID(),name,request:{method:'GET',url:base+route,headers:[],body:''}});
  },'http://127.0.0.1:'+server.address().port);
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const table=page.getByRole('table',{name:'SSE 事件'});
  const rows=table.locator('tbody tr');
  function readRows(){
    return rows.evaluateAll(trs=>trs.map(tr=>({time:tr.cells[0].textContent,iso:tr.querySelector('time').dateTime,
      name:tr.cells[1].textContent,data:tr.cells[2].textContent})));
  }
  await button('接口').click();await button('GET 查状态').click();await button('GET 任务进度').click();
  assert.equal(hits.length,0);await button('发送').click();await rows.first().waitFor();
  const first=await readRows();assert.equal(first.length,1);
  await tab('查状态').click();await table.waitFor({state:'hidden'});assert.equal(sent.length,1);
  await third;assert.equal(await tab('查状态').getAttribute('aria-selected'),'true');
  await tab('任务进度').click();await rows.nth(2).waitFor();const before=await readRows();
  assert.deepEqual(before.map(r=>r.name),names);assert.deepEqual(before.map(r=>r.data),payloads);
  assert.deepEqual(before[0],first[0]);
  assert.ok(await rows.locator('time').evaluateAll(times=>times.every(el=>
    el.getClientRects().length===1 && el.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right)));
  const displayClock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
  before.forEach(({time,iso},i)=>{
    const ms=Date.parse(iso);
    assert.ok(ms>=sent[i] && ms-sent[i]<900,'timestamp reflects arrival during inactive tab');
    assert.equal(time,displayClock.format(ms));
  });
  await page.locator('.http-work').screenshot({path:path.join(shots,'receiving.png')});
  await button('停止').click();await page.getByText('已停止 · 3 条',{exact:true}).waitFor();
  assert.equal(await Promise.race([disconnected, new Promise((_,reject)=>{setTimeout(()=>reject(Error('server did not see disconnect')),3000).unref();})]),true);
  await tab('查状态').click();await tab('任务进度').click();assert.deepEqual(await readRows(),before);
  await page.locator('.http-work').screenshot({path:path.join(shots,'stopped.png')});
  assert.deepEqual(hits,['/events']);assert.equal(sent.length,3);
  console.log(JSON.stringify({hits,received:before.map(({time,name})=>({time,name})),stopped:true,rowsAfterStop:await rows.count()}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
