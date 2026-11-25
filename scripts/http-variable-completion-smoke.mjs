import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-completion-'));
const shots=path.resolve('docs/plans/assets/http-variable-completion');
const servers=[],hits=[[],[]],bases=[],projects=[randomUUID(),randomUUID()];
const qa=randomUUID(),dev=randomUUID();
let app;
try{
  await mkdir(shots,{recursive:true});
  for(const rows of hits){
    const server=createServer(async(req,res)=>{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      rows.push({url:req.url,key:req.headers['x-order-key'],warehouse:req.headers['x-warehouse'],body:Buffer.concat(chunks).toString()});
      res.end('ok');
    });
    servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
    bases.push('http://127.0.0.1:'+server.address().port);
  }
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(8000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async({projects,bases,qa,dev})=>{
    for(const [i,id] of projects.entries()){
      const made=await window.reiPanel.projects.create({id,name:['商城','仓储'][i],category:'software'});
      if(!made.ok)throw Error(made.error.message);
      const http=window.reiPanel.httpForProject(id);
      const variables=[
        {key:'baseUrl',value:bases[i],secret:false},
        {key:i?'warehouseId':'orderId',value:i?'WH-42':'SO-73',secret:false},
        {key:'orderKey',value:'credential-fixture-'+i,secret:false},
        {key:'marked',value:'marked-fixture-'+i,secret:true},
        {key:'accessToken',value:'token-fixture-'+i,secret:false},
        {key:'disabled',value:'disabled-fixture',secret:false,enabled:false},
      ];
      await http.saveEnvironment({id:qa,name:'QA',variables});
      await http.saveEnvironment({id:dev,name:'开发',variables:[{key:'devOnly',value:'local',secret:false}]});
      await http.save({id:crypto.randomUUID(),name:'查详情',auth:{kind:'apiKey',header:'X-Order-Key',variable:'orderKey'},
        request:{method:'POST',url:'{{baseUrl}}/orders',body:'{}',headers:[['Content-Type','application/json']]}});
    }
  },{projects,bases,qa,dev});
  const button=name=>page.getByRole('button',{name,exact:true});
  const scope=()=>page.locator('main.http-page:visible');
  const input=name=>scope().getByLabel(name,{exact:true});
  const list=()=>scope().getByRole('listbox',{name:'环境变量'});
  async function shot(name){await page.mouse.move(10,20);await scope().screenshot({path:path.join(shots,name+'.png')});}
  await button('接口').click();
  async function openProject(id){
    await input('接口所属项目').selectOption(id);
    await button('POST 查详情').click();
    await input('当前环境').selectOption(qa);
  }
  await openProject(projects[0]);
  const url=input('请求 URL'),body=input('请求体');
  await url.fill('{{baseUrl}}/orders?key={{ord');await list().waitFor();
  assert.deepEqual(await list().getByRole('option').allTextContents(),['orderIdSO-73','orderKey']);
  await url.press('ArrowDown');await url.press('ArrowUp');
  assert.match(await list().getByRole('option',{selected:true}).innerText(),/orderId/);
  await url.press('ArrowDown');await shot('commerce-url');
  await url.press('Escape');
  assert.equal(await url.inputValue(),'{{baseUrl}}/orders?key={{ord');
  assert.equal(await url.evaluate(el=>el.selectionStart),'{{baseUrl}}/orders?key={{ord'.length);
  assert.equal(await list().count(),0);
  await url.press('e');await url.press('ArrowDown');await url.press('Tab');
  assert.equal(await url.inputValue(),'{{baseUrl}}/orders?key={{orderKey}}');
  assert.equal(await url.evaluate(el=>document.activeElement===el && el.selectionStart===el.value.length),true);
  await input('当前环境').selectOption(dev);
  await url.fill('{{');await list().waitFor();
  assert.deepEqual(await list().getByRole('option').allTextContents(),['devOnlylocal','$guid发送时生成 UUID','$timestamp发送时取 Unix 时间戳（秒）']);
  await input('当前环境').selectOption(qa);
  await openProject(projects[1]);
  await url.fill('{{');await list().waitFor();
  assert.deepEqual(await list().locator('code').allTextContents(),['baseUrl','warehouseId','orderKey','marked','accessToken','$guid','$timestamp']);
  assert.doesNotMatch(await list().innerHTML(),/fixture|SO-73|orderId/);
  await list().getByRole('option',{name:/baseUrl/}).click();await url.press('End');await url.pressSequentially('/orders');
  await button('请求头').click();await button('添加请求头').click();
  await input('请求头名称 2').fill('X-Warehouse');
  const header=input('请求头值 2');
  await header.fill('{{war');await header.press('Tab');
  assert.equal(await header.inputValue(),'{{warehouseId}}');
  await button('请求体').click();
  await body.fill('{"id":"", "keep":"中文"}');
  await body.evaluate(el=>el.setSelectionRange(7,7));
  await body.pressSequentially('{{wa');await shot('warehouse-json');
  await body.press('Tab');
  assert.equal(await body.inputValue(),'{"id":"{{warehouseId}}", "keep":"中文"}');
  assert.equal(await body.evaluate(el=>el.selectionStart),'{"id":"{{warehouseId}}'.length);
  // Replace an existing token with the caret inside its name, preserving the rest of the JSON.
  await body.evaluate(el=>el.setSelectionRange(10,10));await body.press('a');await body.press('Tab');
  assert.equal(await body.inputValue(),'{"id":"{{warehouseId}}", "keep":"中文"}');
  await button('新建 WebSocket').click();
  const socket=input('WebSocket 地址');
  await socket.fill('ws://localhost/{{war');await socket.press('Tab');
  assert.equal(await socket.inputValue(),'ws://localhost/{{warehouseId}}');
  await button('新建请求').click();
  await input('请求方法').selectOption('POST');await button('请求体').click();
  const format=scope().locator('.http-body-type select');
  await format.selectOption('text/plain');
  await body.fill('正文 {{war');await body.press('Tab');assert.equal(await body.inputValue(),'正文 {{warehouseId}}');
  await format.selectOption('application/x-www-form-urlencoded');await button('添加表单字段').click();
  await input('表单字段名称 1').fill('id');
  const formValue=input('表单字段值 1');
  await formValue.fill('{{war');await formValue.press('Tab');assert.equal(await formValue.inputValue(),'{{warehouseId}}');
  await format.selectOption('multipart/form-data');await button('文本字段').click();
  const part=input('文本值 1');await part.fill('{{war');await part.press('Tab');assert.equal(await part.inputValue(),'{{warehouseId}}');
  await scope().getByRole('tab',{name:'查详情',exact:true}).click();
  assert.deepEqual(hits.map(rows=>rows.length),[0,0]);
  await button('发送').click();await scope().getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[[],[{url:'/orders',key:'credential-fixture-1',warehouse:'WH-42',body:'{"id":"WH-42", "keep":"中文"}'}]]);
  console.log('PASS: scoped candidates, safe previews, URL/header/JSON insertion, keyboard and mouse, caret and escape; commerce 0, warehouse 1.');
}finally{
  if(app)await app.close();
  for(const server of servers){server.closeAllConnections();server.close();}
  await rm(root,{recursive:true,force:true});
}
