import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-workspace-'));
const profile=path.join(temp,'profile'),shots=path.resolve('docs/plans/assets/http-workspace');
const hits={QA:[],本机:[]},servers=[];
let app,page;
async function listen(name){
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    hits[name].push({method:req.method,url:req.url,body:Buffer.concat(chunks).toString()});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({environment:name,created:true}));
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
const button=name=>page.getByRole('button',{name,exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const env=()=>page.getByLabel('当前环境');
const active=name=>page.getByRole('tab',{selected:true,name,exact:true}).waitFor();
const labels=()=>page.getByRole('tablist',{name:'请求标签'}).getByRole('tab').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('aria-label')));
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function quit(){
  const closed=app.waitForEvent('close');
  await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;app=undefined;
}
async function shot(name){await page.mouse.move(15,25);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
try{
  await mkdir(shots,{recursive:true});
  const urls=await Promise.all([listen('QA'),listen('本机')]);await launch();
  const envIds=await page.evaluate(async urls=>{
    const http=window.reiPanel.http,envIds=[];
    for(const [i,name] of ['QA','本机'].entries()){
      const id=crypto.randomUUID();envIds.push(id);
      await http.saveEnvironment({id,name,variables:[{key:'baseUrl',value:urls[i],secret:false}]});
    }
    for(const [method,name] of [['GET','查订单'],['POST','创建订单']]){
      const post=method==='POST';
      await http.save({id:crypto.randomUUID(),name,request:{url:'{{baseUrl}}/orders'+(post?'':'?status=all&debug=1'),method,
        headers:post?[['Content-Type','application/json']]:[],body:post?'{}':''}});
    }
    return envIds;
  },urls);
  const saved=()=>page.evaluate(()=>window.reiPanel.http.list());
  const original=await saved();await button('接口').click();
  await button('GET 查订单').click();await env().selectOption(envIds[0]);
  await page.getByLabel('参数值 1').fill('failed');await page.getByLabel('启用参数 2').uncheck();
  await button('POST 创建订单').click();await env().selectOption(envIds[1]);
  const unfinished='{\n  "note": "晚班",\n  "count": \n}';
  const caret=unfinished.indexOf('\n}');
  await body().fill(unfinished);
  await body().press('Meta+ArrowDown');await body().press('ArrowLeft');await body().press('ArrowLeft');
  assert.equal(await body().evaluate(el=>el.selectionStart),caret);
  assert.deepEqual(hits,{QA:[],本机:[]});await quit();await launch();await button('接口').click();
  await active('创建订单');await page.getByRole('heading',{name:'创建订单',exact:true}).waitFor();
  assert.deepEqual(await labels(),['查订单','创建订单']);assert.equal(await env().inputValue(),envIds[1]);
  assert.equal(await body().inputValue(),unfinished);
  assert.deepEqual(await body().evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,caret,caret]);
  await shot('restored');await page.keyboard.insertText('3');
  const finalBody=unfinished.slice(0,caret)+'3'+unfinished.slice(caret);
  assert.equal(await body().inputValue(),finalBody);
  await tab('查订单').click();assert.equal(await env().inputValue(),envIds[0]);
  assert.equal(await page.getByLabel('参数值 1').inputValue(),'failed');
  assert.equal(await page.getByLabel('参数值 2').inputValue(),'1');assert.equal(await page.getByLabel('启用参数 2').isChecked(),false);
  await shot('qa-draft');await tab('创建订单').click();assert.deepEqual(await saved(),original);
  assert.deepEqual(hits,{QA:[],本机:[]});await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  const expected={QA:[],本机:[{method:'POST',url:'/orders',body:finalBody}]};assert.deepEqual(hits,expected);

  // An unnamed tab with a local file is restored with its filename only.
  await button('新建请求').click();await page.getByLabel('请求方法').selectOption('POST');await page.getByLabel('请求 URL').fill('{{baseUrl}}/upload');
  await button('请求体').click();await page.getByLabel('正文格式').selectOption('multipart/form-data');
  await button('文件字段').click();await page.getByLabel('字段名称 1').fill('files');
  const name='中文 附件.txt',file=path.join(temp,name);await writeFile(file,'ephemeral content');
  await page.getByLabel('选择文件 1').setInputFiles(file);await page.locator('.http-file-field [data-selected=true]').waitFor();
  const names=await labels();assert.equal(names.length,3);await quit();await rm(file);await launch();await button('接口').click();
  await active(names[2]);assert.deepEqual(await labels(),names);
  assert.equal(await page.getByLabel('字段名称 1').inputValue(),'files');await page.getByText('待选择 · '+name,{exact:true}).waitFor();
  assert.equal(await button('发送').isDisabled(),true);await shot('reselect-file');
  await button('关闭 '+names[2]).click();await page.getByRole('dialog').getByRole('button',{name:'放弃修改'}).click();
  await tab(names[2]).waitFor({state:'detached'});await quit();await launch();await button('接口').click();await active('创建订单');
  assert.deepEqual(await labels(),['查订单','创建订单']);await page.getByRole('region',{name:'响应'}).getByText('发送请求后在这里查看响应。',{exact:true}).waitFor();
  assert.deepEqual(hits,expected);assert.deepEqual(await saved(),original);
  console.log(JSON.stringify({restoredTabs:2,caret,fileReselection:true,closedTabRestored:false,requestsBeforeSend:0,qa:hits.QA.length,local:hits.本机.length}));
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(temp,{recursive:true,force:true});}
}
