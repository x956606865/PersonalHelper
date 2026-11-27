import {editCurrentEnvironment,newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-env-'));
const shots=path.resolve('docs/plans/assets/http-environments');
const servers=[];
async function endpoint(name){
  const token=randomUUID(),requests=[];
  const server=createServer((req,res)=>{
    requests.push({host:req.headers.host,path:req.url,auth:req.headers.authorization});
    res.writeHead(req.headers.authorization==='Bearer '+token?200:401,{'Content-Type':'application/json'});
    res.end(JSON.stringify({environment:name,authorization:req.headers.authorization},null,2));
  });
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  return {name,host,base:'http://'+host,requests,token};
}
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const envSelect=()=>page.getByLabel('当前环境');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function createEnv(env,token){
  await newEnvironment(page);
  const dlg=page.getByRole('dialog',{name:'管理环境'});
  await dlg.getByLabel('环境名称').fill(env.name);
  await dlg.getByLabel('变量值 1').fill(env.base);
  await dlg.getByLabel('变量值 2').fill(token);
  assert.equal(await dlg.getByLabel('变量值 2').getAttribute('type'),'password');
  await dlg.getByRole('button',{name:'添加变量'}).click();
  await dlg.getByLabel('变量名 3').fill('service');
  await dlg.getByLabel('变量值 3').fill('库存 & API');
  await saveAndSelectEnvironment(page);await dlg.waitFor({state:'hidden'});
}
async function verifyResponse(env){
  const response=page.getByRole('region',{name:'响应'});
  await response.getByText('200 OK',{exact:true}).waitFor();
  await response.getByRole('button',{name:'原文',exact:true}).click();
  assert.deepEqual(JSON.parse(await response.getByLabel('响应原文').innerText()),{environment:env.name,authorization:'Bearer ••••'});
  assert.deepEqual(env.requests,[{host:env.host,path:'/health?service='+encodeURIComponent('库存 & API'),auth:'Bearer '+env.token}]);
}
try{
  const local=await endpoint('本机'),qa=await endpoint('QA');
  const counts=()=>[local.requests.length,qa.requests.length];
  await mkdir(shots,{recursive:true});await launch();
  await button('导入').click();
  const url='{{baseUrl}}/health?service={{service}}';
  await page.getByRole('textbox',{name:'导入内容'}).fill("curl '"+url+"' -H 'Authorization: Bearer {{token}}'");
  await button('填入请求').click();
  assert.equal(await button('发送').isDisabled(),true);
  await button('保存请求').click();await page.getByLabel('请求名称').fill('服务健康检查');await button('保存').click();
  await page.getByRole('heading',{name:'服务健康检查'}).waitFor();
  await createEnv(local,local.token);
  assert.equal(await page.getByLabel('目标主机').innerText(),local.host);
  assert.deepEqual(counts(),[0,0]);
  await button('发送').click();await verifyResponse(local);assert.deepEqual(counts(),[1,0]);

  await createEnv(qa,'');
  await page.getByText('缺少变量：token',{exact:true}).waitFor();assert.equal(await button('发送').isDisabled(),true);
  assert.equal(await page.getByLabel('目标主机').innerText(),qa.host);
  assert.deepEqual(counts(),[1,0]);
  await editCurrentEnvironment(page);
  const edit=page.getByRole('dialog',{name:'管理环境'});
  await edit.getByLabel('变量值 2').fill(qa.token);
  await edit.screenshot({path:path.join(shots,'edit.png')});
  await saveAndSelectEnvironment(page);await edit.waitFor({state:'hidden'});
  await envSelect().selectOption({label:'本机'});await envSelect().selectOption({label:'QA'});
  await button('请求头').click();assert.equal(await page.getByLabel('请求头值 1').inputValue(),'Bearer {{token}}');
  assert.equal(await page.getByLabel('目标主机').innerText(),qa.host);
  assert.deepEqual(counts(),[1,0]);await button('发送').click();
  await verifyResponse(qa);assert.deepEqual(counts(),[1,1]);
  assert.ok(!(await page.locator('main.http-page').innerText()).includes(qa.token));
  await page.locator('main.http-page').screenshot({path:path.join(shots,'qa.png')});

  const requests=path.join(profile,'http-requests'),files=await readdir(requests);assert.equal(files.length,1);
  const saved=JSON.parse(await readFile(path.join(requests,files[0]),'utf8'));
  assert.equal(saved.request.url,url);assert.deepEqual(saved.request.headers,[['Authorization','Bearer {{token}}']]);
  const directory=path.join(profile,'http-environments');
  for(const name of await readdir(directory))assert.equal((await stat(path.join(directory,name))).mode & 0o777,0o600);
  await app.close();app=undefined;await launch();
  await page.getByRole('button',{name:/GET.*服务健康检查/}).click();
  await page.getByLabel('目标主机').filter({hasText:qa.host}).waitFor();
  assert.equal(await envSelect().locator('option:checked').innerText(),'QA');
  await envSelect().selectOption({label:'本机'});assert.equal(await page.getByLabel('目标主机').innerText(),local.host);
  assert.deepEqual(counts(),[1,1]);
  console.log('PASS: templates persisted, missing QA token blocks send, distinct origins and credentials, one request per endpoint, echoed tokens masked, reopen does not send.');
}finally{
  try{await app?.close();}finally{
    for(const server of servers){server.closeAllConnections();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
