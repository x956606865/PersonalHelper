import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-bulk-'));
const shots=path.resolve('docs/plans/assets/http-bulk-paste');
const hits=[];
const server=createServer((req,res)=>{
  hits.push({params:[...new URL(req.url,'http://localhost').searchParams],original:req.headers['x-original'],
    trace:req.headers['x-trace'],mode:req.headers['x-mode'],skip:req.headers['x-skip']});
  res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('收到批量参数');
});
let app,lastPaste;
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog');
  const url=page.getByLabel('请求 URL');
  async function paste(kind,text){
    const input=dialog.getByRole('textbox',{name:'粘贴'+kind});
    await input.focus();
    await page.keyboard.press('Meta+a');
    await app.evaluate(async({clipboard,ClipboardItem},source)=>{
      if(!globalThis.priorBulkClipboard){
        globalThis.priorBulkClipboard=await Promise.all((await clipboard.read()).map(async item=>
          new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
      }
      await clipboard.writeText(source);
    },text);
    lastPaste=text;await page.keyboard.press('Meta+v');assert.equal(await input.inputValue(),text);
  }
  async function preview(){
    return dialog.locator('tbody tr').evaluateAll(rows=>rows.map(row=>Array.from(row.cells,cell=>cell.textContent)));
  }
  await button('接口').click();
  const base='http://127.0.0.1:'+server.address().port+'/bulk';
  await url.fill(base+'?keep=first&omit=old#local');
  await page.getByLabel('启用参数 2').uncheck();
  const initial=await url.inputValue();
  const query='tag=a&tag=b&q=中文&note=a%2Bb';
  const expected=[['tag','a'],['tag','b'],['q','中文'],['note','a+b']];
  await button('批量粘贴').click();await paste('查询参数',query);
  assert.deepEqual(await preview(),expected);assert.equal(await url.inputValue(),initial);
  await dialog.screenshot({path:path.join(shots,'query-preview.png')});
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(await url.inputValue(),initial);
  await button('批量粘贴').click();await paste('查询参数',query);await button('追加 4 项').click();
  assert.equal(await page.getByLabel('启用参数 2').isChecked(),false);
  assert.deepEqual(await Promise.all(expected.map((_,i)=>page.getByLabel('参数值 '+(i+3),{exact:true}).inputValue())),expected.map(pair=>pair[1]));
  assert.ok((await url.inputValue()).endsWith('#local'));
  await button('请求头').click();await button('添加请求头').click();
  await page.getByLabel('请求头名称 1').fill('X-Original');await page.getByLabel('请求头值 1').fill('keep');
  await button('批量粘贴').click();await paste('请求头','X-Trace: build:7\n缺少冒号');
  assert.equal(await button('追加').isDisabled(),true);await dialog.getByText(/第 2 行/).waitFor();
  await paste('请求头','X-Trace: build:7\nX-Mode: before\nX-Skip: unused');
  assert.deepEqual(await preview(),[['X-Trace','build:7'],['X-Mode','before'],['X-Skip','unused']]);
  await button('追加 3 项').click();
  await page.getByLabel('请求头值 3').fill('after');await page.getByLabel('启用请求头 4').uncheck();
  assert.equal(hits.length,0);await page.locator('#http-request-panel > section').first().screenshot({path:path.join(shots,'headers-draft.png')});
  await button('发送').click();await page.getByText('收到批量参数',{exact:true}).waitFor();
  assert.deepEqual(hits,[{params:[['keep','first'],...expected],original:'keep',trace:'build:7',mode:'after',skip:undefined}]);
  console.log('PASS: native paste, previews, cancel and invalid header, duplicate keys, plus decoding, edited and paused rows, 0 requests before send and 1 after.');
}finally{
  try{
    if(app && lastPaste)await app.evaluate(async({clipboard},last)=>{
      if(await clipboard.readText()!==last)return;
      if(globalThis.priorBulkClipboard.length)await clipboard.write(globalThis.priorBulkClipboard);else await clipboard.clear();
    },lastPaste);
  }finally{
    try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
  }
}
