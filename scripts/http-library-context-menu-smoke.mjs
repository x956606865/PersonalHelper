import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-context-menu-'));
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/http-library-context-menu');
const executablePath=path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel');
let app;
try{
  await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath,args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async()=>{
    const api=window.reiPanel.http;
    for(const name of ['订单','库存']){
      const folder=await api.createFolder(null,name);
      await api.save({id:crypto.randomUUID(),folderId:folder.id,name:'查详情',
        request:{method:'GET',url:'/details',headers:[],body:''},
        examples:[{id:crypto.randomUUID(),name:'成功',query:'',body:'',contentType:'text/plain'}]});
    }
  });
  await page.getByRole('button',{name:'接口',exact:true}).click();
  const tree=page.getByRole('complementary',{name:'已保存请求'});
  const button=name=>tree.getByRole('button',{name,exact:true});
  const menu=page.getByRole('menu');
  const dialog=page.getByRole('dialog');
  const stock=button('库存');
  const group=stock.locator('xpath=ancestor::li[1]');
  async function compare(target,more){
    await more.click();
    await menu.waitFor();
    const actions=await menu.getByRole('menuitem').allTextContents();
    await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
    const box=await target.boundingBox();
    await target.click({button:'right',position:{x:10,y:6}});
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),actions);
    const rect=await menu.boundingBox();
    const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    const x=Math.min(box.x+10,viewport.width-rect.width-4),y=Math.min(box.y+6,viewport.height-rect.height-4);
    const styles=await menu.evaluate(el=>[el.getAttribute('style'),el.getAttribute('data-at-pointer'),getComputedStyle(el).left,getComputedStyle(el).top,innerWidth,innerHeight]);
    assert.ok(Math.abs(rect.x-x)<3 && Math.abs(rect.y-y)<3,'menu placement '+JSON.stringify({rect,box,x,y,styles}));
  }
  await compare(stock,button('管理文件夹 库存'));
  assert.equal(await stock.getAttribute('aria-expanded'),'true');
  await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
  const request=group.getByRole('button',{name:'GET 查详情',exact:true});
  const more=button('管理请求 查详情（库存）');
  await compare(request,more);
  assert.equal(await request.getAttribute('aria-pressed'),'false');
  await page.screenshot({path:path.join(shots,'request.png'),clip:{x:0,y:0,width:650,height:650}});
  await menu.getByRole('menuitem',{name:'重命名',exact:true}).click();
  await dialog.getByLabel('请求名称').fill('查库存详情');
  await dialog.getByRole('button',{name:'保存',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await group.getByRole('button',{name:'GET 查库存详情'}).waitFor();
  assert.equal(await button('GET 查详情').count(),1);
  await group.getByRole('button',{name:'展开示例 · 查库存详情'}).click();
  await compare(group.getByRole('button',{name:'成功',exact:true}),group.getByRole('button',{name:'示例操作 成功'}));
  await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
  await group.getByRole('button',{name:'示例操作 成功'}).click();
  assert.equal(await menu.getAttribute('data-at-pointer'),null);
  await tree.getByRole('searchbox').click();await menu.waitFor({state:'hidden'});
  await tree.getByRole('searchbox').fill('成功');
  const match=tree.getByRole('button',{name:/成功.*库存/}).first();
  const matchRow=match.locator('xpath=ancestor::li[1]');
  await compare(match,matchRow.getByRole('button',{name:'示例操作 成功'}));
  await page.screenshot({path:path.join(shots,'search-example.png'),clip:{x:0,y:0,width:650,height:580}});
  await page.keyboard.press('Escape');
  await match.dispatchEvent('contextmenu',{button:2,buttons:2});
  await tree.getByRole('searchbox').click();
  assert.equal(await menu.count(),0);
  console.log('PASS: right-click and ellipsis actions match for folders, requests and examples; right-click preserves expansion and selection; only the targeted request renamed.');
}finally{
  try{await app?.close();}finally{await rm(profile,{recursive:true,force:true});}
}
