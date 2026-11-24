import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const records=Array.from({length:100},(_,i)=>i===72
  ?{id:i+1,status:'failed',error:{code:'UPLOAD_HASH_MISMATCH',message:'文件摘要与上传清单不一致'}}
  :{id:i+1,status:'verified'});
const body=JSON.stringify({uploads:records});
let requests=0,app,page;
const server=createServer((req,res)=>{
  requests++;
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(body);
});
const profile=await mkdtemp(path.join(tmpdir(),'rei-http-json-'));
const shots=path.resolve('docs/plans/assets/http-json-viewer');
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();
  await page.emulateMedia({reducedMotion:'reduce'});page.setDefaultTimeout(10000);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();await page.getByLabel('请求 URL').fill('http://127.0.0.1:'+server.address().port+'/uploads');
  assert.equal(requests,0);await button('发送').click();
  const response=page.getByRole('region',{name:'响应',exact:true});
  const tree=response.getByLabel('格式化 JSON',{exact:true});
  const find=response.getByRole('textbox',{name:'搜索字段名或值'});
  const result=row=>tree.locator('.http-json-line').filter({hasText:row});
  async function assertInView(locator){
    await locator.waitFor();
    assert.equal(await locator.evaluate(node=>{
      const r=node.getBoundingClientRect(),p=node.closest('pre').getBoundingClientRect();
      return r.top>=p.top && r.bottom<=p.bottom+1;
    }),true,await locator.innerText());
  }
  await tree.waitFor();
  assert.equal(await button('格式化').getAttribute('aria-pressed'),'true');
  const array=button('折叠数组 "uploads"');
  await array.click();assert.equal(await result('"id":').count(),0);
  await response.screenshot({path:path.join(shots,'folded.png')});
  await page.keyboard.press('Meta+f');await find.fill('id');
  assert.equal(await response.getByRole('status').innerText(),'1 / 100');
  await find.press('Enter');assert.equal(await response.getByRole('status').innerText(),'2 / 100');
  assert.match(await tree.locator('[data-active=true]').innerText(),/"id": 2,/);
  await find.press('Shift+Enter');assert.match(await tree.locator('[data-active=true]').innerText(),/"id": 1,/);
  await find.fill('absent-field');assert.equal(await response.getByRole('status').innerText(),'无匹配');
  await find.press('Escape');await array.click();
  await page.keyboard.press('Meta+f');await find.fill('UPLOAD_HASH_MISMATCH');
  await tree.locator('mark').getByText('UPLOAD_HASH_MISMATCH',{exact:true}).waitFor();
  assert.equal(await response.getByRole('status').innerText(),'1 / 1');
  await assertInView(result('"id": 73,'));
  await assertInView(result('"message": "文件摘要与上传清单不一致"'));
  await assertInView(result('"code": "UPLOAD_HASH_MISMATCH"'));
  await response.screenshot({path:path.join(shots,'match.png')});
  await button('折叠对象 "error"').click();assert.equal(await result('"code":').count(),0);
  await button('展开对象 "error"').click();await result('"code":').waitFor();
  await button('原文').click();
  const raw=response.getByLabel('响应原文');
  assert.equal(await raw.textContent(),body);assert.equal((await raw.textContent()).split('\n').length,1);
  assert.equal(await raw.evaluate(node=>getComputedStyle(node).whiteSpace),'pre');
  await response.screenshot({path:path.join(shots,'raw.png')});
  assert.equal(requests,1);
  console.log(JSON.stringify({records:records.length,found:records[72],rawBytes:Buffer.byteLength(body),rawLines:1,requests}));
}catch(error){
  console.error(await page?.locator('.http-json-code').evaluate(node=>({top:node.scrollTop,height:node.clientHeight,first:node.innerText.slice(0,160),end:node.innerText.slice(-160),all:node.scrollHeight,mark:node.querySelector('mark')?.textContent})).catch(()=>null));
  throw error;
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
