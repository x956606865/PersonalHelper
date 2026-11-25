import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-input-review-'));
const shots=path.resolve('docs/plans/assets/review-repairs');
const hits=[];
const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  hits.push({url:req.url,method:req.method,body:Buffer.concat(chunks).toString()});
  res.end('received '+req.method);
});
let app;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/orders';
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();
  page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>window.reiPanel.http.saveEnvironment({id:crypto.randomUUID(),name:'QA',variables:[{key:'suffix',value:'',secret:false}]}));
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();
  await page.getByLabel('当前环境').selectOption({label:'QA'});
  const url=page.getByLabel('请求 URL',{exact:true});
  await url.fill(base+'?q={{suffix}}&tag=1&tag=2');
  const label=(kind,i)=>page.getByLabel('参数'+kind+' '+i,{exact:true});
  await button('添加参数').click();await label('名称',4).waitFor();
  assert.equal(await url.inputValue(),base+'?q={{suffix}}&tag=1&tag=2');
  await button('请求头').click();await button('查询参数').click();await label('名称',4).waitFor();
  await label('名称',4).fill('page');await label('值',4).fill('3');
  await button('添加参数').click();await label('名称',5).waitFor();
  assert.equal(await button('发送').isEnabled(),true);
  assert.deepEqual(hits,[]);
  await button('发送').click();await page.getByText('received GET',{exact:true}).waitFor();
  assert.deepEqual(hits,[{url:'/orders?q=&tag=1&tag=2&page=3',method:'GET',body:''}]);
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'query-rows.png')});
  await button('导入请求').click();const dialog=page.getByRole('dialog');
  const command="curl -sX POST -v --verbose -H 'Content-Type: text/plain' --data-raw $'\\xe4\\xb8\\xad\\u6587' '"+base+"'";
  await dialog.getByLabel('导入内容').fill(command);
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  assert.equal(await page.getByLabel('请求体',{exact:true}).inputValue(),'中文');
  assert.equal(hits.length,1);await button('发送').click();await page.getByText('received POST',{exact:true}).waitFor();
  assert.deepEqual(hits[1],{url:'/orders',method:'POST',body:'中文'});assert.equal(hits.length,2);
  console.log('PASS: blank query drafts, empty ordinary variable, duplicate order, cURL option clusters, UTF-8 and Unicode body.');
}finally{
  try{await app?.close();}
  finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
