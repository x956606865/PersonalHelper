import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-json-request-'));
const shots=path.resolve('docs/plans/assets/http-json-request');
const tenant='华东-QA',requests=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  requests.push({method:req.method,path:req.url,media:req.headers['content-type'],body:Buffer.concat(chunks).toString('utf8')});
  res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('订单已接收');
});
const body='{"order":{"note":"中文，保留  两个空格","id":9223372036854775807,"tenant":"{{tenant}}","quantity":{{count}}},"tags":["华东","补货"],"active":true}';
const formatted=`{
  "order": {
    "note": "中文，保留  两个空格",
    "id": 9223372036854775807,
    "tenant": "{{tenant}}",
    "quantity": {{count}}
  },
  "tags": [
    "华东",
    "补货"
  ],
  "active": true
}`;
let app;
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const env={id:randomUUID(),name:'QA',variables:[
    {key:'baseUrl',value:'http://127.0.0.1:'+server.address().port,secret:false},
    {key:'tenant',value:tenant,secret:false},{key:'count',value:'3',secret:false}]};
  await page.evaluate(value=>window.reiPanel.http.saveEnvironment(value),env);
  await button('接口').click();await page.getByLabel('当前环境').selectOption(env.id);
  await page.getByLabel('请求 URL').fill('{{baseUrl}}/orders');await page.getByLabel('请求方法').selectOption('POST');
  await button('请求体').click();await page.getByLabel('正文格式').selectOption('application/json');
  const editor=page.getByRole('textbox',{name:'请求体',exact:true});
  const panel=page.locator('#http-request-panel > section').first();
  await editor.fill(body);await panel.getByRole('button',{name:'格式化',exact:true}).click();
  assert.equal(await editor.inputValue(),formatted);
  const layer=panel.locator('.http-json-body-highlight');
  assert.equal(await layer.textContent(),formatted);
  const kinds=['key','string','number','literal','variable'];
  const colors=await Promise.all(kinds.map(kind=>layer.locator('.http-json-'+kind).first().evaluate(el=>getComputedStyle(el).color)));
  assert.equal(new Set(colors).size,kinds.length);
  assert.deepEqual(await layer.locator('.http-json-variable').allTextContents(),['{{tenant}}','{{count}}']);
  await editor.evaluate(el=>{el.style.height=(el.scrollHeight+2)+'px';});
  await panel.screenshot({path:path.join(shots,'formatted.png')});
  await editor.evaluate(el=>{el.style.height='';el.parentElement.style.maxWidth='215px';});
  // Drag over the painted glyphs and check that the native editor selects the same characters.
  const note=layer.locator('.http-json-string').filter({hasText:'中文'}).first();
  const metrics=el=>{
    const css=getComputedStyle(el);
    return [css.fontFamily,css.fontSize,css.fontWeight,css.lineHeight,css.letterSpacing,css.paddingLeft,el.clientWidth];
  };
  assert.deepEqual(await editor.evaluate(metrics),await layer.evaluate(metrics));
  await app.evaluate(({app,BrowserWindow})=>{app.focus({steal:true});BrowserWindow.getAllWindows()[0].focus();});
  await editor.focus();await editor.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.hasFocus());
  const rect=await note.evaluate(el=>{
    const text=el.firstChild,start=text.textContent.indexOf('空格'),range=document.createRange();
    range.setStart(text,start);range.setEnd(text,start+2);
    const box=range.getBoundingClientRect();return {x:box.left,y:box.top+box.height/2,width:box.width};
  });
  await page.mouse.move(rect.x+1,rect.y);await page.mouse.down();
  // Give Chromium a frame to start and update its native textarea selection during the drag.
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  await page.mouse.move(rect.x+rect.width-1,rect.y,{steps:8});
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  await page.mouse.up();
  const selection=await editor.evaluate((el,pt)=>({
    selected:el.value.slice(el.selectionStart,el.selectionEnd),start:el.selectionStart,
    target:document.elementFromPoint(pt.x,pt.y)?.className,active:document.activeElement.className,rect:pt
  }),rect);
  assert.equal(selection.selected,'空格',JSON.stringify(selection));
  assert.ok(await note.evaluate(el=>el.getClientRects().length>1),'Chinese string should wrap in the narrow editor');
  await page.keyboard.insertText('替换');assert.equal(await layer.textContent(),formatted.replace('空格','替换'));
  await editor.evaluate(el=>{el.parentElement.style.maxWidth='';});
  const broken=formatted.replace('9223372036854775807,','9223372036854775807');
  await editor.fill(broken);await button('格式化').click();
  // Start with the offending line outside the viewport, as in a long draft.
  await editor.evaluate(el=>{el.style.height='140px';el.scrollTop=el.scrollHeight;});
  await panel.getByText('缺少逗号',{exact:true}).waitFor();
  const position=panel.getByRole('button',{name:'第 5 行，第 5 列'});
  await position.click();
  const offset=broken.indexOf('"tenant"');
  assert.deepEqual(await editor.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,offset,offset]);
  assert.equal(await editor.inputValue(),broken);
  assert.ok(await editor.evaluate(el=>{
    const lineHeight=parseFloat(getComputedStyle(el).lineHeight),top=parseFloat(getComputedStyle(el).paddingTop)+4*lineHeight;
    return top>=el.scrollTop && top+lineHeight<=el.scrollTop+el.clientHeight;
  }),'jump must reveal the caret in a scrolled textarea');
  await page.waitForFunction(()=>document.querySelector('.http-json-body-highlight').scrollTop===document.querySelector('.http-json-body-input').scrollTop);
  await panel.screenshot({path:path.join(shots,'syntax-error.png')});
  await page.keyboard.type(',');await button('格式化').click();assert.equal(await editor.inputValue(),formatted);
  assert.equal(await position.count(),0);assert.equal(requests.length,0);
  await button('发送').click();await page.getByText('订单已接收',{exact:true}).waitFor();
  const sent=formatted.replace('{{tenant}}',tenant).replace('{{count}}','3');
  assert.deepEqual(requests,[{method:'POST',path:'/orders',media:'application/json',body:sent}]);
  assert.equal(await editor.inputValue(),formatted);
  console.log('PASS: formatting preserves 19-digit ID, order, Chinese and references; missing comma at 5:5; corrected at caret; QA received the exact resolved body once.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
