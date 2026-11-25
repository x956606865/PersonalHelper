import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-example-search-'));
const shots=path.resolve('docs/plans/assets/http-example-search');
let requests=0,app;
const server=createServer((_req,res)=>{requests++;res.end();});
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);
  await page.emulateMedia({reducedMotion:'reduce'});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1390,800));
  await page.evaluate(async base=>{
    const api=window.reiPanel.http,business=await api.createFolder(null,'业务接口');
    for(const [folderName,name,route,reason] of [['订单','提交订单','orders','订单数量超过可售库存'],['仓储','锁定库存','reserve','可预留库存不足']]){
      const folder=await api.createFolder(business.id,folderName);
      await api.save({id:crypto.randomUUID(),folderId:folder.id,name,request:{url:base+'/'+route,method:'POST',headers:[['Content-Type','application/json']],body:'{}'},
        examples:['库存不足','成功'].map((label,i)=>({id:crypto.randomUUID(),name:label,query:'',body:JSON.stringify({reason:i?'ok':reason},null,2),contentType:'application/json'}))});
    }
    for(let i=1;i<=30;i++)await api.save({id:crypto.randomUUID(),name:'配送单 '+String(i).padStart(2,'0'),request:{url:base+'/delivery/'+i,method:'GET',body:'',headers:[]}});
  },'http://127.0.0.1:'+server.address().port);
  await page.getByRole('button',{name:'接口',exact:true}).click();
  const library=page.getByRole('complementary',{name:'已保存请求'}),search=library.getByRole('searchbox');
  const button=name=>library.getByRole('button',{name,exact:true});
  const tree=library.locator('.http-library-scroll'),body=page.getByRole('textbox',{name:'请求体',exact:true});
  const results=library.getByRole('list',{name:'搜索结果'});
  await button('POST 提交订单').click();await button('订单').click();
  const getExpansion=()=>tree.locator('[aria-expanded]').evaluateAll(nodes=>nodes.map(n=>[n.getAttribute('aria-label')??n.textContent,n.getAttribute('aria-expanded')]));
  const original=await getExpansion();
  const originalTop=await tree.evaluate(e=>(e.scrollTop=260,e.scrollTop));assert.ok(originalTop>100);
  await search.fill('库存不足');
  assert.equal(await results.getByRole('button').count(),2);
  for(const [folder,name,reason] of [['订单','提交订单','订单数量超过可售库存'],['仓储','锁定库存','可预留库存不足']]){
    const hit=results.getByTitle('业务接口 / '+folder+' / '+name+' / 库存不足',{exact:true});
    assert.ok((await hit.innerText()).includes('业务接口 / '+folder+' / '+name));
    await search.focus();await page.keyboard.press('Tab');
    if(!await hit.evaluate(el=>el===document.activeElement))await page.keyboard.press('Tab');
    assert.ok(await hit.evaluate(el=>el.matches(':focus-visible')));
    await page.keyboard.press('Enter');
    await page.getByRole('heading',{name:name+' / 库存不足'}).waitFor();
    assert.equal(JSON.parse(await body.inputValue()).reason,reason);assert.equal(await hit.getAttribute('aria-pressed'),'true');
  }
  const current=results.locator('button[aria-pressed=true]');
  async function verifyRow(){
    const paint=await current.evaluate(button=>[button,button.closest('li')].map(el=>{
      const s=getComputedStyle(el);
      return [s.outlineStyle,s.boxShadow,s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth];
    }));
    assert.deepEqual(paint,Array.from({length:2},()=>['none','none','0px','0px','0px','0px']));
  }
  await verifyRow();
  await library.screenshot({path:path.join(shots,'keyboard.png'),animations:'disabled'});
  await search.click();await current.click();await page.mouse.move(5,8);
  await verifyRow();
  assert.equal(await current.getAttribute('aria-pressed'),'true');
  await page.locator('.http-page').screenshot({path:path.join(shots,'matches.png'),animations:'disabled'});
  await search.fill('库存');assert.equal(await results.locator('button.http-item').count(),3);
  assert.equal(await results.locator('button.http-example-hit').count(),2);
  await search.fill('不存在的示例');await library.getByText('没有匹配结果').waitFor();
  await search.fill('/DELIVERY/30');assert.equal(await results.locator('button.http-item').count(),1);
  await search.fill('');assert.deepEqual(await getExpansion(),original);assert.equal(await tree.evaluate(e=>e.scrollTop),originalTop);
  assert.equal(JSON.parse(await body.inputValue()).reason,'可预留库存不足');
  assert.equal(requests,0);
  console.log(JSON.stringify({exampleMatches:2,restoredScrollTop:originalTop,folderAndRequestExpansionRestored:true,requests}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
