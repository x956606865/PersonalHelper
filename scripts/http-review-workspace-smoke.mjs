import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-workspace-review-'));
const shots=path.resolve('docs/plans/assets/review-part2/workspace');
const ids=Array.from({length:4},()=>randomUUID());
const titles=['库存查询','订单详情','支付流水','发货记录'];
const project='d6209655-1246-4a11-a479-81f91986b50a';
const defaultFocus={label:'请求体',start:2,end:2};
let app,page,hits=0;
const server=createServer((_,res)=>{hits++;res.end('ok');});
const button=name=>page.getByRole('button',{name,exact:true});
const body=()=>page.getByRole('textbox',{name:'请求体',exact:true});
const tab=name=>page.getByRole('tab',{name,exact:true});
const tabNames=()=>page.getByRole('tablist',{name:'请求标签'}).getByRole('tab').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
const workspace=()=>page.evaluate(()=>window.reiPanel.http.readWorkspace());
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1280,800));
}
async function quit(){await app.close();app=undefined;}
function corrupt(change){
  const db=new Database(path.join(profile,'http-workspace.sqlite'));
  try{db.transaction(change)(db);}finally{db.close();}
}
async function shot(name){
  await page.mouse.move(2,12);await page.locator('.http-page:visible').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  await page.evaluate(async({ids,titles,base,project,defaultFocus})=>{
    const api=window.reiPanel.http;
    const changed=[];
    for(const [i,id] of ids.entries()){
      const request={method:'POST',url:base+'/api/'+['stock','orders','payments','shipping'][i],headers:[],body:'保存的参数'};
      await api.save({id,name:titles[i],request});
      changed.push({id,number:i+1,envId:'',tab:'请求体',draft:{...request,body:titles[i]+'草稿'},paused:{query:[],headers:[]}});
    }
    await api.writeWorkspace({layout:{ids,activeId:ids[3],focus:defaultFocus},changed,removed:[]});
    localStorage.setItem('http-library-order:'+project,'{');
  },{ids,titles,base,project,defaultFocus});
  await quit();
  corrupt(db=>{
    db.prepare('DELETE FROM workspace WHERE id=?').run(ids[1]);
    db.prepare("UPDATE workspace SET value='{' WHERE id=?").run(ids[2]);
  });
  await launch();await button('接口').click();
  await tab('发货记录').waitFor();assert.deepEqual(await tabNames(),['库存查询','发货记录']);
  const warning=page.getByRole('status').filter({hasText:'未能恢复以下草稿'});
  assert.match(await warning.innerText(),/订单详情、支付流水/);
  assert.equal(await tab('发货记录').getAttribute('aria-selected'),'true');
  assert.deepEqual(await body().evaluate(el=>[el.value,document.activeElement===el,el.selectionStart,el.selectionEnd]),['发货记录草稿',true,2,2]);
  for(const title of titles)await button('POST '+title).waitFor();
  await shot('recovered');await page.keyboard.insertText('单');
  assert.equal(await body().inputValue(),'发货单记录草稿');
  await button('知道了').click();
  await button('管理请求 支付流水（根目录）').click();
  await page.getByRole('menuitem',{name:'删除',exact:true}).click();await button('删除请求').click();
  await button('POST 支付流水').waitFor({state:'detached'});
  await page.evaluate(project=>localStorage.setItem('http-library-order:'+project,'{"root":"损坏的排序"}'),project);
  await button('撤销').click();await button('POST 支付流水').waitFor();
  assert.equal(await page.getByText('内容已恢复，请求库排序未能保存。',{exact:true}).count(),0);
  await tab('库存查询').click();
  assert.equal(await body().inputValue(),'库存查询草稿');
  await button('复制草稿').click();
  const copied=await page.getByRole('tab',{selected:true}).getAttribute('aria-label');
  assert.match(copied,/副本/);
  await button('关闭 '+copied).click();
  await page.getByRole('dialog').getByLabel('请求名称').fill('库存复核');
  await button('保存并关闭').click();await tab(copied).waitFor({state:'detached'});
  await page.keyboard.press('Meta+Shift+t');
  await page.getByRole('tab',{name:'库存复核',exact:true,selected:true}).waitFor();
  assert.equal(await body().inputValue(),'库存查询草稿');
  let restored=await workspace(),savedCopy=restored.tabs.find(t=>t.id===restored.layout.activeId);
  assert.equal(savedCopy.draftCopy,undefined);
  assert.equal(await tab('库存复核').getAttribute('aria-description'),null);
  await shot('saved-copy');
  const invalidLayout={...restored.layout,activeId:randomUUID()};
  assert.equal(await page.evaluate(async layout=>{
    try{await window.reiPanel.http.writeWorkspace({layout,changed:[],removed:[]});return false;}
    catch{return true;}
  },invalidLayout),true);
  await quit();
  corrupt(db=>db.prepare("UPDATE workspace SET value=? WHERE id='layout'").run(JSON.stringify({...invalidLayout,focus:defaultFocus})));
  await launch();await button('接口').click();
  await page.getByRole('tab',{name:'库存查询',exact:true,selected:true}).waitFor();
  assert.equal(await body().inputValue(),'库存查询草稿');
  assert.equal(await body().evaluate(el=>document.activeElement===el),false);
  await tab('发货记录').click();assert.equal(await body().inputValue(),'发货单记录草稿');await quit();
  corrupt(db=>db.prepare("UPDATE workspace SET value='{' WHERE id='layout'").run());
  await launch();await button('接口').click();await tab('库存复核').waitFor();
  await page.getByText(/未能读取原标签顺序/).waitFor();
  assert.deepEqual(new Set(await tabNames()),new Set(['库存查询','发货记录','库存复核']));
  await quit();
  corrupt(db=>db.prepare("DELETE FROM workspace WHERE id='layout'").run());
  await launch();await button('接口').click();await tab('发货记录').waitFor();
  await page.getByText(/未能读取原标签顺序/).waitFor();
  assert.deepEqual(new Set(await tabNames()),new Set(['库存查询','发货记录','库存复核']));
  await quit();
  corrupt(db=>db.prepare("DELETE FROM workspace WHERE id<>'layout'").run());
  await launch();await button('接口').click();await page.getByRole('tab',{name:'新请求 1',selected:true}).waitFor();
  await page.getByText(/未能恢复以下草稿/).waitFor();
  await page.getByLabel('请求 URL',{exact:true}).fill(base+'/recovered-empty');
  assert.equal((await workspace()).tabs[0].draft.url,base+'/recovered-empty');
  assert.equal(hits,0);
  console.log('PASS missing and malformed drafts skipped; intact order, selection, caret and library survived; saved copy reopened clean; rejected invalid layout write, restored invalid active ID and corrupt layout, all-missing fallback editable; requests=0');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
