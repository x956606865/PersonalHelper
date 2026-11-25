import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-rename-'));
const shots=path.resolve('docs/plans/assets/http-request-rename');
let hits=0,app,page;
const server=createServer((_req,res)=>{hits++;res.end();});
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const saved=()=>page.evaluate(()=>window.reiPanel.http.list());
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const search=()=>page.getByRole('searchbox',{name:'搜索已保存请求'});
const history=id=>page.evaluate(async requestId=>{
  const api=window.reiPanel.http,{items}=await api.history({requestId,page:0});
  return Promise.all(items.map(row=>api.historyDetail(row.id)));
},id);
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function renameOrder(){
  await button('管理请求 查详情（订单）').click();
  await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
  return dialog().getByRole('textbox',{name:'请求名称'});
}
async function shot(target,name){
  await page.mouse.move(3,12);await target.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');await launch();
  const [order,stock]=await page.evaluate(async base=>{
    const api=window.reiPanel.http,ids=[];
    for(const [folderName,route] of [['订单','orders'],['库存','stock']]){
      const folder=await api.createFolder(null,folderName),id=crypto.randomUUID();
      await api.save({id,name:'查详情',folderId:folder.id,
        request:{method:'POST',url:base+'/'+route+'?id=42',headers:[['Content-Type','application/json']],body:'{"id":42}'},
        examples:[{id:crypto.randomUUID(),name:'样例',query:'id=50',body:'{"id":50}'}]});
      ids.push(id);
    }
    await api.history({page:0});
    return ids;
  },'http://127.0.0.1:'+server.address().port);
  // Seed previous responses offline so every network request during this test is observable.
  execFileSync('python3',['-c',`import sqlite3,sys,time
with sqlite3.connect(sys.argv[1]) as db:
    for ident,body in zip(sys.argv[2:],["ORDER-HISTORY","STOCK-HISTORY"]):
        db.execute("INSERT INTO history(requestId,name,started,environmentName,method,host,status,statusText,elapsed,body,truncated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",(ident,"查详情",int(time.time()*1000),"本机","POST","localhost",200,"OK",12,body,0))
`,path.join(profile,'http-history.sqlite'),order,stock]);
  const before=await saved(),expected=before.map(e=>e.id===order?{...e,name:'查订单详情'}:e).sort((a,b)=>a.name.localeCompare(b.name));
  const histories=await Promise.all([history(order),history(stock)]);assert.ok(histories.every(items=>items.length===1));
  await button('接口').click();await search().fill('查详情');
  await page.locator('button.http-item').filter({has:page.getByText('订单',{exact:true})}).click();await search().fill('');
  const draft='{"id":73,"备注":"未保存"}';
  await body().fill(draft);
  let field=await renameOrder();assert.equal(await field.inputValue(),'查详情');
  assert.ok(await dialog().getByRole('button',{name:'保存'}).isDisabled());
  await field.fill('   ');assert.ok(await dialog().getByRole('button',{name:'保存'}).isDisabled());
  await field.fill('放弃修改');await field.press('Escape');assert.deepEqual(await saved(),before);
  field=await renameOrder();await field.fill('查订单详情');await shot(dialog(),'rename');
  await field.press('Enter');await dialog().waitFor({state:'hidden'});
  async function checkEditor(){
    assert.equal(await page.getByRole('tab',{selected:true}).getAttribute('aria-label'),'查订单详情');
    assert.equal(await body().inputValue(),draft);
    await button('管理请求 查订单详情（订单）').waitFor({state:'attached'});
    await button('管理请求 查详情（库存）').waitFor({state:'attached'});
    assert.deepEqual(await saved(),expected);
  }
  await checkEditor();await app.close();app=undefined;await launch();await button('接口').click();
  await page.getByRole('tab',{name:'查订单详情',exact:true}).waitFor();
  await checkEditor();await shot(page,'restored');
  await search().fill('查订单详情');assert.equal(await page.locator('button.http-item').count(),1);
  assert.match(await page.locator('button.http-item').innerText(),/订单/);await search().fill('');
  assert.deepEqual(await Promise.all([history(order),history(stock)]),histories);
  await button('历史').click();await dialog().locator('.http-history-row').click();
  await dialog().getByText('ORDER-HISTORY',{exact:true}).waitFor();
  assert.equal(hits,0);
  console.log('PASS: canceled rename preserved both records. Confirmed rename changed only the order name; title, unsaved body, examples, saved bodies and both history snapshots verified after restart. HTTP requests: 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
