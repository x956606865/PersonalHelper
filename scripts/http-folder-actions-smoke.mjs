import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-folder-actions-'));
const shots=path.resolve('docs/plans/assets/http-folder-actions');
const requests=[];
const server=createServer((req,res)=>{requests.push(req.url);res.end();});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const menuAction=name=>page.getByRole('menuitem',{name,exact:true});
const search=()=>page.getByRole('searchbox',{name:'搜索已保存请求'});
const items=()=>page.getByRole('complementary',{name:'已保存请求'}).locator('button.http-item');
const managedPath='业务接口 / 库存';
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
async function history(id){
  return page.evaluate(async requestId=>{
    const client=window.reiPanel.http;
    const {items}=await client.history({requestId,page:0});
    return Promise.all(items.map(item=>client.historyDetail(item.id)));
  },id);
}
async function shot(name){
  await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  await mkdir(shots,{recursive:true});await launch();
  const fixture=await page.evaluate(async origin=>{
    const client=window.reiPanel.http;
    const business=await client.createFolder(null,'业务接口'),target=await client.createFolder(null,'供应链');
    const stock=await client.createFolder(business.id,'库存'),orders=await client.createFolder(business.id,'订单');
    const archive=await client.createFolder(stock.id,'归档');
    const records=[];
    for(const [folderId,resource] of [[orders.id,'orders'],[archive.id,'inventory']]){
      const entry={id:crypto.randomUUID(),folderId,name:'查详情',request:{method:'GET',url:origin+'/'+resource+'/detail?id=42',headers:[['X-Module',resource]],body:''}};
      await client.save(entry);records.push(entry);
    }
    await client.history({page:0});
    const folders=await client.listFolders();
    return {stock:folders.find(f=>f.id===stock.id),archive:folders.find(f=>f.id===archive.id),target,business,orders,records};
  },'http://127.0.0.1:'+server.address().port);
  // Pre-existing rows, written offline to keep the service counter at zero throughout.
  execFileSync('python3',['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    for request_id,body in zip(sys.argv[2:],["orders-before","inventory-before"]):
        db.execute("INSERT INTO history(requestId,name,started,environmentId,environmentName,method,host,status,statusText,elapsed,body,truncated) VALUES(?,?,?,NULL,?,?,?,?,?,?,?,0)",
                   (request_id,"查详情",1795485600000,"QA","GET","qa.example.test",200,"OK",27,body))
`,path.join(profile,'http-history.sqlite'),...fixture.records.map(row=>row.id)]);
  const [orderRequest,stockRequest]=fixture.records;
  const before=await history(stockRequest.id);
  assert.equal(before.length,1);
  await button('接口').click();
  await button('管理文件夹 '+managedPath).click();await menuAction('重命名').waitFor();
  await shot('folder-menu');
  await menuAction('重命名').click();
  await dialog().getByLabel('文件夹名称').fill('订单');await button('保存').click();
  await dialog().getByText('这个位置已有同名文件夹。').waitFor();
  await dialog().getByLabel('文件夹名称').fill('库存服务');await button('保存').click();
  await dialog().waitFor({state:'hidden'});
  await button('管理文件夹 业务接口 / 库存服务').click();await menuAction('移动到…').click();
  const target=dialog().getByLabel('目标文件夹');
  const optionIds=await target.locator('option').evaluateAll(options=>options.map(option=>option.value));
  assert.ok(!optionIds.includes(fixture.stock.id) && !optionIds.includes(fixture.archive.id));
  assert.ok(optionIds.includes(fixture.target.id) && optionIds.includes(''));
  for(const parentId of [fixture.stock.id,fixture.archive.id]){
    await assert.rejects(page.evaluate(([id,parentId])=>window.reiPanel.http.updateFolder(id,{parentId}),[fixture.stock.id,parentId]),/不能移动到自身或子文件夹/);
  }
  await target.selectOption({label:'供应链'});await button('移动').click();await dialog().waitFor({state:'hidden'});
  await button('管理文件夹 供应链 / 库存服务 / 归档').waitFor();
  await page.mouse.move(90,24);await shot('moved-tree');
  await app.close();app=undefined;await launch();await button('接口').click();
  await search().fill('/inventory');await items().first().waitFor();
  assert.equal(await items().count(),1);
  assert.equal(await items().locator('small').innerText(),'供应链 / 库存服务 / 归档');
  await items().click();await button('历史').click();
  await dialog().locator('.http-history-row').click();await dialog().getByText('inventory-before').waitFor();
  assert.deepEqual(await history(stockRequest.id),before);
  await dialog().getByRole('button',{name:'关闭'}).click();
  await search().fill('查详情');
  assert.deepEqual((await items().locator('small').allTextContents()).sort(),['供应链 / 库存服务 / 归档','业务接口 / 订单'].sort());
  await shot('reopened-search');
  const library=await page.evaluate(async()=>({folders:await window.reiPanel.http.listFolders(),entries:await window.reiPanel.http.list()}));
  assert.deepEqual(library.entries.sort((a,b)=>a.id.localeCompare(b.id)),fixture.records.sort((a,b)=>a.id.localeCompare(b.id)));
  assert.deepEqual(library.folders.find(f=>f.id===fixture.stock.id),{...fixture.stock,name:'库存服务',parentId:fixture.target.id});
  assert.deepEqual(library.folders.find(f=>f.id===fixture.archive.id),fixture.archive);
  assert.equal((await history(orderRequest.id))[0].body,'orders-before');
  assert.deepEqual(requests,[]);
  console.log(JSON.stringify({stockPath:'供应链 / 库存服务 / 归档',ordersPath:'业务接口 / 订单',historyPreserved:true,serverRequests:requests.length}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
