import {editCurrentEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CookieJar} from 'tough-cookie';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-sent-'));
const editHistory=process.argv.includes('--edit-history');
const shots=path.resolve('docs/plans/assets',editHistory?'http-history-draft':'http-sent-request');
const sql=(file,query)=>execFileSync('/usr/bin/sqlite3',[path.join(profile,file),query],{encoding:'utf8'}).trim();
const history=query=>sql('http-history.sqlite',query);
const token='private-token-'+randomUUID(),sid='private-session-'+randomUUID();
const body='{"note":"首次查询","limit":2}',qaId=randomUUID(),localId=randomUUID();
const request={id:randomUUID(),name:'查询订单',auth:{kind:'bearer',variable:'token'},request:{
  method:'POST',url:'{{baseUrl}}/orders/{id}?tag=one&tag=two#editor',pathParams:[['id','42']],
  headers:[['Content-Type','application/json'],['X-Tenant','{{tenant}}']],body}};
const servers=[],hits={QA:[],本机:[]};
async function listen(name){
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    hits[name].push({method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString()});
    res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
async function checkSnapshot(parent,qa){
  const snapshot=parent.getByRole('region',{name:'实际请求快照'});
  await snapshot.waitFor();
  const address=snapshot.locator('.http-sent-target');
  assert.equal(await address.locator('strong').innerText(),'QA');
  assert.equal(await address.locator('span').innerText(),'POST');
  assert.equal(await address.locator('code').innerText(),qa+hits.QA[0].url);
  assert.equal(await snapshot.locator('pre').innerText(),body);
  await snapshot.locator('summary').click();
  const fields=await snapshot.locator('tr').evaluateAll(rows=>Object.fromEntries(rows.map(row=>
    [row.cells[0].textContent.toLowerCase(),row.cells[1].textContent])));
  assert.deepEqual(fields,{...hits.QA[0].headers,authorization:'Bearer ••••',cookie:'sid=••••'});
  await snapshot.locator('summary').click();
}
try{
  await mkdir(shots,{recursive:true});
  const qa=await listen('QA'),local=await listen('本机');
  const jar=new CookieJar();jar.setCookieSync('sid='+sid+'; Path=/; HttpOnly',qa);
  sql('http-cookies.sqlite',`CREATE TABLE jars(environment TEXT PRIMARY KEY,content TEXT NOT NULL);
    INSERT INTO jars VALUES('${qaId}','${JSON.stringify(jar.serializeSync())}');`);
  // Start with the schema shipped before request snapshots.
  history(`CREATE TABLE history(id INTEGER PRIMARY KEY,requestId TEXT,name TEXT,started INTEGER,environmentId TEXT,
    environmentName TEXT,method TEXT,host TEXT,status INTEGER,statusText TEXT,elapsed INTEGER,body TEXT,truncated INTEGER);
    INSERT INTO history VALUES(1,'${request.id}','旧记录',1,NULL,'无环境','GET','legacy.test',200,'OK',1,'旧响应',0);`);
  await launch();
  const envs=[[qaId,'QA',qa],[localId,'本机',local]].map(([id,name,base])=>({id,name,variables:[
    {key:'baseUrl',value:base,secret:false},{key:'token',value:token,secret:true},{key:'tenant',value:name.toLowerCase(),secret:false}]}));
  await page.evaluate(async({request,envs})=>{
    for(const env of envs)await window.reiPanel.http.saveEnvironment(env);
    await window.reiPanel.http.save(request);
  },{request,envs});
  await button('接口').click();await page.getByRole('button',{name:/POST 查询订单/}).click();
  await button('历史').click();
  let dialog=page.getByRole('dialog');
  await dialog.locator('.http-history-row').click();await dialog.getByText('旧响应',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'实际请求'}).count(),0);await dialog.getByLabel('关闭').click();
  history(`CREATE TRIGGER masked BEFORE INSERT ON history WHEN NEW.sentRequest IS NULL OR
    instr(NEW.sentRequest,'private-token-') OR instr(NEW.sentRequest,'private-session-')
    BEGIN SELECT RAISE(ABORT,'unsafe snapshot'); END;`);
  await page.getByLabel('当前环境').selectOption(qaId);await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  const [hit]=hits.QA;
  assert.equal(hit.method,'POST');assert.equal(hit.url,'/orders/42?tag=one&tag=two');assert.equal(hit.body,body);
  assert.equal(hit.headers.authorization,'Bearer '+token);assert.equal(hit.headers.cookie,'sid='+sid);assert.equal(hit.headers['x-tenant'],'qa');
  await page.getByLabel('路径参数 id').fill('73');await button('请求体').click();
  await page.getByRole('textbox',{name:'请求体'}).fill('{"note":"修改后的草稿"}');await page.getByLabel('当前环境').selectOption(localId);
  const response=page.getByRole('region',{name:'响应'});
  await response.getByRole('button',{name:'实际请求'}).click();await checkSnapshot(response,qa);
  if(editHistory){
    const qaEnv=envs[0];
    qaEnv.variables.find(v=>v.key==='token').value='';
    await page.evaluate(env=>window.reiPanel.http.saveEnvironment(env),qaEnv);
  }else await response.screenshot({path:path.join(shots,'response.png')});
  await app.close();app=undefined;await launch();await button('接口').click();
  assert.equal(await page.getByLabel('当前环境').inputValue(),localId);
  assert.equal(await page.getByLabel('路径参数 id').inputValue(),'73');
  assert.equal(await page.getByRole('textbox',{name:'请求体'}).inputValue(),'{"note":"修改后的草稿"}');
  await button('历史').click();dialog=page.getByRole('dialog');
  await dialog.locator('.http-history-row').filter({hasText:'QA'}).click();
  await dialog.getByRole('button',{name:'实际请求'}).click();await checkSnapshot(dialog,qa);
  await dialog.screenshot({path:path.join(shots,'history.png')});
  assert.equal(history('SELECT count(*) FROM history WHERE sentRequest IS NOT NULL'),'1');
  const disk=await readFile(path.join(profile,'http-history.sqlite'));
  for(const secret of [sid,token])assert.equal(disk.includes(secret),false);
  assert.equal(hits.QA.length,1);assert.equal(hits.本机.length,0);
  if(editHistory){
    const original=page.getByRole('tab',{name:'查询订单',exact:true});
    await dialog.getByRole('button',{name:'在新标签编辑'}).click();await dialog.waitFor({state:'hidden'});
    assert.equal(await page.getByRole('tab').count(),2);
    assert.equal(await page.getByLabel('当前环境').inputValue(),qaId);
    const url=page.getByLabel('请求 URL');
    assert.equal(await url.inputValue(),qa+'/orders/42?tag=one&tag=two');
    assert.equal(await page.getByRole('textbox',{name:'请求体'}).inputValue(),body);
    await page.getByText('缺少变量：token',{exact:true}).waitFor();
    assert.equal(await button('发送').isDisabled(),true);
    await button('鉴权').click();
    assert.equal(await page.getByLabel('鉴权方式').inputValue(),'bearer');
    assert.equal(await page.getByLabel('环境变量名').inputValue(),'token');
    const rotated='private-token-'+randomUUID();
    await editCurrentEnvironment(page);
    await dialog.getByLabel('变量值 2').fill(rotated);await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});
    await url.fill(qa+'/orders/43?tag=one&tag=two');
    await button('请求体').click();
    assert.equal(hits.QA.length,1);assert.equal(hits.本机.length,0);
    await page.locator('.http-work').screenshot({path:path.join(shots,'draft.png')});
    await button('发送').click();await page.getByRole('region',{name:'响应'}).getByText('200 OK',{exact:true}).waitFor();
    assert.equal(hits.QA.length,2);
    assert.deepEqual(hits.QA[1],{...hits.QA[0],url:'/orders/43?tag=one&tag=two',
      headers:{...hit.headers,authorization:'Bearer '+rotated}});
    assert.equal(history('SELECT count(*) FROM history WHERE sentRequest IS NOT NULL'),'2');
    assert.equal((await readFile(path.join(profile,'http-history.sqlite'))).includes(rotated),false);
    await original.click();assert.equal(await page.getByLabel('当前环境').inputValue(),localId);
    assert.equal(await page.getByLabel('路径参数 id').inputValue(),'73');
    assert.equal(await page.getByRole('textbox',{name:'请求体'}).inputValue(),'{"note":"修改后的草稿"}');
    assert.equal(hits.本机.length,0);
    await page.evaluate(async id=>{
      const [cookie]=await window.reiPanel.http.listCookies(id);
      await window.reiPanel.http.removeCookie(id,{domain:cookie.domain,path:cookie.path,name:cookie.name});
    },qaId);
    await button('历史').click();await dialog.locator('.http-history-row').filter({hasText:'QA'}).click();
    await dialog.getByRole('button',{name:'在新标签编辑'}).click();
    await page.getByText(/请补填历史中已遮罩的值.*请求头 Cookie/i).waitFor();
    assert.equal(await button('发送').isDisabled(),true);assert.equal(hits.QA.length,2);
    console.log('PASS: history opened a new QA tab; missing token blocked send, rotated credential used, QA received 42 then 43, local received 0 and retained 73.');
  }else console.log('PASS: QA 1, local 0; wire headers and body matched, history masked before INSERT, old history and changed draft restored.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
