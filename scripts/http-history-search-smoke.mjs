import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-history-search-'));
const shots=path.resolve('docs/plans/assets/http-history-search');
const saved={id:randomUUID(),name:'订单查询',request:{method:'GET',url:'{{baseUrl}}/orders?view=detail',headers:[],body:''}};
const servers=[];
let app,page;
async function serve(name){
  const env={id:randomUUID(),name,hits:[]};
  const server=createServer((req,res)=>{
    env.hits.push(req.url);
    const status=req.url.startsWith('/health') || req.url==='/orders?retry=1'?200:503;
    res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify({environment:name,path:req.url,sequence:env.hits.length}));
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return {...env,base:'http://127.0.0.1:'+server.address().port};
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog',{name:'请求历史'});
async function openOrders(){await button('接口').click();await button('GET 订单查询').click();}
try{
  await mkdir(shots,{recursive:true});
  const local=await serve('本机'),qa=await serve('QA');
  // Exercise both generations of stored history before starting this build.
  execFileSync('/usr/bin/sqlite3',[path.join(profile,'http-history.sqlite'),`
    CREATE TABLE history(id INTEGER PRIMARY KEY,requestId TEXT,name TEXT,started INTEGER,environmentId TEXT,environmentName TEXT,method TEXT,host TEXT,status INTEGER,statusText TEXT,elapsed INTEGER,body TEXT,truncated INTEGER,sentRequest TEXT);
    INSERT INTO history VALUES(1,'${saved.id}','旧请求',1,NULL,'无环境','GET','old.test',200,'OK',1,'旧正文',0,NULL);
    INSERT INTO history VALUES(2,'${saved.id}','快照记录',2,NULL,'无环境','GET','old.test',200,'OK',1,'旧快照正文',0,'{"url":"https://old.test/legacy-orders?ignored=yes","method":"GET","environmentName":"无环境","headers":[],"body":""}');`]);
  await launch();
  await page.evaluate(async({envs,saved})=>{
    for(const e of envs)await window.reiPanel.http.saveEnvironment({id:e.id,name:e.name,variables:[{key:'baseUrl',value:e.base,secret:false}]});
    await window.reiPanel.http.save(saved);
  },{envs:[qa,local],saved});
  await openOrders();
  for(const env of [qa,local]){
    await page.getByLabel('当前环境').selectOption(env.id);await button('发送').click();
    await page.getByRole('region',{name:'响应',exact:true}).getByText('"'+env.name+'"',{exact:true}).waitFor();
  }
  await page.evaluate(async({qa,id})=>{
    const send=async(requestId,name,pathname)=>{
      const reply=await window.reiPanel.http.send({method:'GET',url:qa.base+pathname,headers:[],body:''},
        {requestId,name,sendId:crypto.randomUUID(),environment:{id:qa.id,name:qa.name},secrets:[]},[]);
      if(!reply?.status || reply.historyWarning)throw new Error('未成功保存测试请求');
    };
    await send(id,'订单查询','/orders?retry=1');
    const other=crypto.randomUUID();
    await send(other,'账单查询','/billing');
    for(let i=0;i<30;i++)await send(other,'健康检查','/health?probe='+i);
  },{qa,id:saved.id});
  assert.deepEqual([qa.hits.length,local.hits.length],[33,1]);
  await app.close();app=undefined;await launch();await openOrders();await button('历史').click();
  const scope=dialog().getByLabel('历史范围'),env=dialog().getByLabel('历史环境'),status=dialog().getByLabel('历史状态码');
  const search=dialog().getByRole('searchbox',{name:'搜索请求名称或路径'}),rows=dialog().locator('.http-history-row');
  await scope.selectOption('all');await rows.nth(29).waitFor();assert.equal(await rows.count(),30);assert.equal(await rows.filter({hasText:'/orders'}).count(),0);
  await dialog().getByRole('button',{name:'下一页'}).click();
  const target=rows.filter({hasText:'QA'}).filter({hasText:'/orders'}).filter({hasText:'503'});
  await target.waitFor();
  await env.selectOption(qa.id);await search.fill('/ORDERS');await status.selectOption('503');
  await target.waitFor();assert.equal(await rows.count(),1);assert.equal(await target.locator('code').innerText(),'GET '+new URL(qa.base).host+'/orders');
  await target.click();const response=dialog().getByLabel('历史响应正文');
  assert.deepEqual(JSON.parse(await response.locator('pre').innerText()),{environment:'QA',path:'/orders?view=detail',sequence:1});
  await dialog().screenshot({path:path.join(shots,'qa-orders-503.png'),animations:'disabled'});
  await dialog().getByRole('button',{name:'实际请求'}).click();
  await dialog().getByLabel('实际请求快照').getByText(qa.base+'/orders?view=detail',{exact:true}).waitFor();
  await search.fill('订单查询');await target.waitFor();assert.equal(await rows.count(),1);
  await search.fill('view=detail');await dialog().getByText('没有匹配的请求历史。').waitFor();
  await dialog().getByRole('button',{name:'清除筛选'}).click();
  await search.fill('/legacy-orders');await rows.filter({hasText:'old.test/legacy-orders'}).waitFor();
  await search.fill('旧请求');await rows.filter({hasText:'旧请求'}).click();await dialog().getByText('旧正文',{exact:true}).waitFor();
  assert.deepEqual([qa.hits.length,local.hits.length],[33,1]);
  console.log(JSON.stringify({beforeSearch:{QA:33,local:1},afterDetails:{QA:qa.hits.length,local:local.hits.length},targetPage:2,targetStatus:503,legacyRows:2}));
}finally{
  try{await app?.close();}finally{for(const s of servers){s.closeAllConnections();s.close();}await rm(profile,{recursive:true,force:true});}
}
