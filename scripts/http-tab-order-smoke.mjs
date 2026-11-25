import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-tab-order-'));
const shots=path.resolve('docs/plans/assets/http-tab-order');
const requests=[],order='提交订单',stock='查库存',progress='任务进度';
const draft=JSON.stringify({sku:'SKU-42',quantity:3},null,2);
let app,page,stream,sequence=0;
const server=createServer((req,res)=>{
  requests.push(req.url);
  if(req.url!=='/events'){res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
  stream=res;
  event('已接收');
});
function event(stage){
  stream.write('id: '+(++sequence)+'\nevent: progress\ndata: '+JSON.stringify({seq:sequence,stage})+'\n\n');
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1400,840));
}
const button=name=>page.getByRole('button',{name,exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const rows=()=>page.getByRole('table',{name:'SSE 事件'}).locator('tbody tr');
async function verifyTabs(names,active){
  assert.deepEqual(await page.getByRole('tablist',{name:'请求标签'}).getByRole('tab').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label'))),names);
  assert.equal(await tab(active).getAttribute('aria-selected'),'true');
}
const shot=async name=>{
  await page.mouse.move(4,12);await page.locator('.http-page').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
};
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  await launch();await page.evaluate(async({base,order,stock,progress})=>{
    for(const [name,route,method] of [[order,'/orders','POST'],[stock,'/inventory','GET'],[progress,'/events','GET']]){
      const post=method==='POST';
      await window.reiPanel.http.save({id:crypto.randomUUID(),name,request:{method,url:base+route,
        headers:post?[['Content-Type','application/json']]:[],body:post?'{}':''}});
    }
  },{base:'http://127.0.0.1:'+server.address().port,order,stock,progress});
  await button('接口').click();await button('POST '+order).click();await body().fill(draft);
  await button('GET '+stock).click();await button('GET '+progress).click();await button('发送').click();
  await rows().first().waitFor();await verifyTabs([order,stock,progress],progress);
  await tab(order).click();await tab(progress).dragTo(tab(order));await verifyTabs([progress,order,stock],order);
  assert.equal(await body().inputValue(),draft);event('已校验');
  await tab(order).dragTo(tab(stock));await verifyTabs([progress,stock,order],order);
  assert.equal(await body().inputValue(),draft);event('已入库');
  await tab(progress).click();await rows().nth(2).waitFor();event('已完成');await rows().nth(3).waitFor();
  assert.deepEqual(await rows().locator('td:last-child').allTextContents(),['已接收','已校验','已入库','已完成'].map((stage,i)=>JSON.stringify({seq:i+1,stage})));
  assert.deepEqual(requests,['/events']);await shot('receiving');
  const closed=once(stream,'close');await button('停止').click();await closed;
  await tab(order).click();await body().focus();await app.close();app=undefined;
  await launch();await button('接口').click();await tab(order).waitFor();
  await verifyTabs([progress,stock,order],order);assert.equal(await body().inputValue(),draft);
  await shot('restored');assert.deepEqual(requests,['/events']);
  console.log(JSON.stringify({restored:[progress,stock,order],active:order,events:sequence,requests,draftRestored:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
