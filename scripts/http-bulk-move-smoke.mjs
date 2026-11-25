import {selectExample,viewExampleResponse} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-move-'));
const shots=path.resolve('docs/plans/assets/http-bulk-move'),hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end();});
let app,page;
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const library=()=>page.getByRole('complementary',{name:'已保存请求'});
const check=name=>library().getByRole('checkbox',{name:'选择 '+name+'（待整理）',exact:true});
const search=()=>page.getByRole('searchbox',{name:'搜索已保存请求'});
const records=()=>page.evaluate(()=>window.reiPanel.http.list());
const history=id=>page.evaluate(async requestId=>{
  const http=window.reiPanel.http,rows=await http.history({requestId,page:0});
  return Promise.all(rows.items.map(r=>http.historyDetail(r.id)));
},id);
async function shot(name,area){
  await page.mouse.move(4,10);await area.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function preview(value,source){
  await button('预览请求').click();
  const target=dialog().getByRole('table',{name:'请求头'}).getByRole('row').filter({has:page.getByRole('rowheader',{name:'X-Team',exact:true})});
  assert.deepEqual(await target.getByRole('cell').allTextContents(),[value,source]);
  if(source==='业务 / 订单')await shot('headers',dialog());
  await button('返回编辑').click();
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  const {source,target}=await page.evaluate(async base=>{
    const api=window.reiPanel.http,source=await api.createFolder(null,'待整理'),parent=await api.createFolder(null,'业务');
    const target=await api.createFolder(parent.id,'订单');await api.updateFolder(target.id,{headers:[['X-Team','orders']]});
    for(const [name,route] of [['查订单','detail'],['改订单','edit'],['取消订单','cancel']]){
      await api.save({id:crypto.randomUUID(),name,folderId:source.id,request:{method:'POST',url:base+'/orders/'+route,
        headers:route==='edit'?[['X-Team','override']]:[],body:'stored-'+route},examples:[{id:crypto.randomUUID(),name:'归档',query:'stage=archived',body:'sample-'+route,
          response:{status:200,statusText:'OK',headers:[],body:'archived-'+route}}]});
    }
    await api.history({page:0});
    return {source,target};
  },base);
  const before=await records();
  execFileSync('python3',['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    for request_id in sys.argv[2:]:
        db.execute("INSERT INTO history(requestId,name,started,environmentId,environmentName,method,host,status,statusText,elapsed,body,truncated) VALUES(?,?,?,NULL,?,?,?,?,?,?,?,0)",
                   (request_id,"订单",1795485600000,"QA","POST","orders.test",200,"OK",18,"历史 "+request_id))
`,path.join(profile,'http-history.sqlite'),...before.map(e=>e.id)]);
  const histories=await Promise.all(before.map(e=>history(e.id)));assert.ok(histories.every(h=>h.length===1));
  await button('接口').click();await button('POST 查订单').click();const draft='draft: 保留这条未保存的订单';
  await page.getByLabel('请求体',{exact:true}).fill(draft);
  await button('多选').click();assert.ok(await library().getByRole('button',{name:'移动到…'}).isDisabled());
  await check('查订单').check();await search().fill('/orders/edit');await check('改订单').check();await search().fill('');
  assert.ok(await check('查订单').isChecked());assert.ok(!await check('取消订单').isChecked());
  await shot('selection',library());await button('移动到…').click();
  assert.ok(await button('移动').isDisabled());await dialog().getByLabel('目标文件夹').selectOption(target.id);
  await dialog().getByRole('button',{name:'取消'}).click();assert.deepEqual(await records(),before);
  await button('移动到…').click();await dialog().getByLabel('目标文件夹').selectOption(target.id);await shot('destination',dialog());
  await button('移动').click();await dialog().waitFor({state:'hidden'});
  const expected=before.map(e=>({...e,folderId:e.name==='取消订单'?source.id:target.id}));
  assert.deepEqual(await records(),expected);assert.equal(await page.getByLabel('请求体',{exact:true}).inputValue(),draft);
  await preview('orders','业务 / 订单');await button('POST 改订单').click();await preview('override','接口');
  await app.close();app=undefined;await launch();await button('接口').click();
  assert.deepEqual(await records(),expected);assert.deepEqual(await Promise.all(before.map(e=>history(e.id))),histories);
  await button('POST 查订单').click();assert.equal(await page.getByLabel('请求体',{exact:true}).inputValue(),draft);
  await button('历史').click();await dialog().locator('.http-history-row').click();
  await dialog().getByText('历史 '+before.find(e=>e.name==='查订单').id,{exact:true}).waitFor();await button('关闭').click();
  await selectExample(page,'归档');await viewExampleResponse(page);await dialog().getByText('archived-detail',{exact:true}).waitFor();
  await button('关闭').click();
  // Make the second selected fixture unavailable for one move, then retry only that item.
  const pair=expected.filter(e=>e.folderId===target.id);
  await button('多选').click();
  for(const entry of pair)await library().getByRole('checkbox',{name:'选择 '+entry.name+'（业务 / 订单）',exact:true}).check();
  await button('移动到…').click();await dialog().getByLabel('目标文件夹').selectOption(source.id);
  const held=path.join(profile,'http-requests',pair[1].id+'.json');
  await rename(held,held+'.held');
  try{
    await button('移动').click();await dialog().getByText('「'+pair[1].name+'」移动失败。已移动 1 项。请重试。',{exact:true}).waitFor();
    assert.deepEqual(await dialog().locator('.http-move-items strong').allTextContents(),[pair[1].name]);
    assert.equal((await records()).find(e=>e.id===pair[0].id).folderId,source.id);
  }finally{await rename(held+'.held',held);}
  await button('移动').click();await dialog().waitFor({state:'hidden'});assert.deepEqual(await records(),before);
  assert.deepEqual(hits,[]);console.log('PASS: moved 2 of 3 across search and tree; cancel unchanged, folder and request header precedence verified, examples, history and draft survived restart. Partial failure retried the remaining request. Server hits: 0.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
