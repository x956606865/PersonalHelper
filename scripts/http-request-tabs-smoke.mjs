import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-tabs-'));
const switchModules=process.argv.includes('--switch-modules');
const shots=path.resolve('docs/plans/assets',switchModules?'http-module-switch':'http-request-tabs');
const name='部署 清单.txt',note='QA 发布验收',bytes=Buffer.from('release=73\n');
const qaHits=[],localHits=[];
let app,page,uploaded,qaResponse,localResponse;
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
  if(switchModules)await writeFile(path.join(temp,'.zshrc'),'HISTFILE=/dev/null\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    env:switchModules?{...process.env,ZDOTDIR:temp}:process.env,
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const env=page.getByLabel('当前环境'),url=page.getByLabel('请求 URL'),dialog=page.getByRole('dialog');
  const screenshot=name=>page.locator('main.http-page').screenshot({path:path.join(shots,name+'.png')});
  async function createEnv(name,base){
    await newEnvironment(page);await dialog.getByLabel('环境名称').fill(name);
    await dialog.getByLabel('变量值 1').fill(base);await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});
  }
  async function save(name){
    await button('保存请求').click();await dialog.getByLabel('请求名称').fill(name);
    await button('保存').click();await tab(name).waitFor();
  }
  await button('接口').click();
  await createEnv('QA',qaUrl);
  await button('导入').click();await dialog.getByLabel('导入内容').fill("curl '{{baseUrl}}/upload?batch=qa73' -F 'note="+note+"' -F 'files=@manifest.txt'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[type=file]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,name)]});
  }finally{await session.detach();}
  if(switchModules)await page.getByLabel('文本值 1').fill('已保存的旧备注');
  await save('上传');
  if(switchModules)await page.getByLabel('文本值 1').fill(note);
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
  if(switchModules){
    const nav=page.getByRole('navigation',{name:'主导航'});
    await tab('查状态').focus();
    await nav.getByRole('button',{name:'终端',exact:true}).click();
    const terminal=page.getByRole('main',{name:'终端'});
    const editor=terminal.getByLabel('命令编辑器');
    await editor.fill('git status');
    assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
    assert.equal(await page.locator('main.http-page').isVisible(),false);
    localResponse.end('"status":"healthy"}');
    // Observe completion through read-only history while the terminal still owns focus.
    await page.waitForFunction(async()=>(await window.reiPanel.http.history({page:0})).items.some(
      item=>item.name==='查状态' && item.environmentName==='本机' && item.status===200));
    assert.equal(await editor.inputValue(),'git status');
    assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
    assert.equal(qaResponse.destroyed,false);
    await terminal.screenshot({path:path.join(shots,'terminal.png')});
    await nav.getByRole('button',{name:'接口',exact:true}).click();
    assert.deepEqual(await page.getByRole('tablist',{name:'请求标签'}).getByRole('tab').evaluateAll(
      nodes=>nodes.map(node=>node.getAttribute('aria-label'))),['上传','查状态']);
    assert.equal(await tab('查状态').getAttribute('aria-selected'),'true');
    assert.equal(await tab('查状态').evaluate(el=>el===document.activeElement),true);
  }else{
    await tab('上传').click();localResponse.end('"status":"healthy"}');
    await response.getByText('正在接收响应…',{exact:true}).waitFor();await tab('查状态').click();
  }
  await response.getByText('200 OK',{exact:true}).waitFor();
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
  console.log(JSON.stringify({switchModules,qaHits,localHits,disconnected:qaResponse.destroyed,retainedFile:name,localBody:body}));
}finally{
  try{
    if(switchModules && app && page && !page.isClosed()){
      const closed=app.waitForEvent('close',{timeout:20000});
      await app.evaluate(({app})=>app.quit()).catch(()=>{});
      await Promise.race([closed,page.getByRole('button',{name:'停止并退出',exact:true}).click().catch(e=>{if(!page.isClosed())throw e;})]);
      await closed;
    }else await app?.close();
  }finally{for(const server of [qa,local]){server.closeAllConnections();server.close();}
    await rm(temp,{recursive:true,force:true});}
}
