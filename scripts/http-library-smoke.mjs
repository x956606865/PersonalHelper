import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-library-'));
const profile=path.join(root,'profile');
const shots=process.env.REI_TEST_SCREENSHOTS??path.resolve('docs/plans/assets/http-library');
const hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end();});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const library=()=>page.getByRole('complementary',{name:'已保存请求'});
const search=()=>library().getByRole('searchbox');
const results=()=>library().locator('button.http-item');
const snapshot=()=>page.evaluate(()=>window.reiPanel.http.list());
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();await search().waitFor();
}
async function createFolder(name,parent){
  if(parent){
    await button('管理文件夹 '+parent).click();
    await page.getByRole('menuitem',{name:'新建子文件夹'}).click();
  }else await button('新建文件夹').click();
  if(parent)assert.equal(await dialog().getByLabel('上级文件夹').locator('option:checked').innerText(),parent);
  await dialog().getByLabel('文件夹名称').fill(name);await button('创建').click();await dialog().waitFor({state:'hidden'});
}
async function saveRequest(base,resource,group){
  await button('导入请求').click();
  await dialog().getByLabel('导入内容').fill("curl '"+base+'/'+resource+"/detail?id=42&view=full' -H 'X-Module: "+resource+"'");
  await button('填入请求').click();await button('保存请求').click();
  await dialog().getByLabel('请求名称').fill('查详情');
  await dialog().getByLabel('保存到文件夹').selectOption({label:'业务接口 / '+group});
  await button('保存').click();await dialog().waitFor({state:'hidden'});
}
async function shot(name){await page.mouse.move(90,24);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await mkdir(shots,{recursive:true});await launch();
  await createFolder('业务接口');await createFolder('订单','业务接口');await createFolder('库存','业务接口');
  await createFolder('归档','业务接口 / 库存');
  await saveRequest(base,'orders','订单');await saveRequest(base,'inventory','库存');
  const before=await snapshot();
  const inventory=before.find(entry=>entry.request.url.includes('/inventory'));
  const orders=before.find(entry=>entry.id!==inventory.id);
  assert.ok(orders.folderId && inventory.folderId && orders.folderId!==inventory.folderId);
  await page.evaluate(()=>window.reiPanel.http.history({page:0}));
  await app.close();app=undefined;
  // Install two historical rows offline. A history check must never send a setup request.
  execFileSync('python3',['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    for request_id,body in zip(sys.argv[2:],["inventory-before-move","orders-before-move"]):
        db.execute("INSERT INTO history(requestId,name,started,environmentId,environmentName,method,host,status,statusText,elapsed,body,truncated) VALUES(?,?,?,NULL,?,?,?,?,?,?,?,0)",
                   (request_id,"查详情",1795485600000,"QA","GET","qa.example.test",200,"OK",27,body))
`,path.join(profile,'http-history.sqlite'),inventory.id,orders.id]);
  await launch();
  await button('订单').waitFor();await results().first().waitFor();
  await shot('tree');
  await button('业务接口').click();
  assert.equal(await results().count(),0);
  await search().fill('查详情');
  assert.deepEqual((await results().locator('small').allTextContents()).sort(),['业务接口 / 库存','业务接口 / 订单'].sort());
  await shot('name-search');
  await search().fill('/inventory');
  assert.equal(await results().count(),1);
  assert.equal(await results().locator('small').innerText(),'业务接口 / 库存');
  const readHistory=()=>page.evaluate(async id=>{
    const rows=await window.reiPanel.http.history({requestId:id,page:0});
    return Promise.all(rows.items.map(item=>window.reiPanel.http.historyDetail(item.id)));
  },inventory.id);
  const originalHistory=await readHistory();
  assert.equal(originalHistory.length,1);
  await results().click();await button('历史').click();
  await dialog().locator('.http-history-row').click();await dialog().getByText('inventory-before-move').waitFor();
  await dialog().getByRole('button',{name:'关闭'}).click();
  // Keep an unsaved edit in the open tab while moving the saved version.
  await page.getByLabel('参数值 2').fill('draft-only');
  await button('管理请求 查详情（业务接口 / 库存）').click();
  await page.getByRole('menuitem',{name:'移动到…',exact:true}).click();
  await dialog().getByLabel('目标文件夹').selectOption({label:'业务接口 / 库存 / 归档'});
  await button('移动').click();await dialog().waitFor({state:'hidden'});
  assert.equal(await results().locator('small').innerText(),'业务接口 / 库存 / 归档');
  assert.equal(await page.getByLabel('参数值 2').inputValue(),'draft-only');
  await page.locator('.http-request-tab[data-active=true]').getByRole('button',{name:'关闭 查详情',exact:true}).click();await results().click();
  assert.equal(await page.getByLabel('参数值 1').inputValue(),'42');
  assert.equal(await page.getByLabel('参数值 2').inputValue(),'full');
  await button('请求头').click();assert.equal(await page.getByLabel('请求头名称 1').inputValue(),'X-Module');
  assert.equal(await page.getByLabel('请求头值 1').inputValue(),'inventory');
  await shot('moved');
  await app.close();app=undefined;await launch();
  await search().fill('/inventory');await results().first().waitFor();
  assert.equal(await results().locator('small').innerText(),'业务接口 / 库存 / 归档');
  const after=await snapshot();
  const moved=after.find(row=>row.id===inventory.id);
  assert.notEqual(moved.folderId,inventory.folderId);
  assert.deepEqual({...moved,folderId:inventory.folderId},inventory);
  assert.deepEqual(after.find(row=>row.id===orders.id),orders);
  await results().click();await button('历史').click();
  await dialog().locator('.http-history-row').first().waitFor();
  assert.equal(await dialog().locator('.http-history-row').count(),1);
  assert.deepEqual(await readHistory(),originalHistory);
  await dialog().locator('.http-history-row').click();await dialog().getByText('inventory-before-move').waitFor();
  assert.equal(await page.evaluate(async()=>(await window.reiPanel.http.history({page:0})).items.length),2);
  assert.deepEqual(hits,[]);
  console.log(JSON.stringify({nameMatches:2,urlMatches:1,movedPath:'业务接口 / 库存 / 归档',preservedId:moved.id,historyRows:2,requests:hits.length}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
