import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-api-tree-'));
const shots=path.resolve('docs/plans/assets/http-request-tree-labels');
const requests=[
  ['GET','旧调用：按公司别名查询关联订单'],
  ['PATCH','精确匹配公司名后更新订单的显示名称'],
  ['DELETE','按公司和国家筛选并删除已停用的关联记录'],
];
let app;
try{
  await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow(),win=await app.browserWindow(page);
  await win.evaluate(w=>w.setContentSize(1480,860));
  await page.evaluate(async rows=>{
    const api=window.reiPanel.http;
    const top=await api.createFolder(null,'业务接口'),middle=await api.createFolder(top.id,'订单服务'),leaf=await api.createFolder(middle.id,'兼容性与筛选');
    for(const [method,name] of rows)await api.save({id:crypto.randomUUID(),folderId:leaf.id,name,request:{method,url:'https://example.invalid/orders',headers:[],body:''},
      examples:[{id:crypto.randomUUID(),name:'成功',query:'',body:'',contentType:'application/json'}]});
  },requests);
  await page.getByRole('button',{name:'接口',exact:true}).click();
  for(const width of [1480,1190]){
    await win.evaluate((w,width)=>w.setContentSize(width,860),width);
    const library=page.locator('.http-library');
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
    await page.mouse.move(3,3);
    await library.screenshot({path:path.join(shots,'tree-'+width+'.png'),animations:'disabled'});
  }
  await page.locator('button.http-item').filter({hasText:requests[2][1]}).click();
  await page.getByRole('heading',{name:requests[2][1],exact:true}).waitFor();
  console.log('PASS: nested GET, PATCH and DELETE stay on one line; full request names fit and open.');
}finally{try{await app?.close();}finally{await rm(profile,{recursive:true,force:true});}}
