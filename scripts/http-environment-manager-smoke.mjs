import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-environment-manager-'));
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/http-environment-manager');
const qaId=randomUUID(),otherId=randomUUID();
const qaToken='QA-only-fixture',stageToken='stage-only-fixture';
const servers=[],hits=[];
let app,page;
async function serve(name){
  const server=createServer((req,res)=>{
    hits.push([name,req.url,req.headers.authorization,req.headers.cookie??null]);
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.setHeader('Set-Cookie','session='+name+'; Max-Age=3600; Path=/');
    res.end(name+' accepted');
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function launch(){
  const executablePath=path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel');
  app=await _electron.launch({executablePath,args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const tab=name=>page.getByRole('tab',{name,exact:true});
const picker=()=>page.getByLabel('当前环境',{exact:true});
const url=()=>page.getByLabel('请求 URL',{exact:true});
const selected=()=>picker().locator('option:checked').innerText();
const manage=()=>page.getByRole('button',{name:'管理环境',exact:true}).click();
const inspect=pageEnv=>page.evaluate(async id=>(await window.reiPanel.http.listEnvironments()).find(env=>env.id===id),pageEnv);
async function shot(name){
  await page.mouse.move(0,0);await dialog().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function missing(draft){
  assert.equal(await selected(),'请选择环境');assert.equal(await url().inputValue(),draft);
  for(const name of ['发送','复制为 cURL','预览请求'])assert.ok(await button(name).isDisabled(),name);
}
try{
  await mkdir(shots,{recursive:true});
  const qa=await serve('QA'),stage=await serve('STAGE');
  await launch();
  await page.evaluate(async({qaId,otherId,qa,qaToken})=>{
    const api=window.reiPanel.http;
    await window.reiPanel.projects.create({id:otherId,name:'独立项目',category:'software'});
    await api.saveEnvironment({id:qaId,name:'QA',variables:[
      {key:'baseUrl',value:qa,secret:false},{key:'account',value:qaToken,secret:false},
      {key:'region',value:'华东',secret:false,enabled:false},{key:'privateValue',value:'private-fixture',secret:true}]});
    await api.saveProjectPolicy({auth:{kind:'bearer',variable:'account'}});
    for(const name of ['QA 订单','预发布订单','草稿']){
      await api.save({id:crypto.randomUUID(),name,request:{method:'GET',url:'/orders',headers:[],body:''}});
    }
  },{qaId,otherId,qa,qaToken});
  await button('接口').click();await button('GET QA 订单').click();await picker().selectOption(qaId);
  assert.equal(await button('项目请求设置').count(),0);await manage();
  await dialog().getByRole('button',{name:'服务基址',exact:true}).click();
  await dialog().getByLabel('服务基址变量').fill('unsaved');
  await dialog().getByRole('button',{name:'公共请求头',exact:true}).click();
  await button('继续编辑').click();
  assert.equal(await dialog().getByLabel('服务基址变量').inputValue(),'unsaved');
  await dialog().getByRole('button',{name:'QA',exact:true}).click();
  await button('放弃修改').click();
  await dialog().getByLabel('环境名称').fill('临时草稿');
  await dialog().getByRole('button',{name:'公共查询参数',exact:true}).click();
  await button('继续编辑').click();
  assert.equal(await dialog().getByLabel('环境名称').inputValue(),'临时草稿');
  await dialog().getByLabel('环境名称').fill('QA');
  await button('复制 QA').click();
  const expectedNames=['baseUrl','account','region','privateValue'];
  for(const [i,key] of expectedNames.entries())assert.equal(await dialog().getByLabel('变量名 '+(i+1),{exact:true}).inputValue(),key);
  const value=i=>dialog().getByLabel('变量值 '+i,{exact:true});
  assert.deepEqual(await Promise.all([1,2,3,4].map(i=>value(i).inputValue())),[qa,'','华东','']);
  assert.ok(!await dialog().getByLabel('启用变量 3').isChecked());
  assert.ok(await dialog().getByLabel('保密 2').isChecked());
  await dialog().getByLabel('环境名称').fill('Staging');await value(1).fill(stage);
  await shot('copy');await value(2).fill(stageToken);await button('保存环境').click();
  await button('复制 Staging').waitFor();await button('关闭').click();
  assert.equal(await selected(),'QA');assert.equal(hits.length,0);
  await button('发送').click();await page.getByText('QA accepted',{exact:true}).waitFor();
  await button('GET 预发布订单').click();await picker().selectOption({label:'Staging'});
  const stageId=await picker().inputValue();assert.notEqual(stageId,qaId);
  await button('发送').click();await page.getByText('STAGE accepted',{exact:true}).waitFor();
  await button('GET 草稿').click();await picker().selectOption(stageId);
  const draft=stage+'/orders?draft=keep';await url().fill(draft);
  await manage();await dialog().getByLabel('环境名称').fill('预发布');
  await button('保存环境').click();await button('删除 预发布').waitFor();
  await shot('manager');await button('关闭').click();
  assert.equal(await selected(),'预发布');assert.equal(await picker().inputValue(),stageId);
  assert.equal((await inspect(qaId)).variables[1].value,qaToken);
  assert.equal((await inspect(stageId)).variables[1].value,stageToken);
  assert.equal((await inspect(qaId)).variables[1].secret,true);
  assert.equal((await inspect(stageId)).variables[1].secret,true);
  await page.evaluate(async({stageId,otherId})=>{
    await window.reiPanel.httpForProject(otherId).saveEnvironment({id:stageId,name:'预发布',variables:[]});
  },{stageId,otherId});
  await manage();await button('删除 预发布').click();
  assert.deepEqual(await dialog().getByRole('listitem').allTextContents(),['预发布订单','草稿']);
  await shot('delete');await button('取消').click();assert.equal((await inspect(stageId)).name,'预发布');
  await button('删除 预发布').click();await button('删除环境').click();
  await button('复制 QA').waitFor();await button('关闭').click();await missing(draft);
  await tab('预发布订单').click();await missing('/orders');
  await tab('QA 订单').click();assert.equal(await selected(),'QA');assert.ok(await button('发送').isEnabled());
  await button('预览请求').click();assert.equal(await dialog().locator('.http-preview-target code').innerText(),qa+'/orders');
  await button('返回编辑').click();
  await tab('草稿').click();await app.close();app=undefined;
  await launch();await button('接口').click();await tab('草稿').click();await missing(draft);
  assert.equal(await inspect(stageId),undefined);
  const state=await page.evaluate(async({qaId,stageId,otherId})=>{
    const api=window.reiPanel.http;
    return {qaCookies:(await api.listCookies(qaId)).length,stageCookies:(await api.listCookies(stageId)).length,
      history:(await api.history({page:0})).items.length,other:(await window.reiPanel.httpForProject(otherId).listEnvironments())[0].name};
  },{qaId,stageId,otherId});
  assert.deepEqual(state,{qaCookies:1,stageCookies:0,history:2,other:'预发布'});
  await picker().selectOption(qaId);assert.ok(await button('发送').isEnabled());
  assert.deepEqual(hits,[['QA','/orders','Bearer '+qaToken,null],['STAGE','/orders','Bearer '+stageToken,null]]);
  await page.evaluate(()=>window.reiPanel.http.saveProjectPolicy({auth:{kind:'none'}}));
  await app.close();await launch();await button('接口').click();await picker().selectOption(qaId);
  await url().fill(qa+'/orders?reference={{account}}');await button('复制为 cURL').click();
  await page.getByText(/已复制/).first().waitFor();
  const curl=await app.evaluate(({clipboard})=>clipboard.readText());
  assert.ok(curl.includes('ACCOUNT') && !curl.includes(qaToken));
  console.log('PASS: QA 1 + staging 1; clone cleared credentials, rename retained tab bindings, cancelled deletion, two drafts preserved after deletion and restart, project isolation and cookie cleanup.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
