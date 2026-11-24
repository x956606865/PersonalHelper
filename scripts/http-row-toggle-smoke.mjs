import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-rows-'));
const shots=path.resolve('docs/plans/assets/http-row-toggles');
const hits=[];
const service=createServer((req,res)=>{
  const entry={url:req.url,debug:req.headers['x-debug']??null};
  hits.push(entry);res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.end('请求 '+hits.length+' · '+req.url+' · X-Debug '+(entry.debug??'未发送'));
});
let app,page,lastCommand;
const button=name=>page.getByRole('button',{name,exact:true});
const check=name=>page.getByRole('checkbox',{name,exact:true});
const url=()=>page.getByLabel('请求 URL');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
async function copy(){
  const feedback=page.getByText('已复制 cURL',{exact:true});
  await feedback.waitFor({state:'hidden'});await button('复制为 cURL').click();await feedback.waitFor();
  lastCommand=await app.evaluate(({clipboard})=>clipboard.readText());return lastCommand;
}
async function shot(name){await page.locator('main.http-page').screenshot({path:path.join(shots,name+'.png')});}
try{
  await mkdir(shots,{recursive:true});service.listen(0,'127.0.0.1');await once(service,'listening');
  const base='http://127.0.0.1:'+service.address().port+'/releases';
  await launch();const dialog=page.getByRole('dialog');
  await button('导入 cURL').click();await dialog.getByLabel('cURL 命令').fill("curl '"+base+"?tag=beta&tag=stable' -H 'X-Debug: 1'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  assert.ok(await check('启用参数 1').isChecked());assert.ok(await check('启用参数 2').isChecked());
  await check('启用参数 1').uncheck();assert.equal(await url().inputValue(),base+'?tag=stable');
  await button('请求头').click();await check('启用请求头 1').uncheck();
  // A missing variable in a paused row must not prevent copy or send.
  await button('添加请求头').click();await page.getByLabel('请求头名称 2').fill('X-Optional');
  await page.getByLabel('请求头值 2').fill('{{missing}}');await check('启用请求头 2').uncheck();
  await button('保存请求').click();await dialog.getByLabel('请求名称').fill('发布列表');await button('保存').click();
  await dialog.waitFor({state:'hidden'});await app.close();app=undefined;
  await launch();await button('GET 发布列表').click();
  assert.equal(await check('启用参数 1').isChecked(),false);assert.equal(await page.getByLabel('参数值 1').inputValue(),'beta');
  assert.equal(await page.getByLabel('参数值 2').inputValue(),'stable');await shot('query-paused');
  await button('请求头').click();assert.equal(await check('启用请求头 1').isChecked(),false);
  assert.equal(await page.getByLabel('请求头值 1').inputValue(),'1');await shot('headers-paused');
  await app.evaluate(async({clipboard,ClipboardItem})=>{
    globalThis.priorHttpClipboard=await Promise.all((await clipboard.read()).map(async item=>
      new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
  });
  const paused=await copy();assert.ok(paused.includes(base+'?tag=stable'));assert.doesNotMatch(paused,/beta|X-Debug|X-Optional|missing/i);
  assert.equal(hits.length,0);
  await button('发送').click();await page.getByText('请求 1 · /releases?tag=stable · X-Debug 未发送',{exact:true}).waitFor();
  assert.deepEqual(hits,[{url:'/releases?tag=stable',debug:null}]);
  await check('启用请求头 1').focus();await page.keyboard.press('Space');
  assert.ok(await check('启用请求头 1').isChecked());
  await button('查询参数').click();await check('启用参数 1').check();
  assert.equal(await url().inputValue(),base+'?tag=beta&tag=stable');
  const all=await copy();assert.ok(all.includes(base+'?tag=beta&tag=stable'));assert.match(all,/X-Debug: 1/i);assert.doesNotMatch(all,/X-Optional|missing/i);
  assert.equal(hits.length,1);
  await button('发送').click();await page.getByText('请求 2 · /releases?tag=beta&tag=stable · X-Debug 1',{exact:true}).waitFor();
  await page.getByText('已复制 cURL',{exact:true}).waitFor({state:'hidden'});await shot('restored');
  assert.deepEqual(hits,[{url:'/releases?tag=stable',debug:null},{url:'/releases?tag=beta&tag=stable',debug:'1'}]);
  console.log(JSON.stringify({afterFirstCopy:0,afterSecondCopy:1,hits,restoredAfterRestart:true}));
}finally{
  try{
    if(app && lastCommand)await app.evaluate(async({clipboard},command)=>{
      if(await clipboard.readText()!==command)return;
      if(globalThis.priorHttpClipboard.length)await clipboard.write(globalThis.priorHttpClipboard);else clipboard.clear();
    },lastCommand);
  }finally{
    try{await app?.close();}finally{service.closeAllConnections();service.close();await rm(profile,{recursive:true,force:true});}
  }
}
