import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-history-'));
const shots=path.resolve('docs/plans/assets/http-history');
const db=path.join(profile,'http-history.sqlite');
const servers=[];
const template='{{baseUrl}}/health';
const request={id:randomUUID(),name:'服务健康检查',request:{method:'GET',url:template,headers:[['Authorization','Bearer {{token}}']],body:''}};
async function serve(name,status,wait){
  const token='private-fixture-'+randomUUID(),issued='issued-fixture-'+randomUUID(),hits=[];
  const message=status===200?'服务正常':'维护中';
  const server=createServer(async(req,res)=>{
    hits.push({path:req.url,host:req.headers.host,auth:req.headers.authorization});
    await delay(wait);res.writeHead(status,{'Content-Type':'application/json'});
    res.end(JSON.stringify({environment:name,message,authorization:req.headers.authorization,access_token:issued},null,2));
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  return {id:randomUUID(),name,status,wait,host,token,issued,hits,message};
}
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog',{name:'请求历史'});
const sql=query=>execFileSync('/usr/bin/sqlite3',[db,query],{encoding:'utf8'}).trim();
async function openRequest(){
  await button('接口').click();
  await page.getByRole('button',{name:/GET.*服务健康检查/}).click();
}
async function checkCopies(ends){
  for(const file of (await readdir(profile)).filter(n=>n.startsWith('http-history.sqlite'))){
    const bytes=await readFile(path.join(profile,file));
    for(const env of ends)for(const secret of [env.token,env.issued])assert.ok(!bytes.includes(secret),'history file contains a fixture credential');
  }
}
try{
  const ends=[await serve('本机',200,60),await serve('QA',503,110)];
  await mkdir(shots,{recursive:true});await launch();
  const envs=ends.map(e=>({id:e.id,name:e.name,variables:[{key:'baseUrl',value:'http://'+e.host,secret:false},{key:'token',value:e.token,secret:true}]}));
  await page.evaluate(async({envs,request})=>{
    for(const env of envs)await window.reiPanel.http.saveEnvironment(env);
    await window.reiPanel.http.save(request);
  },{envs,request});
  await openRequest();await button('历史').click();await dialog().getByText('暂无请求历史。').waitFor();await dialog().getByLabel('关闭').click();
  // Reject unmasked rows at the SQLite write boundary. The trigger only knows fixture prefixes.
  sql(`CREATE TRIGGER check_history_mask BEFORE INSERT ON history
    WHEN instr(NEW.body,'private-fixture-') OR instr(NEW.body,'issued-fixture-') OR instr(NEW.body,'Bearer ••••')=0
    BEGIN SELECT RAISE(ABORT,'unmasked history credential'); END;`);
  for(const env of ends){
    await page.getByLabel('当前环境').selectOption({label:env.name});await button('发送').click();
    await page.locator('.http-summary strong').filter({hasText:String(env.status)}).waitFor();
    const timing=await page.getByRole('button',{name:/^耗时明细，/}).getAttribute('aria-label');
    env.elapsed=Number(/^耗时明细，(\d+) ms$/.exec(timing)?.[1]);
    assert.ok(env.elapsed>=env.wait-2);
    assert.deepEqual(env.hits,[{path:'/health',host:env.host,auth:'Bearer '+env.token}]);
  }
  assert.equal(sql('SELECT count(*) FROM history'),'2');await checkCopies(ends);
  await app.close();app=undefined;await launch();await openRequest();
  await button('历史').click();
  const rows=dialog().locator('.http-history-row');
  await rows.first().waitFor();assert.equal(await rows.count(),2);assert.match(await rows.first().innerText(),/QA/);
  for(const env of ends){
    await dialog().getByLabel('历史环境').selectOption({label:env.name});
    const row=rows.filter({hasText:env.name});await row.waitFor();assert.equal(await rows.count(),1);
    assert.equal(await row.locator('code').innerText(),'GET '+env.host+'/health');
    assert.equal(await row.locator('b').innerText(),String(env.status));assert.match(await row.innerText(),new RegExp(env.elapsed+' ms'));
    assert.ok(!Number.isNaN(Date.parse(await row.locator('time').getAttribute('datetime'))));
    await row.click();
    const body=dialog().getByRole('region',{name:'历史响应正文'}).locator('pre');
    await body.waitFor();assert.deepEqual(JSON.parse(await body.innerText()),{environment:env.name,message:env.message,authorization:'Bearer ••••',access_token:'••••'});
    await dialog().screenshot({path:path.join(shots,env.status+'.png')});
  }
  await dialog().getByLabel('历史环境').selectOption({label:'全部环境'});
  await rows.filter({hasText:'本机'}).waitFor();assert.equal(await rows.count(),2);
  await dialog().getByLabel('关闭').click();
  assert.equal(await page.getByLabel('请求 URL').inputValue(),template);
  assert.deepEqual(ends.map(e=>e.hits.length),[1,1]);await checkCopies(ends);
  console.log(JSON.stringify(ends.map(({name,host,status,elapsed,hits})=>({name,host,status,elapsed,requests:hits.length}))));
}finally{
  try{await app?.close();}finally{
    for(const server of servers){server.closeAllConnections();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
