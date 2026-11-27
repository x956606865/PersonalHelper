import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-api-tree-'));
const shots=path.resolve('docs/plans/assets/http-request-tree-labels');
const requests=[
  ['GET','旧调用：按公司别名查询关联订单',0],
  ['PATCH','精确匹配公司名后更新订单的显示名称',1],
  ['DELETE','按公司和国家筛选并删除已停用的关联记录',2],
];
const emailRequests=[
  ['POST','添加猜测的email列表 Spec Ver',0],
  ['POST','猜测被删除了email的人',1],
  ['POST','通过新增的联系人添加猜测的email列表',1],
  ['POST','insertGuessEmails',0],
];
let app;
try{
  await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow(),win=await app.browserWindow(page);
  await page.emulateMedia({reducedMotion:'reduce'});
  await win.evaluate(w=>w.setContentSize(1480,860));
  await page.evaluate(async({rows,emailRows})=>{
    const api=window.reiPanel.http;
    const makeExamples=count=>Array.from({length:count},(_,i)=>({
      id:crypto.randomUUID(),name:i===0?'成功':'异常 '+i,query:'',body:'',contentType:'application/json',
    }));
    const emailFolder=await api.createFolder(null,'emailGuessTask');
    for(const [method,name,count] of emailRows){
      await api.save({id:crypto.randomUUID(),folderId:emailFolder.id,name,
        request:{method,url:'https://example.invalid/emails',headers:[],body:''},examples:makeExamples(count)});
    }
    await api.save({id:crypto.randomUUID(),folderId:emailFolder.id,name:'实时邮箱状态推送',kind:'websocket',
      request:{url:'wss://example.invalid/emails/ws',format:'json',body:'',headers:[]}});
    const top=await api.createFolder(null,'业务接口'),middle=await api.createFolder(top.id,'订单服务'),leaf=await api.createFolder(middle.id,'兼容性与筛选');
    for(const [method,name,count] of rows){
      await api.save({id:crypto.randomUUID(),folderId:leaf.id,name,
        request:{method,url:'https://example.invalid/orders',headers:[],body:''},examples:makeExamples(count)});
    }
  },{rows:requests,emailRows:emailRequests});

  await page.getByRole('button',{name:'接口',exact:true}).click();
  const library=page.locator('.http-library');
  await library.waitFor();

  const assertSiblingAlignment=async names=>{
    const coords=[];
    for(const name of names){
      const row=library.locator('button.http-item').filter({hasText:name});
      await row.waitFor();
      const box=await row.evaluate(el=>{
        const itemRect=el.getBoundingClientRect();
        const methodRect=el.querySelector('.http-method').getBoundingClientRect();
        const titleRect=el.querySelector('.http-library-title').getBoundingClientRect();
        const rowStyle=getComputedStyle(el.closest('.http-library-row'));
        return {
          name:el.getAttribute('title'),
          itemX:Math.round(itemRect.x*10)/10,
          methodX:Math.round(methodRect.x*10)/10,
          titleX:Math.round(titleRect.x*10)/10,
          borderLeft:rowStyle.borderLeftWidth,
          borderRight:rowStyle.borderRightWidth,
          shadow:rowStyle.boxShadow,
        };
      });
      assert.equal(box.borderLeft,'0px');
      assert.equal(box.borderRight,'0px');
      assert.equal(box.shadow,'none');
      coords.push(box);
    }
    const base=coords[0];
    for(const item of coords.slice(1)){
      assert.ok(Math.abs(item.itemX-base.itemX)<=0.5,`itemX mismatch: ${JSON.stringify({base,item})}`);
      assert.ok(Math.abs(item.methodX-base.methodX)<=0.5,`methodX mismatch: ${JSON.stringify({base,item})}`);
      assert.ok(Math.abs(item.titleX-base.titleX)<=0.5,`titleX mismatch: ${JSON.stringify({base,item})}`);
    }
  };

  for(const width of [1480,1190]){
    await win.evaluate((w,width)=>w.setContentSize(width,860),width);
    await page.locator('.http-page[data-compact=false]').waitFor();
    await library.waitFor();
    for(const [method,name] of requests){
      const row=library.locator('button.http-item').filter({hasText:name});await row.waitFor();
      const layout=await row.evaluate(el=>{
        const method=el.querySelector('.http-method'),title=el.querySelector('.http-library-title');
        const range=document.createRange();range.selectNodeContents(method);
        return {method:method.textContent,lines:range.getClientRects().length,title:title.textContent,
          clipped:title.scrollWidth>title.clientWidth+1||title.scrollHeight>title.clientHeight+1};
      });
      assert.deepEqual(layout,{method,lines:1,title:name,clipped:false});
    }
    await assertSiblingAlignment(requests.map(([,name])=>name));
    await assertSiblingAlignment([...emailRequests.map(([,name])=>name),'实时邮箱状态推送']);
    await page.mouse.move(3,3);
    await library.screenshot({path:path.join(shots,'tree-'+width+'.png'),animations:'disabled'});
  }

  // Expand one sibling's examples and click a leaf request's leading spacer to verify both alignment and clickability.
  await win.evaluate(w=>w.setContentSize(1480,860));
  await library.getByRole('button',{name:'展开示例 · 猜测被删除了email的人',exact:true}).click();
  await assertSiblingAlignment([...emailRequests.map(([,name])=>name),'实时邮箱状态推送']);
  const specRow=library.locator('.http-library-row').filter({hasText:'添加猜测的email列表 Spec Ver'});
  await specRow.locator('.http-example-spacer').click();
  await page.getByRole('heading',{name:'添加猜测的email列表 Spec Ver',exact:true}).waitFor();
  await page.mouse.move(3,3);
  await library.screenshot({path:path.join(shots,'sibling-alignment.png'),animations:'disabled'});

  await page.locator('button.http-item').filter({hasText:requests[2][1]}).click();
  await page.getByRole('heading',{name:requests[2][1],exact:true}).waitFor();
  console.log('PASS: sibling requests with and without examples align identically; nested GET, PATCH and DELETE fit and open.');
}finally{try{await app?.close();}finally{await rm(profile,{recursive:true,force:true});}}
