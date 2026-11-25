import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-inherited-query-'));
const shots=path.resolve('docs/plans/assets/http-query-inheritance');
const hits=[],servers=[],otherId=randomUUID();
let app,page;
async function listen(name){
  const s=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    hits.push({name,path:url.pathname,query:[...url.searchParams]});
    res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('收到请求 '+hits.length);
  });
  servers.push(s);s.listen(0,'127.0.0.1');await once(s,'listening');return 'http://127.0.0.1:'+s.address().port;
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1480,960));
}
const button=name=>page.getByRole('button',{name,exact:true});
const dlg=()=>page.getByRole('dialog');
const option=name=>page.getByRole('menuitem',{name,exact:true});
const field=(name,scope=page)=>scope.getByLabel(name,{exact:true});
async function add(scope,i,key,value){
  await scope.getByRole('button',{name:'添加参数',exact:true}).click();
  await field('参数名称 '+i,scope).fill(key);await field('参数值 '+i,scope).fill(value);
}
async function settings(folder){
  if(folder){await button('管理文件夹 '+folder).click();await option('公共查询参数').click();}
  else {await button('项目请求设置').click();await option('公共查询参数').click();}
  await dlg().waitFor();
}
async function save(){await dlg().getByRole('button',{name:'保存',exact:true}).click();await dlg().waitFor({state:'hidden'});}
async function override(scope,key,value){
  await scope.getByRole('button',{name:'覆盖 '+key,exact:true}).click();
  const row=scope.locator('.http-pairs > div').filter({has:page.getByRole('button',{name:'恢复继承 '+key,exact:true})});
  await row.getByLabel(/^参数值 /).fill(value);
}
async function openRequest(name,env){
  await button('GET '+name).click();await button('查询参数').click();await field('当前环境').selectOption({label:env});
}
async function send(name,pathname,scope,locale,tenant,tags=[]){
  const next=hits.length+1;await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('收到请求 '+next,{exact:true}).waitFor();
  const hit=hits.at(-1);assert.equal(hits.length,next);assert.equal(hit.name,name);assert.equal(hit.path,pathname);
  const params=new URLSearchParams(hit.query);
  assert.deepEqual(params.getAll('scope'),[scope]);assert.deepEqual(params.getAll('locale'),[locale]);
  assert.deepEqual(params.getAll('tenant'),tenant?[tenant]:[]);assert.deepEqual(params.getAll('tag'),tags);
}
async function shot(area,file){
  await page.mouse.move(1,1);await page.locator('.toast:visible').last().waitFor({state:'hidden'});
  await area.screenshot({path:path.join(shots,file+'.png'),animations:'disabled'});
}
try{
  const urls=[await listen('本机'),await listen('QA')];await mkdir(shots,{recursive:true});await launch();
  await page.evaluate(async({urls,otherId})=>{
    const api=window.reiPanel.http;
    await window.reiPanel.projects.create({id:otherId,name:'另一个项目',category:'software'});
    for(const [i,name] of ['本机','QA'].entries())await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[
      {key:'baseUrl',value:urls[i],secret:false},{key:'tenantId',value:i?'qa-tenant':'local-tenant',secret:false}]});
    const first=await api.createFolder(null,'业务'),second=await api.createFolder(first.id,'订单');
    for(const [folderId,name,route] of [[undefined,'根接口','/root'],[first.id,'父接口','/parent'],[second.id,'查订单','/orders?tag=beta&tag=stable'],[second.id,'同级接口','/sibling']]){
      await api.save({id:crypto.randomUUID(),name,folderId,request:{url:'{{baseUrl}}'+route,method:'GET',headers:[],body:''}});
    }
  },{urls,otherId});
  await button('接口').click();await settings();
  await add(dlg(),1,'tenant','{{tenantId}}');await add(dlg(),2,'scope','project');await add(dlg(),3,'locale','ja-JP');await save();
  await settings('业务');await override(dlg(),'locale','zh-CN');await override(dlg(),'scope','parent');await save();
  await settings('业务 / 订单');await override(dlg(),'scope','child');
  await shot(dlg(),'folder');await save();
  await openRequest('查订单','QA');const editor=page.locator('.http-request-pane:visible');
  await override(editor,'locale','en-US');await button('保存请求').click();await save();
  assert.equal(hits.length,0);
  await send('QA','/orders','child','en-US','qa-tenant',['beta','stable']);
  await shot(page.locator('main.http-page:visible'),'request');
  await button('停用 tenant').click();await button('保存请求').click();await save();
  await app.close();app=undefined;await launch();await button('接口').click();await openRequest('查订单','QA');
  await send('QA','/orders','child','en-US',null,['beta','stable']);
  await openRequest('同级接口','本机');await send('本机','/sibling','child','zh-CN','local-tenant');
  await openRequest('父接口','本机');await send('本机','/parent','parent','zh-CN','local-tenant');
  await openRequest('根接口','本机');await send('本机','/root','project','ja-JP','local-tenant');
  await openRequest('查订单','QA');await button('恢复继承 tenant').click();await button('恢复继承 locale').click();
  await send('QA','/orders','child','zh-CN','qa-tenant',['beta','stable']);
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.queryInheritanceCurl=text;};});
  await button('复制为 cURL').click();await page.getByText('已复制 cURL',{exact:true}).waitFor();
  const curl=await app.evaluate(()=>globalThis.queryInheritanceCurl);
  for(const value of ['tenant=qa-tenant','locale=zh-CN','scope=child','tag=beta&tag=stable'])assert.ok(curl.includes(value));
  const file=path.join(root,'orders.json');await chooseDestination(app,file,'订单.postman_collection.json');
  await button('管理文件夹 业务 / 订单').click();await option('导出 Postman Collection v2.1…').click();await page.getByText('已导出 2 条 HTTP 请求',{exact:true}).waitFor();
  const collection=JSON.parse(await readFile(file,'utf8')),items=collection.item[0].item[0].item;
  const query=name=>items.find(i=>i.name===name).request.url.query;
  assert.deepEqual(query('同级接口').map(q=>[q.key,q.value]),[['scope','child'],['locale','zh-CN'],['tenant','{{tenantId}}']]);
  assert.deepEqual(query('查订单').filter(r=>!r.disabled).map(q=>[q.key,q.value]),[['tag','beta'],['tag','stable'],['locale','en-US'],['scope','child']]);
  assert.equal(hits.length,6);
  await settings('业务');
  await dlg().getByRole('button',{name:'停用 tenant',exact:true}).click();
  await save();
  await openRequest('父接口','QA');
  await send('QA','/parent','parent','zh-CN',null);
  await settings('业务 / 订单');
  await override(dlg(),'tenant','child-tenant');
  await field('启用参数 2',dlg()).check();
  await add(dlg(),3,'tag','one');
  await add(dlg(),4,'tag','two');
  await save();
  await openRequest('同级接口','QA');
  await send('QA','/sibling','child','zh-CN','child-tenant',['one','two']);
  await openRequest('查订单','QA');
  await send('QA','/orders','child','zh-CN','child-tenant',['beta','stable']);
  await field('接口所属项目').selectOption(otherId);await settings();assert.equal(await dlg().getByLabel(/^参数名称 /).count(),0);
  assert.equal(hits.length,9);console.log(JSON.stringify(hits));
}finally{try{await app?.close();}finally{for(const s of servers){s.closeAllConnections();s.close();}await rm(root,{recursive:true,force:true});}}
