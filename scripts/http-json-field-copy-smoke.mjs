import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const id='9223372036854775873',note='待核对\n订单 "73"';
const order='{"id":'+id+',"note.v2":'+JSON.stringify(note)+',"meta":{ },"tag":"一","tag":"二"}';
const rows=Array.from({length:100},(_,i)=>i===72?order:JSON.stringify({id:i+1,status:'完成'}));
const body='{"data":{"orders":['+rows.join(',')+']}}';
const requests=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  requests.push([req.method,req.url,Buffer.concat(chunks).toString()]);
  if(req.url==='/orders')res.writeHead(200,{'Content-Type':'application/json'}).end(body);
  else res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end('已接收订单');
});
const profile=await mkdtemp(path.join(tmpdir(),'rei-json-copy-'));
const shots=path.resolve('docs/plans/assets/http-json-field-copy');
let app,lastClipboard;
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>{w.setContentSize(1440,880);w.focus();});
  await app.evaluate(async({app,clipboard,ClipboardItem})=>{
    app.focus({steal:true});
    globalThis.originalJsonCopyClipboard=await Promise.all((await clipboard.read()).map(async item=>
      new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
  });
  await page.evaluate(async origin=>{
    for(const [name,method,route] of [['查询订单','GET','/orders'],['核对订单','POST','/verify']]){
      await window.reiPanel.http.save({id:crypto.randomUUID(),name,request:{url:origin+route,method,
        headers:method==='POST'?[['Content-Type','application/json']]:[],body:''}});
    }
  },'http://127.0.0.1:'+server.address().port);
  const button=name=>page.getByRole('button',{name,exact:true}),response=page.getByRole('region',{name:'响应',exact:true});
  const tree=response.getByLabel('格式化 JSON',{exact:true});
  const menu=page.getByRole('menu',{name:'复制 JSON 字段'}),action=name=>menu.getByRole('menuitem',{name,exact:true});
  async function checkClipboard(expected){
    lastClipboard=expected;
    for(let i=0;i<30;i++){
      if(await app.evaluate(({clipboard})=>clipboard.readText())===expected)return;
      await new Promise(done=>setTimeout(done,50));
    }
    assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),expected);
  }
  async function copy(row,label,expected){
    await row.click({button:'right'});await action(label).click();await checkClipboard(expected);
  }
  await button('接口').click();await button('POST 核对订单').click();await button('GET 查询订单').click();
  assert.equal(requests.length,0);await button('发送').click();await tree.waitFor();
  await button('折叠数组 "orders"').click();await tree.focus();await page.keyboard.press('Meta+f');
  await response.getByLabel('搜索字段名或值').fill(id);
  const mark=tree.locator('mark').filter({hasText:id});await mark.waitFor();
  const idRow=tree.locator('.http-json-line').filter({hasText:id});
  const noteKey=tree.getByText('"note.v2"',{exact:true}),openRow=idRow.locator('xpath=preceding-sibling::*[1]');
  await mark.click({button:'right'});await action('复制字段路径').waitFor();
  await response.screenshot({path:path.join(shots,'field-menu.png')});
  await action('复制字段路径').click();await checkClipboard('data.orders[72].id');
  await copy(mark,'复制值',id);
  await copy(noteKey,'复制值',note);await copy(noteKey,'复制字段路径','data.orders[72]["note.v2"]');
  await copy(mark,'复制所在对象',order);
  await copy(tree.getByText('"meta"',{exact:true}),'复制对象','{ }');
  // A normal drag over part of the ID still copies exactly the selected digits.
  await app.evaluate(({app,BrowserWindow})=>{app.focus({steal:true});BrowserWindow.getAllWindows()[0].focus();});
  await tree.focus();await page.waitForFunction(()=>document.hasFocus());
  const rect=await mark.evaluate(el=>{
    const r=document.createRange();r.setStart(el.firstChild,3);r.setEnd(el.firstChild,10);
    const b=r.getBoundingClientRect();return {x:b.left,y:b.top+b.height/2,right:b.right};
  });
  await page.mouse.move(rect.x+1,rect.y);await page.mouse.down();
  for(let i=1;i<=8;i++){
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    await page.mouse.move(rect.x+1+(rect.right-rect.x-2)*i/8,rect.y);
  }
  await page.waitForFunction(expected=>getSelection().toString()===expected,id.slice(3,10));await page.mouse.up();
  assert.equal(await page.evaluate(()=>getSelection().toString()),id.slice(3,10));
  await page.keyboard.press('Meta+c');await checkClipboard(id.slice(3,10));
  await openRow.getByRole('button',{name:'折叠对象',exact:true}).click();
  await copy(tree.locator('.http-json-ellipsis'),'复制对象',order);
  assert.deepEqual(requests,[['GET','/orders','']]);
  await page.getByRole('tab',{name:'核对订单',exact:true}).click();await button('请求体').click();
  const draft=page.getByRole('textbox',{name:'请求体',exact:true});await draft.focus();await page.keyboard.press('Meta+v');
  assert.equal(await draft.inputValue(),order);assert.equal(requests.length,1);
  await button('发送').click();await response.getByText('已接收订单',{exact:true}).waitFor();
  assert.deepEqual(requests,[['GET','/orders',''],['POST','/verify',order]]);
  await page.locator('.http-page').screenshot({path:path.join(shots,'pasted-request.png')});
  console.log('PASS: 73rd order, exact 19-digit ID, escaped key and decoded text, empty and folded objects, native drag copy, one GET and one explicit POST with byte-identical JSON.');
}finally{
  try{
    if(app && lastClipboard!==undefined)await app.evaluate(async({clipboard},last)=>{
      if(await clipboard.readText()!==last)return;
      const prior=globalThis.originalJsonCopyClipboard;
      if(prior?.length)await clipboard.write(prior);else if(prior)clipboard.clear();
    },lastClipboard);
  }finally{await app?.close();server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
