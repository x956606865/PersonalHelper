import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {_electron} from 'playwright-core';

const run=promisify(execFile);
const profile=await mkdtemp(path.join(tmpdir(),'rei-http-basic-'));
const shots=path.resolve('docs/plans/assets/http-basic-auth');
const fixtures=[
  {name:'本机',user:'local-reader',pass:'local:口令-A'},
  {name:'QA',user:'qa-reader',pass:"qa:口令 '$B!"},
];
const override={user:'qa-health',pass:'one:request'};
const servers=[],calls=[];
const basic=({user,pass})=>'Basic '+Buffer.from(user+':'+pass).toString('base64');
const folderPolicy={kind:'basic',usernameVariable:'account',passwordVariable:'access'};
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
function checkMasked(value){
  for(const f of [...fixtures,override]){
    assert.ok(!value.includes(f.pass),'found a fixture password');
    assert.ok(!value.includes(basic(f).slice(6)),'found a reversible credential');
  }
}
try{
  await mkdir(shots,{recursive:true});
  for(const f of fixtures){
    const server=createServer((req,res)=>{
      const expected=req.url==='/override'?override:f;
      const ok=req.headers.authorization===basic(expected);
      calls.push({env:f.name,path:req.url,ok});res.statusCode=ok?200:401;
      res.setHeader('Content-Type','text/plain; charset=utf-8');
      res.end(ok?f.name+' OK · '+expected.pass+' · '+req.headers.authorization:'unauthorized');
    });
    servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
    f.url='http://127.0.0.1:'+server.address().port;f.id=randomUUID();
  }
  await launch();
  await page.evaluate(async({fixtures,override})=>{
    const client=window.reiPanel.http;
    const folder=await client.createFolder(null,'运维');
    const child=await client.createFolder(folder.id,'巡检');
    for(const f of fixtures)await client.saveEnvironment({id:f.id,name:f.name,variables:[
      {key:'baseUrl',value:f.url,secret:false},{key:'account',value:f.user,secret:false},
      {key:'access',value:f.pass,secret:true},{key:'healthUser',value:override.user,secret:false},
      {key:'healthPass',value:override.pass,secret:true},{key:'badUser',value:'bad:name',secret:false}]});
    await client.save({id:crypto.randomUUID(),folderId:child.id,name:'服务状态',
      request:{method:'GET',url:'{{baseUrl}}/status',body:'',headers:[]}});
  },{fixtures,override});
  await button('接口').click();await button('GET 服务状态').click();await button('鉴权').click();
  await page.getByLabel('当前环境').selectOption(fixtures[0].id);
  await button('管理文件夹 运维').click();await page.getByRole('menuitem',{name:'设置鉴权'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('鉴权方式').selectOption('basic');
  await dialog.getByLabel('用户名变量').fill('account');await dialog.getByLabel('密码变量').fill('access');
  await dialog.screenshot({path:path.join(shots,'folder.png')});
  await dialog.getByRole('button',{name:'保存',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await page.getByText('运维 · Basic Auth',{exact:true}).waitFor();
  // Capture exactly what the production copy handler writes without replacing the system clipboard.
  await app.evaluate(({clipboard})=>{clipboard.writeText=async value=>{globalThis.copiedBasic=value;};});
  for(const [i,f] of fixtures.entries()){
    await page.getByLabel('当前环境').selectOption(f.id);
    await page.getByText(/已复制 cURL/).first().waitFor({state:'hidden'});
    await button('复制为 cURL').click();
    await page.waitForFunction(host=>document.querySelector('.http-target')?.textContent.includes(host),new URL(f.url).host);
    await page.getByText(/已复制 cURL/).first().waitFor();
    const command=await app.evaluate(()=>globalThis.copiedBasic);
    assert.ok(command.includes(f.url+'/status') && command.includes('--user') && command.includes('${ACCOUNT') && command.includes('${ACCESS'));
    checkMasked(command);assert.equal(calls.length,i);
    await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText(new RegExp(f.name+' OK')).waitFor();
    checkMasked(await page.getByRole('region',{name:'响应',exact:true}).innerText());
    assert.deepEqual(calls.at(-1),{env:f.name,path:'/status',ok:true});
  }
  assert.equal(calls.length,2);
  await button('历史').click();await dialog.locator('.http-history-row').first().click();
  await dialog.getByRole('button',{name:'实际请求',exact:true}).click();await dialog.getByText('Basic ••••',{exact:true}).waitFor();
  await dialog.screenshot({path:path.join(shots,'history.png')});
  await dialog.getByRole('button',{name:'在新标签编辑'}).click();await button('鉴权').click();
  assert.equal(await page.getByLabel('鉴权方式').inputValue(),'basic');
  assert.equal(await page.getByLabel('密码变量').inputValue(),'access');
  await button('GET 服务状态').click();await button('鉴权').click();
  assert.equal(await page.getByLabel('鉴权方式').inputValue(),'inherit');
  await page.getByLabel('鉴权方式').selectOption('basic');
  await page.getByLabel('请求 URL').fill(fixtures[1].url+'/override');
  await page.getByLabel('密码变量').fill('healthPass');await page.getByLabel('用户名变量').fill('badUser');
  assert.ok(await button('发送').isDisabled());await page.getByText(/用户名不能含有冒号/).waitFor();
  await page.getByLabel('用户名变量').fill('healthUser');await page.getByLabel('密码变量').fill('notDefined');
  assert.ok(await button('发送').isDisabled());await page.getByLabel('密码变量').fill('healthPass');
  // Verify that the override persists in the draft on restart.
  await app.close();app=undefined;await launch();await button('接口').click();
  assert.equal(await page.getByLabel('密码变量').inputValue(),'healthPass');assert.equal(calls.length,2);
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(calls.slice(2),[{env:'QA',path:'/override',ok:true}]);
  const records=await page.evaluate(async()=>{
    const c=window.reiPanel.http;
    return await Promise.all((await c.history({page:0})).items.map(row=>c.historyDetail(row.id)));
  });
  assert.equal(records.length,3);checkMasked(JSON.stringify(records));
  assert.deepEqual(records[2].sentRequest.edit.auth,folderPolicy);
  assert.deepEqual(records[0].sentRequest.edit.auth,{kind:'basic',usernameVariable:'healthUser',passwordVariable:'healthPass'});
  for(const row of records)assert.equal(row.sentRequest.headers.find(([name])=>name.toLowerCase()==='authorization')[1],'Basic ••••');
  // Execute the exported QA command separately after establishing application request counts.
  await app.evaluate(({clipboard})=>{clipboard.writeText=async value=>{globalThis.copiedBasic=value;};});
  await button('GET 服务状态').click();await page.getByLabel('当前环境').selectOption(fixtures[1].id);
  await page.getByLabel('鉴权方式').selectOption('inherit');
  await page.getByLabel('请求 URL').fill('{{baseUrl}}/curl');await button('复制为 cURL').click();
  await page.getByText(/已复制 cURL/).first().waitFor();
  const command=await app.evaluate(()=>globalThis.copiedBasic);checkMasked(command);
  const result=await run('/bin/zsh',['-f','-c',command],{env:{...process.env,ACCOUNT:fixtures[1].user,ACCESS:fixtures[1].pass}});
  assert.ok(result.stdout.startsWith('QA OK'));assert.deepEqual(calls.slice(3),[{env:'QA',path:'/curl',ok:true}]);
  await app.close();app=undefined;checkMasked((await readFile(path.join(profile,'http-history.sqlite'))).toString('utf8'));
  console.log('PASS: inherited LOCAL/QA 200 once each, missing variable and invalid username blocked, restored override, history on disk masked, exported cURL authenticated separately.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
