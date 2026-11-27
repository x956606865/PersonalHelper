import {exportCurrentEnvironment,newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-query-key-'));
const shots=path.resolve('docs/plans/assets/http-query-api-key');
const collectionName='订单.postman_collection.json';
const tags=[['tag','first'],['tag','second']];
const auth={type:'apikey',apikey:[['key','access_key'],['value','{{orderKey}}'],['in','query']].map(([key,value])=>({key,value,type:'string'}))};
const collection={info:{name:'接口',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
  item:[{name:'订单',auth,item:[{name:'查订单',request:{method:'GET',url:'{{baseUrl}}/orders?tag=first&access_key=obsolete&tag=second&%61ccess_key=obsolete2'}}]}]};
const endpoints=[];
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const selectEnv=id=>field('当前环境').selectOption(id);
async function shot(area,name){
  await page.mouse.move(4,15);
  await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function endpoint(name){
  const marker=randomUUID(),key=marker+" +/&=?'测试";
  const hits=[];
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost'),received=url.searchParams.get('access_key');
    hits.push({method:req.method,path:url.pathname,params:[...url.searchParams],authorization:req.headers.authorization});
    res.writeHead(received===key?200:401,{'Content-Type':'application/json'});
    res.end(JSON.stringify({environment:name,echo:received,url:req.url}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  endpoints.push({name,key,marker,hits,server,url:'http://127.0.0.1:'+server.address().port});
}
function redacted(text){
  for(const {marker} of endpoints)assert.ok(!text.includes(marker),'Credential fragment present in saved or displayed data');
}
const counts=()=>endpoints.map(e=>e.hits.length);
try{
  await mkdir(shots,{recursive:true});
  await endpoint('本机');await endpoint('QA');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();await button('导入').click();
  await field('导入文件').setInputFiles({name:collectionName,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(collection))});
  await button('导入 1 条请求').click();await dialog().waitFor({state:'hidden'});
  await button('管理文件夹 订单').click();await page.getByRole('menuitem',{name:'设置鉴权'}).click();
  assert.equal(await dialog().getByLabel('鉴权方式').inputValue(),'queryApiKey');
  assert.equal(await field('查询参数名').inputValue(),'access_key');assert.equal(await field('环境变量名').inputValue(),'orderKey');
  await shot(dialog(),'folder-auth');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await button('GET 查订单').click();await button('鉴权').click();
  assert.equal(await page.getByLabel('鉴权方式').inputValue(),'inherit');
  await page.getByText('订单 · 查询参数 access_key={{orderKey}}',{exact:true}).waitFor();
  assert.ok(await button('发送').isDisabled());
  for(const env of endpoints){
    await newEnvironment(page);await field('环境名称').fill(env.name);await field('变量值 1').fill(env.url);
    await field('变量名 2').fill('orderKey');
    assert.ok(await field('保密 2').isChecked());assert.ok(await field('保密 2').isDisabled());
    await field('变量值 2').fill(env.key);
    await saveAndSelectEnvironment(page);await dialog().waitFor({state:'hidden'});env.id=await field('当前环境').inputValue();
  }
  assert.deepEqual(counts(),[0,0]);
  const response=page.getByRole('region',{name:'响应',exact:true});
  for(const env of endpoints){
    await selectEnv(env.id);await button('发送').click();await response.getByText('200 OK',{exact:true}).waitFor();
    assert.deepEqual(env.hits,[{method:'GET',path:'/orders',params:[...tags,['access_key',env.key]],authorization:undefined}]);
    redacted(await response.innerText());
    await response.getByRole('button',{name:'实际请求',exact:true}).click();
    const snapshot=response.getByRole('region',{name:'实际请求快照'});
    assert.equal(await snapshot.locator('.http-sent-target code').innerText(),env.url+'/orders?tag=first&tag=second&access_key=••••');
    if(env.name==='QA'){
      await page.getByText('已导出环境「本机」，凭据值已留空',{exact:true}).waitFor({state:'hidden'});
      await shot(response,'qa-snapshot');
    }
    await chooseDestination(app,path.join(profile,env.name+'.json'),env.name+'.postman_environment.json');
    await exportCurrentEnvironment(page);await page.getByText('已导出环境「'+env.name+'」，凭据值已留空',{exact:true}).waitFor();
    const raw=await readFile(path.join(profile,env.name+'.json'),'utf8');redacted(raw);
    const exported=JSON.parse(raw).values.find(v=>v.key==='orderKey');
    assert.equal(exported.type,'secret');assert.equal(exported.value,'');
  }
  await app.evaluate(({clipboard})=>{clipboard.writeText=value=>{globalThis.fixtureCurl=value;};});
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).waitFor();
  const curl=await app.evaluate(()=>globalThis.fixtureCurl);redacted(curl);assert.match(curl,/access_key=\{\{ORDERKEY:url\}\}/);
  const detail=await page.evaluate(async()=>{
    const http=window.reiPanel.http;
    return Promise.all((await http.history({page:0})).items.map(row=>http.historyDetail(row.id)));
  });
  assert.equal(detail.length,2);redacted(JSON.stringify(detail));
  for(const env of endpoints){
    const row=detail.find(r=>r.environmentId===env.id);
    assert.equal(row?.status,200);assert.equal(row.sentRequest.url,env.url+'/orders?tag=first&tag=second&access_key=••••');
    const echo=JSON.parse(row.body);assert.equal(echo.echo,'••••');assert.equal(echo.url,'/orders?tag=first&tag=second&access_key=••••');
  }
  const out=path.join(profile,collectionName);
  await chooseDestination(app,out,collectionName);await button('管理文件夹 订单').click();
  await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();await page.getByText('已导出 1 条 HTTP 请求',{exact:true}).waitFor();
  const raw=await readFile(out,'utf8');redacted(raw);assert.ok(!raw.includes('obsolete'));
  const folder=JSON.parse(raw).item[0],request=folder.item[0].request;
  assert.equal(folder.name,'订单');assert.equal(folder.auth.type,'apikey');
  assert.deepEqual(Object.fromEntries(folder.auth.apikey.map(a=>[a.key,a.value])),{key:'access_key',value:'{{orderKey}}',in:'query'});
  assert.equal(request.auth,undefined);assert.equal(request.url.raw,'{{baseUrl}}/orders?tag=first&tag=second');
  assert.deepEqual(request.url.query.map(({key,value})=>[key,value]),tags);
  await app.close();app=undefined;
  const files=(await readdir(profile)).filter(f=>f.startsWith('http-history.sqlite'));assert.ok(files.length);
  for(const file of files)redacted(await readFile(path.join(profile,file),'latin1'));
  assert.deepEqual(counts(),[1,1]);
  console.log('PASS: inherited orderKey, LOCAL/QA each authenticated once, repeated tags in order, response echo and SQLite history masked, collection and both environments exported without keys.');
}finally{
  try{await app?.close();}finally{
    for(const {server} of endpoints){server.closeAllConnections();server.close();}
    await rm(profile,{recursive:true,force:true});
  }
}
