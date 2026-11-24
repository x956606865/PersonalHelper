import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-tabs-'));
const shots=path.resolve('docs/plans/assets/http-request-tabs');
const name='部署 清单.txt',note='QA 发布验收',bytes=Buffer.from('release=73\n');
const qaHits=[],localHits=[];
let app,uploaded,qaResponse,localResponse;
const qa=createServer(async(req,res)=>{
  qaHits.push([req.method,req.url]);
  qaResponse=res;
  try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
    const file=form.get('files');
    uploaded={note:form.get('note'),name:file.name,bytes:Buffer.from(await file.arrayBuffer())};
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.write('QA 已收到文件\n');
  }catch(error){res.destroy(error);}
});
const local=createServer((req,res)=>{
  localHits.push([req.method,req.url]);localResponse=res;
  res.writeHead(200,{'Content-Type':'application/json'});res.write('{"environment":"LOCAL",');
});
const start=async(server)=>{
  server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;
};
try{
  await mkdir(shots,{recursive:true});await writeFile(path.join(temp,name),bytes);
  const [qaUrl,localUrl]=await Promise.all([start(qa),start(local)]);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const env=page.getByLabel('当前环境'),url=page.getByLabel('请求 URL'),dialog=page.getByRole('dialog');
  const screenshot=name=>page.locator('main.http-page').screenshot({path:path.join(shots,name+'.png')});
  async function createEnv(name,base){
    await env.selectOption('new');await dialog.getByLabel('环境名称').fill(name);
    await dialog.getByLabel('变量值 1').fill(base);await button('保存环境').click();await dialog.waitFor({state:'hidden'});
  }
  async function save(name){
    await button('保存请求').click();await dialog.getByLabel('请求名称').fill(name);
    await button('保存').click();await tab(name).waitFor();
  }
  await button('接口').click();
  await createEnv('QA',qaUrl);
  await button('导入 cURL').click();await dialog.getByLabel('cURL 命令').fill("curl '{{baseUrl}}/upload?batch=qa73' -F 'note="+note+"' -F 'files=@manifest.txt'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[type=file]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,name)]});
  }finally{await session.detach();}
  await save('上传');
  await button('新建请求').click();await createEnv('本机',localUrl);
  await url.fill('{{baseUrl}}/health?detail=full');await save('查状态');
  await page.getByText('请求已保存',{exact:true}).first().waitFor({state:'hidden'});
  assert.equal(await page.getByRole('tab').count(),2);
  assert.deepEqual([qaHits.length,localHits.length],[0,0]);
  await tab('上传').click();assert.equal(await env.locator('option:checked').innerText(),'QA');
  await button('发送').click();await response.getByText('正在接收响应…',{exact:true}).waitFor();
  assert.deepEqual(uploaded,{name,note,bytes});await screenshot('upload-running');
  await tab('查状态').click();
  assert.equal(await env.locator('option:checked').innerText(),'本机');
  assert.equal(await page.getByLabel('参数值 1').inputValue(),'full');
  await button('发送').click();await response.getByText('正在接收响应…',{exact:true}).waitFor();
  await tab('上传').click();localResponse.end('"status":"healthy"}');
  await response.getByText('正在接收响应…',{exact:true}).waitFor();
  await tab('查状态').click();await response.getByText('200 OK',{exact:true}).waitFor();
  await button('原文').click();
  const body='{"environment":"LOCAL","status":"healthy"}';
  assert.equal(await response.getByLabel('响应原文').textContent(),body);
  assert.equal(qaResponse.destroyed,false);assert.equal(qaResponse.writableEnded,false);
  await screenshot('local-complete');
  await tab('上传').click();assert.equal(await page.getByLabel('目标主机').innerText(),new URL(qaUrl).host);
  const closed=once(qaResponse,'close',{signal:AbortSignal.timeout(10000)});
  await button('取消请求').click();await response.getByText('已取消',{exact:true}).waitFor();await closed;
  assert.equal(qaResponse.writableEnded,false);assert.equal(qaResponse.destroyed,true);
  assert.equal(await env.locator('option:checked').innerText(),'QA');assert.equal(await url.inputValue(),'{{baseUrl}}/upload?batch=qa73');
  assert.equal(await page.getByLabel('文本值 1').inputValue(),note);
  assert.equal(await page.locator('.http-file-field [data-selected=true]').innerText(),name);
  assert.ok(await button('发送').isEnabled());await screenshot('upload-canceled');
  await button('查询参数').click();assert.equal(await page.getByLabel('参数值 1').inputValue(),'qa73');
  await button('GET 查状态').click();assert.equal(await page.getByRole('tab').count(),2);
  assert.equal(await tab('查状态').getAttribute('aria-selected'),'true');
  await response.getByText('200 OK',{exact:true}).waitFor();
  assert.equal(await button('原文').getAttribute('aria-pressed'),'true');
  assert.equal(await response.getByLabel('响应原文').textContent(),body);
  assert.equal(await env.locator('option:checked').innerText(),'本机');
  assert.equal(await url.inputValue(),'{{baseUrl}}/health?detail=full');
  assert.deepEqual(qaHits,[['POST','/upload?batch=qa73']]);assert.deepEqual(localHits,[['GET','/health?detail=full']]);
  console.log(JSON.stringify({qaHits,localHits,disconnected:qaResponse.destroyed,retainedFile:name,localBody:body}));
}finally{
  try{await app?.close();}finally{for(const server of [qa,local]){server.closeAllConnections();server.close();}
    await rm(temp,{recursive:true,force:true});}
}
