import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-actions-'));
const shots=path.resolve('docs/plans/assets/http-request-actions');
let hits=0,app,page;
const server=createServer((req,res)=>{hits++;res.end('ok');});
const btn=name=>page.getByRole('button',{name,exact:true});
const dlg=()=>page.getByRole('dialog');
const menu=name=>page.getByRole('menuitem',{name,exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const saved=()=>page.evaluate(()=>window.reiPanel.http.list());
const history=id=>page.evaluate(async requestId=>(await window.reiPanel.http.history({requestId,page:0})).items.map(r=>r.id),id);
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function action(name,group,command){await btn('管理请求 '+name+'（'+group+'）').click();await menu(command).click();}
async function shot(name){await page.mouse.move(20,30);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');await mkdir(shots,{recursive:true});
  await launch();
  const [a,b]=await page.evaluate(async base=>{
    const http=window.reiPanel.http,entries=[];
    for(const [group,route] of [['订单','orders'],['库存','stock']]){
      const folder=await http.createFolder(null,group);
      const entry={id:crypto.randomUUID(),folderId:folder.id,name:'查详情',auth:{kind:'none'},
        request:{method:'POST',url:base+'/'+route+'/{id}?page=1',pathParams:[['id','42']],headers:[['Content-Type','application/json']],body:JSON.stringify({route})},
        paused:{query:[{index:1,pair:['trace','1'],raw:'trace=1'}],headers:[{index:1,pair:['X-Optional','yes']}]}};
      await http.save(entry);entries.push(entry);
    }
    await http.history({page:0});return entries;
  },'http://127.0.0.1:'+server.address().port);
  await app.close();app=undefined;
  execFileSync('python3',['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    for i,ident in enumerate(sys.argv[2:]):
        db.execute("INSERT INTO history(requestId,name,started,environmentName,method,host,status,statusText,elapsed,body,truncated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",(ident,"查详情",100+i,"本机","POST","localhost",200,"OK",10,"fixture-"+str(i),0))
`,path.join(profile,'http-history.sqlite'),a.id,b.id]);
  await launch();await btn('接口').click();await btn('订单').waitFor();
  const originalHistory=await history(a.id),otherHistory=await history(b.id);assert.equal(originalHistory.length,1);assert.equal(otherHistory.length,1);
  await page.getByRole('searchbox').fill('查详情');
  const orderRow=page.locator('button.http-item').filter({has:page.getByText('订单',{exact:true})});
  await orderRow.click();
  const draftBody='{"route":"unsaved","note":"中文"}';
  const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
  await body().fill(draftBody);await page.getByLabel('路径参数 id').fill('73');
  await btn('管理请求 查详情（订单）').click();await menu('复制').waitFor();await shot('menu');await menu('复制').click();
  await btn('管理请求 查详情 副本（订单）').waitFor({state:'attached'});
  const copy=(await saved()).find(row=>row.name==='查详情 副本');assert.ok(copy);
  assert.deepEqual({...copy,name:a.name,id:a.id},a);
  assert.equal(await body().inputValue(),draftBody);assert.deepEqual(await history(copy.id),[]);
  await btn('另存为').click();await dlg().getByLabel('请求名称').fill('查详情 草稿版');
  await dlg().getByLabel('保存到文件夹').selectOption({label:'库存'});await page.getByText('已复制为「查详情 副本」',{exact:true}).waitFor({state:'hidden'});await shot('save-as');
  await btn('保存').click();await tab('查详情 草稿版').waitFor();
  const variant=(await saved()).find(row=>row.name==='查详情 草稿版');assert.ok(variant);
  assert.notEqual(variant.id,a.id);assert.notEqual(variant.id,copy.id);
  assert.equal(variant.folderId,b.folderId);assert.equal(variant.request.body,draftBody);
  assert.deepEqual(variant.request.pathParams,[['id','73']]);assert.deepEqual(variant.auth,a.auth);
  assert.deepEqual(variant.paused,a.paused);assert.deepEqual(await history(variant.id),[]);
  assert.equal(await tab('查详情 草稿版').getAttribute('aria-selected'),'true');
  assert.deepEqual((await saved()).find(row=>row.id===a.id),a);
  await tab('查详情').click();assert.equal(await body().inputValue(),draftBody);
  await action(a.name,'订单','删除');await dlg().getByText('订单 / 查详情',{exact:true}).waitFor();
  await page.getByText('请求已保存',{exact:true}).waitFor({state:'hidden'});await shot('delete');await btn('取消').click();assert.equal((await saved()).length,4);
  await action(a.name,'订单','删除');await btn('删除请求').click();await dlg().waitFor({state:'hidden'});
  assert.equal(await body().inputValue(),draftBody);assert.match(await page.getByRole('tab',{selected:true}).getAttribute('aria-label'),/^新请求/);
  const after=await saved();assert.equal(after.length,3);assert.ok(!after.some(r=>r.id===a.id));
  assert.deepEqual(after.find(r=>r.id===b.id),b);assert.deepEqual(after.find(r=>r.id===copy.id),copy);
  assert.deepEqual(await history(a.id),originalHistory);assert.deepEqual(await history(b.id),otherHistory);
  await app.close();app=undefined;await launch();await btn('接口').click();await btn('库存').waitFor();
  assert.deepEqual(await saved(),after);assert.equal(await body().inputValue(),draftBody);
  assert.equal((await page.evaluate(()=>window.reiPanel.http.history({page:0}))).items.length,2);
  assert.deepEqual(await history(variant.id),[]);assert.equal(hits,0);
  console.log(JSON.stringify({copiedSavedPath:'42',savedDraftPath:'73',remainingRequests:after.length,retainedHistory:2,serverHits:hits}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
