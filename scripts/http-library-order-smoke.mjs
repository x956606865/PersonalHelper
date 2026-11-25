import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-library-order-'));
const shots=path.resolve('docs/plans/assets/http-library-order');
const hits=[],server=createServer((req,res)=>{hits.push(req.url);res.setHeader('Content-Type','text/plain');res.end('saved-history');});
const other=randomUUID(),names=['登录','创建订单','查订单'],draft='{"order":"未发送的草稿"}';
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const library=()=>page.getByRole('complementary',{name:'已保存请求'});
const row=name=>library().getByRole('button',{name:'POST '+name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function checkOrder(folder,expected){
  await page.waitForFunction(({folder,expected})=>{
    const button=[...document.querySelectorAll('.http-library:not([hidden]) button.http-folder-toggle')].find(b=>b.textContent===folder && b.getBoundingClientRect().width);
    const rows=button?.closest('li')?.querySelectorAll(':scope > ul > li > .http-item > .http-library-title')??[];
    return JSON.stringify([...rows].map(r=>r.textContent))===JSON.stringify(expected);
  },{folder,expected});
}
async function screenshot(name,area){await page.mouse.move(5,5);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function arrange(folder){
  // Move from the end so that the first two rows land just above the next sibling.
  for(const i of [1,0])await row(names[i]).dragTo(row(names[i+1]),{targetPosition:{x:22,y:3}});
  await checkOrder(folder,names);
}
async function preview(){
  await button('预览请求').click();const dialog=page.getByRole('dialog');
  const header=dialog.getByRole('row').filter({has:page.getByRole('rowheader',{name:'X-Tenant-ID',exact:true})});
  await header.waitFor();assert.deepEqual(await header.getByRole('cell').allTextContents(),['orders-qa','业务 / 订单']);
  await screenshot('headers',dialog);await dialog.getByRole('button',{name:'返回编辑',exact:true}).click();
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  await launch();
  const ids=await page.evaluate(async({other,names,url})=>{
    const api=window.reiPanel.http;
    await window.reiPanel.projects.create({id:other,name:'独立项目',category:'software'});
    const otherApi=window.reiPanel.httpForProject(other),flow=await otherApi.createFolder(null,'流程');
    await otherApi.createFolder(flow.id,'归档');
    const source=await api.createFolder(null,'待整理'),parent=await api.createFolder(null,'业务'),target=await api.createFolder(parent.id,'订单');
    await api.updateFolder(target.id,{headers:[['X-Tenant-ID','orders-qa']]});
    const ids=names.map(()=>crypto.randomUUID());
    for(const [i,name] of names.entries()){
      const entry={id:ids[i],name,request:{method:'POST',url:url+'/action/'+i,body:'saved-'+i,headers:[]}};
      await api.save({...entry,folderId:source.id});await window.reiPanel.httpForProject(other).save(entry);
    }
    return ids;
  },{other,names,url});
  await button('接口').click();await row('查订单').click();await button('发送').click();
  await page.getByRole('region',{name:'响应'}).getByText('saved-history',{exact:true}).waitFor();
  const history=()=>page.evaluate(async id=>{const c=window.reiPanel.http;const list=await c.history({requestId:id,page:0});return c.historyDetail(list.items[0].id);},ids[2]);
  const initial=await history();assert.deepEqual(hits,['/action/2']);
  await page.getByRole('textbox',{name:'请求体',exact:true}).fill(draft);
  await arrange('待整理');await screenshot('ordered',library());
  const rootProject=await library().getByLabel('接口所属项目').inputValue();
  const rootTitles=()=>library().locator('.http-library-scroll > ul > li > .http-item > .http-library-title');
  await library().getByLabel('接口所属项目').selectOption(other);
  await row('查订单').waitFor();const otherBefore=await rootTitles().allTextContents();
  assert.notDeepEqual(otherBefore,names);await row(names[1]).dragTo(row(names[2]),{targetPosition:{x:20,y:3}});
  await row(names[0]).dragTo(row(names[1]),{targetPosition:{x:20,y:3}});
  assert.deepEqual(await rootTitles().allTextContents(),names);
  await library().getByLabel('接口所属项目').selectOption(rootProject);await checkOrder('待整理',names);
  await library().getByRole('button',{name:'订单',exact:true}).click();
  await row('查订单').dragTo(library().getByRole('button',{name:'订单',exact:true}));
  await checkOrder('订单',['查订单']);await checkOrder('待整理',names.slice(0,2));
  assert.equal(await page.getByRole('textbox',{name:'请求体',exact:true}).inputValue(),draft);
  await preview();
  const saved=await page.evaluate(async id=>(await window.reiPanel.http.list()).find(e=>e.id===id),ids[2]);
  assert.equal(saved.request.body,'saved-2');assert.equal(await history().then(v=>v.body),initial.body);
  await app.close();app=undefined;await launch();await button('接口').click();
  await checkOrder('待整理',names.slice(0,2));await checkOrder('订单',['查订单']);
  await row('查订单').click();assert.equal(await page.getByRole('textbox',{name:'请求体',exact:true}).inputValue(),draft);
  assert.deepEqual(await history(),initial);await screenshot('restored',page.locator('.http-layout:visible'));
  await library().getByLabel('接口所属项目').selectOption(other);await row('查订单').waitFor();
  assert.deepEqual(await rootTitles().allTextContents(),names);
  const flow=library().getByRole('button',{name:'流程',exact:true}),archive=library().getByRole('button',{name:'归档',exact:true});
  await archive.dragTo(library().locator('.http-library-root'));await library().getByRole('button',{name:'管理文件夹 归档',exact:true}).waitFor();
  await archive.dragTo(flow);await library().getByRole('button',{name:'管理文件夹 流程 / 归档',exact:true}).waitFor();
  await flow.dragTo(archive);
  const tree=await page.evaluate(id=>window.reiPanel.httpForProject(id).listFolders(),other);
  assert.equal(tree.find(f=>f.name==='流程').parentId,null);
  assert.equal(tree.find(f=>f.name==='归档').parentId,tree.find(f=>f.name==='流程').id);
  assert.deepEqual(hits,['/action/2']);
  console.log('PASS: native drag reordered three requests, moved into a collapsed nested folder, inherited target headers, retained draft, saved body and history across restart. Zero requests during reorganization.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
