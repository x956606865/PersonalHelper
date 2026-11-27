import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-unified-import-'));
const shots=path.resolve('docs/plans/assets/http-unified-import');
const hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end('fixture');});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const picker=()=>page.getByLabel('当前环境',{exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(7000);
  await (await app.browserWindow(page)).evaluate(w=>w.setContentSize(1260,820));
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
  await page.locator('button[aria-label="管理环境"]:enabled').waitFor();
}
const fixture=(name,content)=>({name,mimeType:'text/plain',buffer:Buffer.from(typeof content==='string'?content:JSON.stringify(content))});
async function files(...inputs){await dialog().getByLabel('导入文件').setInputFiles(inputs);}
async function saved(){return page.evaluate(async()=>({envs:await window.reiPanel.http.listEnvironments(),reqs:await window.reiPanel.http.list()}));}
async function confirm(label){await dialog().getByRole('button',{name:label,exact:true}).click();await dialog().waitFor({state:'hidden'});}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const host='http://127.0.0.1:'+server.address().port;
  await launch();assert.deepEqual(await picker().locator('option').allTextContents(),['无环境']);
  const apifox=fixture('export.txt',{apiCollection:[{api:{name:'仅供预览',method:'GET',path:'/unused'}}],environments:[{name:'联调',baseUrl:host+'/dev',variables:[]}]});
  await button('管理环境').click();assert.equal(await dialog().getByRole('button',{name:'导入',exact:true}).count(),0);await button('关闭').click();
  await button('导入').click();await files(apifox);
  assert.equal(await dialog().getByLabel('全选请求').isChecked(),true);await dialog().getByLabel('全选请求').uncheck();
  await dialog().getByRole('button',{name:'导入 1 个环境'}).click();
  await dialog().waitFor({state:'hidden'});assert.deepEqual((await saved()).reqs,[]);
  const collection=fixture('data-a.txt',{info:{name:'订单'},item:[{name:'查订单',request:{method:'GET',url:'{{baseUrl}}/orders'}}]});
  const env=fixture('data-b.txt',{_postman_variable_scope:'environment',name:'QA',values:[{key:'baseUrl',value:host+'/qa'},{key:'ticket',type:'secret',value:'only-test'},{key:'region',value:'华东'}]});
  await button('导入').click();await files(collection,env);await dialog().getByText('1 条请求 · 1 个环境').waitFor();
  await dialog().screenshot({path:path.join(shots,'mixed.png')});
  assert.equal((await saved()).envs.length,1);await confirm('导入 1 条请求、1 个环境');
  const bruno=fixture('bruno.json',{info:{type:'bruno-environment'},environments:[
    {name:'预发',extends:'基础',variables:[{name:'region',value:'east',enabled:false}]},{name:'基础',variables:[{name:'host',value:host},{name:'credential',value:'private-fixture',secret:true}]}]});
  const hop=fixture('hop.json',[{v:2,id:'test',name:'测试',variables:[{key:'version',currentValue:'',initialValue:'v3',secret:false}]}]);
  await button('导入').click();await files(bruno,hop);await dialog().getByText('Bruno、Hoppscotch',{exact:true}).waitFor();
  assert.equal(await dialog().getByLabel('导入到文件夹').count(),0);await confirm('导入 3 个环境');
  const insomnia='type: environment.insomnia.rest/5.0\nname: Workspace\nenvironments:\n  name: 通用\n  data: {region: us, privateField: fixture, tier: standard}\n  confidentialKeys: [privateField]\n  subEnvironments:\n    - name: 亚太\n      data: {region: ap}';
  await button('导入').click();await dialog().getByLabel('导入内容').fill(insomnia);await button('预览').click();await confirm('导入 2 个环境');
  const v4=fixture('v4.json',{_type:'export',resources:[
    {_type:'environment',_id:'env1',parentId:'w1',name:'Legacy',data:{region:'eu'}},
    {_type:'environment',_id:'env2',parentId:'env1',name:'旧版联调',data:{version:4}}]});
  await button('导入').click();await files(v4);await confirm('导入 2 个环境');
  await button('导入').click();await files(env);await dialog().getByLabel('QA (2)').waitFor();
  await button('取消').click();assert.deepEqual(hits,[]);
  await app.close();await launch();
  const {envs,reqs}=await saved();assert.equal(reqs.length,1);assert.equal(envs.length,9);
  function vars(name){return Object.fromEntries(envs.find(e=>e.name===name).variables.map(v=>[v.key,v]));}
  assert.equal(vars('预发').host.value,host);assert.equal(vars('预发').credential.value,'');assert.equal(vars('预发').region.enabled,false);
  assert.equal(vars('测试').version.value,'v3');assert.equal(vars('亚太').region.value,'ap');assert.equal(vars('亚太').tier.value,'standard');assert.equal(vars('亚太').privateField.value,'');
  assert.equal(vars('旧版联调').region.value,'eu');assert.equal(vars('QA').ticket.value,'');assert.equal(vars('QA').ticket.secret,true);
  await picker().getByRole('option',{name:'QA',exact:true}).waitFor({state:'attached'});
  assert.deepEqual((await picker().locator('option').allTextContents()).sort(),['无环境',...envs.map(e=>e.name)].sort());
  await button('GET 查订单').click();await picker().selectOption({label:'QA'});
  await page.locator('.http-page-tools').screenshot({path:path.join(shots,'toolbar.png')});
  await button('管理环境').click();
  assert.equal(await dialog().getByLabel('环境名称').inputValue(),'QA');
  await dialog().getByLabel('变量值 3',{exact:true}).fill('华南');
  await dialog().screenshot({path:path.join(shots,'manager.png')});
  const win=await app.browserWindow(page);
  await win.evaluate(w=>w.setContentSize(960,640));
  await page.waitForFunction(()=>innerWidth===960);
  for(const area of [dialog(),dialog().locator('.http-env-editor')]){
    assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await win.evaluate(w=>w.setContentSize(1260,820));
  await dialog().getByRole('button',{name:'测试',exact:true}).click();
  await button('继续编辑').click();assert.equal(await dialog().getByLabel('变量值 3',{exact:true}).inputValue(),'华南');
  await button('保存环境').click();await page.waitForFunction(async()=>(await window.reiPanel.http.listEnvironments()).find(e=>e.name==='QA').variables.find(v=>v.key==='region').value==='华南');
  await dialog().getByRole('button',{name:'测试',exact:true}).click();assert.equal(await dialog().getByLabel('环境名称').inputValue(),'测试');
  await dialog().getByLabel('变量值 1',{exact:true}).fill('v4');await button('保存并关闭').click();await dialog().waitFor({state:'hidden'});
  assert.equal(await picker().locator('option:checked').innerText(),'QA');
  assert.equal((await saved()).envs.find(e=>e.name==='测试').variables[0].value,'v4');
  assert.deepEqual(hits,[]);
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();assert.deepEqual(hits,['/qa/orders']);
  console.log('PASS five sources, nine persisted environments, mixed-file import, single import entry, inherited variables, secret redaction, cancel, restart and exactly one explicit send.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
