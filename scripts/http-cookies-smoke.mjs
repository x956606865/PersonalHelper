import {newEnvironment,openCookies,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-cookies-'));
const shots=path.resolve('docs/plans/assets/http-cookies');
const sid=randomUUID(),hits=[];
function endpoint(name){
  return createServer((req,res)=>{
    const header=req.headers.cookie??'';
    hits.push({name,method:req.method,url:req.url,header});
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    if(name==='QA' && req.method==='POST' && req.url==='/login'){
      res.setHeader('Set-Cookie',['sid='+sid+'; Path=/; HttpOnly','layout=compact; Path=/preferences; Max-Age=3600',
        'visit=temporary; Path=/preferences','gone=expired; Max-Age=0','foreign=invalid; Domain=example.com']);
      res.end('登录成功');return;
    }
    if(req.url==='/preferences'){res.end('偏好设置');return;}
    const ok=name==='QA' && header==='sid='+sid;
    res.writeHead(ok?200:401);res.end(ok?'QA 用户':'需要登录');
  });
}
const qa=endpoint('QA'),local=endpoint('本机');
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;}
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const env=()=>page.getByLabel('当前环境'),url=()=>page.getByLabel('请求 URL');
async function createEnv(name,base){
  await newEnvironment(page);await dialog().getByLabel('环境名称').fill(name);
  await dialog().getByLabel('变量值 1').fill(base);await saveAndSelectEnvironment(page);await dialog().waitFor({state:'hidden'});
  return env().inputValue();
}
async function send(status,body){
  const response=page.getByRole('region',{name:'响应'});
  await button('发送').click();await response.getByText(status,{exact:true}).waitFor();
  await response.getByText(body,{exact:true}).waitFor();
}
async function shot(name){await page.screenshot({path:path.join(shots,name+'.png')});}
try{
  await mkdir(shots,{recursive:true});
  const [qaUrl,localUrl]=await Promise.all([listen(qa),listen(local)]);await launch();
  const localId=await createEnv('本机',localUrl),qaId=await createEnv('QA',qaUrl);
  await page.getByLabel('请求方法').selectOption('POST');await url().fill('{{baseUrl}}/login');await send('200 OK','登录成功');
  await button('新建请求').click();assert.equal(await env().inputValue(),qaId);
  await url().fill('{{baseUrl}}/me');await send('200 OK','QA 用户');
  assert.equal(hits[1].header,'sid='+sid);await shot('qa-session');
  await env().selectOption(localId);await send('401 Unauthorized','需要登录');
  assert.equal(hits[2].name,'本机');assert.equal(hits[2].header,'');await shot('local-isolated');
  await openCookies(page);await dialog().getByText('当前环境没有 Cookie。').waitFor();await button('关闭').click();
  await env().selectOption(qaId);await openCookies(page);await dialog().getByText('sid',{exact:true}).waitFor();
  assert.equal(await dialog().getByRole('listitem').count(),3);
  assert.ok(!(await dialog().innerText()).includes(sid));await shot('qa-cookies');
  const sidRow=dialog().getByRole('listitem').filter({has:page.getByText('sid',{exact:true})});
  await sidRow.getByText('查看值').click();assert.ok((await sidRow.innerText()).includes(sid));
  await button('清除 sid').click();await sidRow.waitFor({state:'detached'});
  assert.equal(hits.length,3);await button('关闭').click();await send('401 Unauthorized','需要登录');await shot('qa-cleared');
  assert.equal(hits[3].header,'');
  await url().fill('{{baseUrl}}/preferences');await send('200 OK','偏好设置');
  assert.deepEqual(hits[4].header.split('; ').sort(),['layout=compact','visit=temporary']);
  await app.close();app=undefined;await launch();
  await env().selectOption(qaId);await url().fill('{{baseUrl}}/preferences');await send('200 OK','偏好设置');
  assert.equal(hits[5].header,'layout=compact');
  assert.deepEqual(hits.map(h=>[h.name,h.method,h.url]),[
    ['QA','POST','/login'],['QA','GET','/me'],['本机','GET','/me'],['QA','GET','/me'],['QA','GET','/preferences'],['QA','GET','/preferences']]);
  console.log('PASS: QA login and second-tab 200, local 401 without cookies, remove QA session then 401, path/expiry/domain filtering, only persistent cookie survives restart.');
}finally{
  try{await app?.close();}finally{for(const server of [qa,local]){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
