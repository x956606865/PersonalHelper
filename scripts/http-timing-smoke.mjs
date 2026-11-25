import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-timing-'));
const shots=path.resolve('docs/plans/assets/http-timing');
const id=randomUUID(),envId=randomUUID(),token=randomUUID(),calls=[],grants=[];
const server=createServer(async(req,res)=>{
  const start=performance.now();
  if(req.method==='POST' && req.url==='/token'){
    if(req.headers.authorization!=='Basic '+Buffer.from('app:fixture').toString('base64')){res.writeHead(401).end();return;}
    await wait(300);grants.push(performance.now()-start);
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({token_type:'Bearer',access_token:token,expires_in:120}));return;
  }
  if(req.method!=='GET' || req.url!=='/orders' || req.headers.authorization!=='Bearer '+token){res.writeHead(400).end();return;}
  const call={};calls.push(call);
  await wait(500);res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.flushHeaders();
  const headers=performance.now();call.wait=headers-start;
  await wait(160);res.write('订单 ');await wait(200);res.end(String(calls.length));call.body=performance.now()-headers;
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const response=()=>page.getByRole('region',{name:'响应',exact:true});
const phases=area=>area.getByRole('region',{name:'耗时明细'});
async function values(area){
  return phases(area).locator('dl>div').evaluateAll(rows=>Object.fromEntries(rows.map(row=>[row.querySelector('dt').innerText,row.querySelector('dd').innerText.trim()])));
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function shot(area,name){
  await page.mouse.move(4,12);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
function near(text,observed){
  assert.match(text,/^\d+ ms$/);
  const measured=parseInt(text);assert.ok(measured>=observed-70 && measured<=observed+250,'phase '+measured+' vs server '+Math.round(observed));
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  // Existing users can still open history recorded before phase timing existed.
  execFileSync('/usr/bin/sqlite3',[path.join(profile,'http-history.sqlite'),`CREATE TABLE history(id INTEGER PRIMARY KEY,requestId TEXT,name TEXT,started INTEGER,environmentId TEXT,environmentName TEXT,method TEXT,host TEXT,status INTEGER,statusText TEXT,elapsed INTEGER,body TEXT,truncated INTEGER,sentRequest TEXT);
    INSERT INTO history VALUES(1,'${id}','查订单',1,NULL,'旧环境','GET','localhost',200,'OK',42,'旧记录',0,NULL)`]);
  await launch();
  await page.evaluate(async({origin,id,envId})=>{
    const http=window.reiPanel.http;
    await http.saveEnvironment({id:envId,name:'QA',variables:[{key:'baseUrl',value:origin,secret:false},{key:'clientId',value:'app',secret:false},{key:'clientSecret',value:'fixture',secret:true}]});
    const folder=await http.createFolder(null,'订单');
    await http.updateFolder(folder.id,{auth:{kind:'oauth2',tokenUrl:'{{baseUrl}}/token',clientIdVariable:'clientId',clientSecretVariable:'clientSecret',scope:''}});
    await http.save({id,folderId:folder.id,name:'查订单',request:{method:'GET',url:'{{baseUrl}}/orders',headers:[],body:''}});
  },{origin,id,envId});
  await button('接口').click();await button('GET 查订单').click();await page.getByLabel('当前环境').selectOption(envId);
  assert.deepEqual([grants.length,calls.length],[0,0]);
  const live=[];
  for(let n=1;n<=2;n++){
    await button('发送').click();await response().getByText('订单 '+n,{exact:true}).waitFor();
    const toggle=response().getByRole('button',{name:/耗时明细/});await toggle.focus();await page.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    const stages=await values(response());const elapsed=parseInt(await toggle.innerText());
    if(n===1)near(stages['获取 Token'],grants[0]);else assert.equal(stages['获取 Token'],'已复用');
    near(stages['等待响应头'],calls[n-1].wait);near(stages['接收正文'],calls[n-1].body);
    assert.equal(calls.length,n);assert.equal(grants.length,1);live.push({stages,elapsed});
    await shot(response(),n===1?'first-send':'reused');await toggle.click();
    assert.equal(await phases(response()).count(),0);
  }
  await app.close();app=undefined;await launch();await button('接口').click();await button('GET 查订单').click();await button('历史').click();
  const dialog=page.getByRole('dialog'),rows=dialog.locator('.http-history-row');await rows.nth(2).waitFor();assert.equal(await rows.count(),3);
  for(const [index,expected] of [...live].reverse().entries()){
    await rows.nth(index).click();await dialog.getByText('传输详情',{exact:true}).click();await phases(dialog).waitFor();assert.deepEqual(await values(dialog),expected.stages);
    assert.ok((await rows.nth(index).innerText()).includes(expected.elapsed+' ms'));
    if(!index)await shot(dialog,'history');
  }
  await rows.nth(2).click();await dialog.getByText('旧记录',{exact:true}).waitFor();assert.equal(await phases(dialog).count(),0);
  const records=await page.evaluate(async id=>{
    const http=window.reiPanel.http;return Promise.all((await http.history({requestId:id,page:0})).items.map(r=>http.historyDetail(r.id)));
  },id);
  for(const r of records.slice(0,2))assert.equal(r.elapsed,r.timing.oauthMs+r.timing.headersMs+r.timing.bodyMs);
  assert.equal(records[2].timing,undefined);assert.deepEqual([grants.length,calls.length],[1,2]);
  console.log(JSON.stringify({live,tokenRequests:grants.length,businessRequests:calls.length,historyAfterRestart:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
