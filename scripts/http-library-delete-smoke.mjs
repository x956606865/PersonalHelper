import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-library-delete-'));
const shots=path.resolve('docs/plans/assets/http-library-delete'),hits=[];
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(req.url==='/wait')res.write('waiting');
  else res.end(req.url==='/v1/orders'?'OLD-ORDER':'NEW-ORDER');
});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const confirm=name=>dialog().getByRole('button',{name,exact:true});
const search=()=>page.getByRole('searchbox',{name:'搜索已保存请求'});
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const entries=()=>page.evaluate(()=>window.reiPanel.http.list());
const folders=()=>page.evaluate(()=>window.reiPanel.http.listFolders());
async function openDetail(group){
  await search().fill('查详情');
  await page.locator('button.http-item').filter({has:page.getByText(group+' / 订单',{exact:true})}).click();
  await search().fill('');
}
async function openDelete(group){
  await button('管理文件夹 '+group).click();
  await page.getByRole('menuitem',{name:'删除文件夹…',exact:true}).click();
}
async function shot(name){
  await page.mouse.move(2,10);
  await dialog().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  await launch();
  const ids=await page.evaluate(async base=>{
    const api=window.reiPanel.http,ids={};
    async function save(folder,name,route){
      const id=crypto.randomUUID();
      await api.save({id,folderId:folder.id,name,request:{method:'POST',url:base+route,headers:[],body:'order'}});
      return id;
    }
    for(const [i,name] of ['旧版','新版'].entries()){
      const root=await api.createFolder(null,name),orders=await api.createFolder(root.id,'订单');
      ids[name]=await save(orders,'查详情','/v'+(i+1)+'/orders');
      await save(root,'临时请求','/tmp'+i);
      if(!i){
        await api.createFolder(orders.id,'归档');
        await api.updateFolder(root.id,{headers:[['X-Version','old']]});
      }
    }
    ids.wait=await save(await api.createFolder(null,'运行中'),'等待响应','/wait');
    return ids;
  },'http://127.0.0.1:'+server.address().port);
  await button('接口').click();await openDetail('旧版');
  // Establish genuine history before exercising offline library actions.
  await button('发送').click();await page.getByText('OLD-ORDER',{exact:true}).waitFor();
  await body().fill('订单草稿-');
  const initial=await entries(),initialFolders=await folders();
  await button('多选').click();
  for(const group of ['旧版','新版'])await page.getByRole('checkbox',{name:'选择 临时请求（'+group+'）',exact:true}).check();
  await button('删除所选请求').click();
  assert.deepEqual((await dialog().locator('.http-delete-groups strong').allTextContents()).sort(),['旧版','新版'].sort());
  await shot('bulk');await confirm('取消').click();assert.deepEqual(await entries(),initial);
  await button('删除所选请求').click();await confirm('删除请求').click();await dialog().waitFor({state:'hidden'});
  assert.deepEqual(await entries(),initial.filter(r=>r.name!=='临时请求'));
  await openDelete('旧版');await dialog().getByText('将删除 3 个文件夹和 1 个请求。').waitFor();
  await shot('folder');await confirm('取消').click();assert.deepEqual(await folders(),initialFolders);
  const before=await entries();assert.deepEqual(before.filter(r=>r.name==='查详情').map(r=>r.id).sort(),[ids.旧版,ids.新版].sort());
  await openDelete('旧版');await confirm('删除文件夹').click();await dialog().waitFor({state:'hidden'});
  assert.deepEqual(await entries(),before.filter(r=>r.id!==ids.旧版));
  assert.deepEqual((await folders()).map(f=>f.name).sort(),['新版','订单','运行中'].sort());
  assert.match(await page.getByRole('tab',{selected:true}).getAttribute('aria-label'),/^新请求/);
  assert.equal(await body().inputValue(),'订单草稿-');await body().click();await body().press('Meta+ArrowRight');await body().pressSequentially('42');
  await button('预览请求').click();await dialog().getByRole('rowheader',{name:'X-Version',exact:true}).waitFor();
  await dialog().getByRole('cell',{name:'old',exact:true}).waitFor();await confirm('返回编辑').click();
  await app.close();app=undefined;await launch();await button('接口').click();await button('新版').waitFor();
  assert.equal(await body().inputValue(),'订单草稿-42');
  assert.deepEqual(await entries(),before.filter(r=>r.id!==ids.旧版));
  await button('历史').click();await dialog().locator('.http-history-row').click();
  await dialog().getByText('OLD-ORDER',{exact:true}).waitFor();await shot('history');await confirm('关闭').click();
  assert.deepEqual(hits,['/v1/orders']);
  await openDetail('新版');await button('发送').click();await page.getByText('NEW-ORDER',{exact:true}).waitFor();
  await button('POST 等待响应').click();await button('发送').click();
  await page.waitForFunction(()=>document.body.innerText.includes('正在接收响应'));
  await openDelete('运行中');assert.ok(await confirm('删除文件夹').isDisabled());
  await assert.rejects(page.evaluate(id=>window.reiPanel.http.deleteLibraryItems({requestIds:[id]}),ids.wait),/请先结束/);
  await confirm('取消').click();await button('取消请求').click();await button('发送').waitFor();
  assert.ok((await entries()).some(e=>e.id===ids.wait));assert.deepEqual(hits,['/v1/orders','/v2/orders','/wait']);
  console.log('PASS: batch removed two requests across folders; removed three old folders and one request; new request and old history survived; draft retained inherited header and editing after restart; active transfer protected. Requests during library actions: 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
