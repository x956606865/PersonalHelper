import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-header-names-'));
const shots=path.resolve('docs/plans/assets/http-header-names');
const hits=[];
const server=createServer((req,res)=>{
  hits.push({url:req.url,headers:req.headersDistinct});
  res.end('Headers received');
});
let app;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({
    executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],
  });
  const page=await app.firstWindow();
  page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const field=(kind,row)=>page.getByLabel('请求头'+kind+' '+row,{exact:true});
  const menu=page.getByRole('listbox',{name:'请求头名称建议'});
  const focused=field=>field.evaluate(el=>document.activeElement===el);
  await button('接口').click();
  await page.getByLabel('请求 URL').fill('http://127.0.0.1:'+server.address().port+'/headers');
  await button('请求头').click();await button('添加请求头').click();
  const name=field('名称',1);
  await name.pressSequentially('aCc');
  assert.deepEqual(await menu.getByRole('option').allTextContents(),['Accept','Accept-Encoding','Accept-Language']);
  await name.press('ArrowUp');await name.press('ArrowDown');await name.press('ArrowUp');
  assert.equal(await menu.getByRole('option',{selected:true}).textContent(),'Accept-Language');
  assert.ok(await focused(name));
  const anchor=await name.boundingBox(),box=await menu.boundingBox();
  assert.ok(Math.abs(box.x-anchor.x)<3 && Math.abs(box.y-anchor.y-anchor.height)<10,'menu is anchored to header name');
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'suggestions.png')});
  await name.press('Tab');await menu.waitFor({state:'hidden'});
  assert.equal(await name.inputValue(),'Accept-Language');
  assert.ok(await focused(field('值',1)));
  await page.keyboard.type('zh-CN');

  await button('添加请求头').click();
  const custom=field('名称',2);
  await custom.fill('Ac');await custom.press('Escape');await menu.waitFor({state:'hidden'});
  assert.equal(await custom.inputValue(),'Ac');assert.ok(await focused(custom));
  await custom.fill('X-Trace-Id');assert.equal(await menu.count(),0);
  await custom.press('Tab');assert.ok(await focused(field('值',2)));await page.keyboard.type('trace-42');
  await button('添加请求头').click();
  await field('名称',3).fill('cach');await menu.getByRole('option',{name:'Cache-Control'}).click();
  assert.ok(await focused(field('值',3)));await page.keyboard.type('no-cache');
  assert.equal(hits.length,0);
  await button('发送').click();await page.getByText('Headers received',{exact:true}).waitFor();
  assert.equal(hits.length,1);assert.equal(hits[0].url,'/headers');
  for(const [key,value] of [['accept-language','zh-CN'],['x-trace-id','trace-42'],['cache-control','no-cache']]){
    assert.deepEqual(hits[0].headers[key],[value]);
  }
  console.log('PASS: case-insensitive options, keyboard and mouse fill, focus, Escape, custom header; one explicit request.');
}finally{
  try{await app?.close();}
  finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
