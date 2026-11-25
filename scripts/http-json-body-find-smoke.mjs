import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-json-body-find-'));
const shots=path.resolve('docs/plans/assets/http-json-body-find');
const original='ORD.7300',edited='订单-$&-5173';
const order={orderId:original,items:Array.from({length:24},(_,i)=>'商品 '+(i+1)),shipment:{orderId:original},invoice:{orderId:original}};
const before=JSON.stringify(order,null,2);
const after=JSON.stringify({...order,shipment:{orderId:edited}},null,2);
const hits=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  hits.push({path:req.url,method:req.method,body:Buffer.concat(chunks).toString('utf8')});
  res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end('已接收订单');
});
let app;
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1420,850));
  await page.evaluate(async({origin,before})=>{
    for(const [name,route] of [['创建订单','orders'],['核对草稿','reference']]){
      await window.reiPanel.http.save({id:crypto.randomUUID(),name,request:{method:'POST',url:origin+'/'+route,headers:[['Content-Type','application/json']],body:before}});
    }
  },{origin:'http://127.0.0.1:'+server.address().port,before});
  const button=name=>page.getByRole('button',{name,exact:true}),tab=name=>page.getByRole('tab',{name,exact:true});
  const body=page.getByRole('textbox',{name:'请求体',exact:true});
  const find=page.getByRole('search',{name:'请求体查找与替换'}),query=find.getByLabel('查找请求体文本'),replace=find.getByLabel('替换为');
  await button('接口').click();await button('POST 创建订单').click();await button('POST 核对草稿').click();await tab('创建订单').click();
  await body.focus();await page.keyboard.press('Meta+f');await query.fill(original);
  await find.getByText('1 / 3',{exact:true}).waitFor();await query.press('Shift+Enter');
  await find.getByText('3 / 3',{exact:true}).waitFor();await query.press('Enter');await query.press('Enter');
  await find.getByText('2 / 3',{exact:true}).waitFor();await replace.fill(edited);
  const mark=await body.evaluate(el=>{
    const range=[...CSS.highlights.get('http-json-body-match')][0];
    const prefix=document.createRange();prefix.selectNodeContents(el.parentElement.querySelector('.http-json-body-highlight'));
    prefix.setEnd(range.startContainer,range.startOffset);
    const box=range.getBoundingClientRect(),view=el.getBoundingClientRect();
    return {match:range.toString(),offset:prefix.toString().length,inView:box.top>=view.top && box.bottom<=view.bottom,scroll:el.scrollTop};
  });
  assert.equal(mark.match,original);assert.equal(mark.offset,before.indexOf(original,before.indexOf(original)+1));
  assert.ok(mark.inView && mark.scroll>0,JSON.stringify(mark));
  await page.locator('.http-page').screenshot({path:path.join(shots,'second-match.png')});
  await find.getByRole('button',{name:'替换',exact:true}).click();assert.equal(await body.inputValue(),after);
  await find.getByRole('button',{name:'全部替换',exact:true}).click();assert.equal(await body.inputValue(),before.replaceAll(original,()=>edited));
  await find.getByText('无匹配',{exact:true}).waitFor();
  await page.keyboard.press('Meta+z');assert.equal(await body.inputValue(),after);
  // A match can span a colored key, punctuation and a string. Empty replacement deletes it.
  const fragment='"orderId": "'+edited+'"';
  await query.fill(fragment);await find.getByText('1 / 1',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get('http-json-body-match')][0].toString()),fragment);
  await replace.fill('');await find.getByRole('button',{name:'替换',exact:true}).click();
  assert.equal(await body.inputValue(),after.replace(fragment,''));
  await page.keyboard.press('Meta+z');assert.equal(await body.inputValue(),after);
  await page.keyboard.press('Escape');await find.waitFor({state:'hidden'});
  await tab('核对草稿').click();assert.equal(await body.inputValue(),before);await tab('创建订单').click();assert.equal(await body.inputValue(),after);
  assert.deepEqual(hits,[]);await button('发送').click();
  await page.getByText('已接收订单',{exact:true}).waitFor();
  await body.focus();await page.keyboard.press('Meta+f');await query.fill(edited);
  await find.getByText('1 / 1',{exact:true}).waitFor();assert.equal(await page.getByRole('textbox',{name:'搜索响应原文'}).count(),0);
  await page.locator('.http-page').screenshot({path:path.join(shots,'sent.png')});
  assert.deepEqual(hits,[{path:'/orders',method:'POST',body:after}]);
  console.log('PASS: match 2/3 scrolled into view, literal single and bulk edits, native undo, independent tab drafts, one POST with only shipment.orderId changed.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
