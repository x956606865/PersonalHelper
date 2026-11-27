import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-response-var-'));
const shots=path.resolve('docs/plans/assets/http-response-variable');
const hits=[];
function endpoint(name){
  return createServer((req,res)=>{
    hits.push([name,req.method,req.url]);
    res.setHeader('Content-Type','application/json; charset=utf-8');
    if(name==='QA' && req.method==='POST' && req.url==='/deployments'){
      res.writeHead(201);res.end(JSON.stringify({data:{id:'qa-73',status:'created'}}));return;
    }
    const id=name==='QA'?'qa-73':'local-17';
    if(req.method==='GET' && req.url==='/deployments/'+id){res.end(JSON.stringify({id,environment:name}));return;}
    res.writeHead(404);res.end('{}');
  });
}
const qa=endpoint('QA'),local=endpoint('本机');
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;}
let app;
try{
  const [qaUrl,localUrl]=await Promise.all([listen(qa),listen(local)]);
  await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const dialog=page.getByRole('dialog'),env=page.getByLabel('当前环境'),url=page.getByLabel('请求 URL');
  const response=page.getByRole('region',{name:'响应'});
  const shot=name=>page.screenshot({path:path.join(shots,name+'.png')});
  async function environment(name,base,value){
    await newEnvironment(page);await dialog.getByLabel('环境名称').fill(name);await dialog.getByLabel('变量值 1').fill(base);
    if(value){
      await button('添加变量').click();await dialog.getByLabel('变量名 3').fill('deploymentId');await dialog.getByLabel('变量值 3').fill(value);
    }
    await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});return env.inputValue();
  }
  async function nameTab(name){
    await button('保存请求').click();await dialog.getByLabel('请求名称').fill(name);await button('保存').click();await dialog.waitFor({state:'hidden'});
  }
  await button('接口').click();const localId=await environment('本机',localUrl,'local-17'),qaId=await environment('QA',qaUrl);
  const template='{{baseUrl}}/deployments/{{deploymentId}}';
  await url.fill(template);await nameTab('查询部署');assert.equal(await button('发送').isEnabled(),false);
  await button('新建请求').click();await url.fill('{{baseUrl}}/deployments');await page.getByLabel('请求方法').selectOption('POST');
  await nameTab('创建部署');await button('发送').click();await response.getByText('201 Created',{exact:true}).waitFor();
  const row=response.locator('.http-json-line').filter({hasText:'"qa-73"'});
  const extract=row.getByRole('button',{name:'存为环境变量'});
  await page.getByText('请求已保存',{exact:true}).first().waitFor({state:'hidden'});await row.hover();await shot('field-action');await extract.click();
  await dialog.getByText('data.id',{exact:true}).waitFor();await dialog.getByText('qa-73',{exact:true}).waitFor();
  const key=dialog.getByLabel('变量名');await key.fill('deploymentId');await key.press('Escape');
  await tab('查询部署').click();assert.equal(await button('发送').isEnabled(),false);
  await tab('创建部署').click();await row.hover();await extract.click();await key.fill('deploymentId');await shot('save-field');
  await button('保存变量').click();await dialog.waitFor({state:'hidden'});
  await tab('查询部署').click();assert.equal(await env.inputValue(),qaId);assert.equal(await url.inputValue(),template);
  assert.equal(await button('发送').isEnabled(),true);assert.deepEqual(hits,[['QA','POST','/deployments']]);
  await button('发送').click();await response.getByText('"qa-73"',{exact:true}).waitFor();
  assert.deepEqual(hits,[['QA','POST','/deployments'],['QA','GET','/deployments/qa-73']]);await shot('qa-detail');
  await env.selectOption(localId);assert.equal(await url.inputValue(),template);assert.equal(hits.length,2);
  await button('发送').click();await response.getByText('"local-17"',{exact:true}).waitFor();await shot('local-detail');
  assert.deepEqual(hits,[['QA','POST','/deployments'],['QA','GET','/deployments/qa-73'],['本机','GET','/deployments/local-17']]);
  const values=await page.evaluate(async()=>Object.fromEntries((await window.reiPanel.http.listEnvironments()).map(e=>[e.name,e.variables.find(v=>v.key==='deploymentId')?.value])));
  assert.deepEqual(values,{QA:'qa-73','本机':'local-17'});
  console.log(JSON.stringify({hits,values,detailRequestsBeforeSend:0}));
}finally{
  try{await app?.close();}finally{for(const server of [qa,local]){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
