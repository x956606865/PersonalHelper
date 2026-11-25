import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-cookie-edit-'));
const shots=path.resolve('docs/plans/assets/http-cookie-editor');
const localValue=randomUUID(),oldQA=randomUUID(),newQA=randomUUID(),hits=[];
const server=createServer((req,res)=>{
  hits.push([req.url,req.headers.cookie]);res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.end(req.headers.cookie==='sid='+localValue?'本机登录态':req.headers.cookie==='sid='+newQA?'QA 登录态':'Cookie 错误');
});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const field=name=>dialog().getByLabel(name,{exact:true});
const environment=()=>page.getByLabel('当前环境',{exact:true});
async function createEnv(name,base){
  await environment().selectOption('new');await field('环境名称').fill(name);await field('变量值 1').fill(base);
  await button('保存环境').click();await dialog().waitFor({state:'hidden'});return environment().inputValue();
}
async function shot(name){await page.mouse.move(4,10);await dialog().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function add(name,value,scope){
  await button('新增 Cookie').click();assert.equal(await field('域名').inputValue(),'127.0.0.1');
  await field('名称').fill(name);await field('值').fill(value);await field('路径').fill(scope);await field('HttpOnly').check();
  await button('保存 Cookie').click();await button('编辑 '+name).waitFor();
}
const cookies=id=>page.evaluate(env=>window.reiPanel.http.listCookies(env),id);
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  const local=await createEnv('本机',base),qa=await createEnv('QA',base);
  await page.getByLabel('请求 URL').fill('{{baseUrl}}/api/me');
  await environment().selectOption(local);await page.getByLabel('当前环境',{exact:true}).selectOption('cookies');await add('sid',localValue,'/api');await button('关闭').click();
  await environment().selectOption(qa);await page.getByLabel('当前环境',{exact:true}).selectOption('cookies');await add('sid',oldQA,'/draft');
  await button('新增 Cookie').click();await field('名称').fill('sid');await field('值').fill('duplicate');await field('路径').fill('/draft');
  await button('保存 Cookie').click();await dialog().getByText('该域名和路径已存在同名 Cookie，请编辑原条目。',{exact:true}).waitFor();
  await button('取消').click();
  await button('编辑 sid').click();await field('值').fill('discard');await button('取消').click();
  const before=(await cookies(qa))[0];assert.equal(before.value,oldQA);
  await button('编辑 sid').click();await field('值').fill(newQA);await field('路径').fill('/api');
  assert.equal(await field('值').getAttribute('type'),'password');await shot('edit');await button('保存 Cookie').click();
  await dialog().getByText('127.0.0.1/api',{exact:true}).waitFor();await shot('list');await button('关闭').click();
  assert.deepEqual(await cookies(qa),[{...before,value:newQA,path:'/api'}]);
  const matches=url=>page.evaluate(([env,url])=>window.reiPanel.http.previewCookies(env,url),[qa,url]);
  assert.ok(await matches(base+'/api/me'));assert.ok(!await matches(base+'/draft'));
  await page.getByLabel('当前环境',{exact:true}).selectOption('cookies');await button('新增 Cookie').click();
  await field('名称').fill('scope');await field('值').fill('temporary');await field('域名').fill('example.com');
  await field('有效期').selectOption('session');await field('Secure').check();
  await button('保存 Cookie').click();await button('编辑 scope').waitFor();
  assert.ok(await matches('https://example.com'));assert.ok(!await matches('https://sub.example.com'));
  await button('编辑 scope').click();await field('包含子域名').check();await button('保存 Cookie').click();await button('编辑 scope').waitFor();
  assert.ok(await matches('https://sub.example.com'));assert.ok(!await matches('http://sub.example.com'));
  await button('关闭').click();assert.deepEqual(hits,[]);
  await app.close();app=undefined;await launch();
  assert.equal((await cookies(local))[0].value,localValue);assert.deepEqual(await cookies(qa),[{...before,value:newQA,path:'/api'}]);
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,0);assert.deepEqual(hits,[]);
  for(const [id,expected] of [[local,'本机登录态'],[qa,'QA 登录态']]){
    await environment().selectOption(id);assert.equal(await page.getByLabel('请求 URL').inputValue(),'{{baseUrl}}/api/me');
    await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText(expected,{exact:true}).waitFor();
  }
  assert.deepEqual(hits,[['/api/me','sid='+localValue],['/api/me','sid='+newQA]]);
  console.log('PASS: local and QA persisted separate sid values for the same origin; duplicate rejected, cancel retained old value, edit moved cookie path, no requests before send, one per environment after restart.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
