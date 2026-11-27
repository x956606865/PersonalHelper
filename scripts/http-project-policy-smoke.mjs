import {openProjectDefaults,saveSettingsAndClose} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const profile=await mkdtemp(path.join(tmpdir(),'rei-project-policy-'));
const screenshots=path.resolve('docs/plans/assets/http-project-policy');
const other=randomUUID(),hits=[];
const server=createServer((req,res)=>{
  hits.push({url:req.url,headers:req.headersDistinct});
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.end('收到请求 '+hits.length);
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
async function launch(){
  const executablePath=path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel');
  app=await _electron.launch({executablePath,args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
async function settings(name,folder){
  if(folder){await button('管理文件夹 '+folder).click();await page.getByRole('menuitem',{name,exact:true}).click();}
  else await openProjectDefaults(page,name);
  await dialog().waitFor();
}
async function save(){
  await saveSettingsAndClose(page);
}
async function screenshot(area,name){
  await page.mouse.move(1,1);
  await page.locator('.toast:visible').last().waitFor({state:'hidden'});
  const coversEditor=await area.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.http-tabs button:disabled')).every(button=>{
      const b=button.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2;
      return x<rect.left || x>=rect.right || y<rect.top || y>=rect.bottom || el.contains(document.elementFromPoint(x,y));
    });
  });
  assert.ok(coversEditor,'dialog must cover underlying request tabs');
  await area.screenshot({path:path.join(screenshots,name+'.png'),animations:'disabled'});
}
async function open(name,env='QA'){
  await button('GET '+name).click();
  if(env)await page.getByLabel('当前环境',{exact:true}).selectOption({label:env});
}
async function send(url,auth,language,client,key){
  const count=hits.length+1;
  await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('收到请求 '+count,{exact:true}).waitFor();
  assert.equal(hits.length,count);
  const hit=hits.at(-1);
  assert.equal(hit.url,url);
  for(const [name,expected] of Object.entries({authorization:auth,'accept-language':language,'x-client':client,'x-shop-key':key})){
    if(name==='accept-language' && language===undefined)continue; // Electron can supply its own default.
    assert.deepEqual(hit.headers[name]??[],expected?[expected]:[],name+' on '+url);
  }
}
try{
  await mkdir(screenshots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  await launch();
  await page.evaluate(async({base,other})=>{
    const api=window.reiPanel.http;
    await window.reiPanel.projects.create({id:other,name:'独立项目',category:'software'});
    const parent=await api.createFolder(null,'业务'),child=await api.createFolder(parent.id,'订单');
    for(const env of ['本机','QA'])await api.saveEnvironment({id:crypto.randomUUID(),name:env,variables:[
      {key:'authValue',value:env==='QA'?'qa-test-credential':'local-test-credential',secret:false},
      {key:'shopKey',value:'shop-test-credential',secret:true}]});
    for(const [name,route,folderId] of [['普通接口','/root'],['查订单','/orders',child.id],['登录','/login',child.id],['父接口','/parent',parent.id]]){
      await api.save({id:crypto.randomUUID(),name,folderId,request:{method:'GET',url:base+route,headers:[],body:''}});
    }
    await window.reiPanel.httpForProject(other).save({id:crypto.randomUUID(),name:'普通接口',request:{method:'GET',url:base+'/other',headers:[],body:''}});
  },{base,other});
  await button('接口').click();
  await settings('公共请求头');
  await dialog().getByLabel('公共请求头名称 1').fill('X-Client');
  await dialog().getByLabel('公共请求头值 1').fill('workbench');
  await button('添加公共请求头').click();
  await dialog().getByLabel('公共请求头名称 2').fill('Accept-Language');
  await dialog().getByLabel('公共请求头值 2').fill('en-US');
  await save();
  await settings('设置鉴权');
  await dialog().getByLabel('鉴权方式').selectOption('bearer');
  await dialog().getByLabel('环境变量名').fill('authValue');
  await screenshot(dialog(),'project-auth');
  await save();
  await settings('公共请求头','业务 / 订单');
  await button('覆盖 Accept-Language').click();
  await dialog().getByLabel('公共请求头名称 1').fill('accept-language');
  await dialog().getByLabel('公共请求头值 1').fill('zh-CN');
  await screenshot(dialog(),'order-headers');
  await save();
  await open('登录');
  await button('鉴权').click();
  await page.getByLabel('鉴权方式').selectOption('none');
  await button('保存请求').click();await save();
  assert.equal(hits.length,0);
  await app.close();app=undefined;await launch();await button('接口').click();
  const bearer='Bearer qa-test-credential';
  await open('普通接口','本机');
  await button('鉴权').click();
  await page.getByText('项目 · Bearer Token · {{authValue}}',{exact:true}).waitFor();
  await send('/root','Bearer local-test-credential','en-US','workbench');
  await open('查订单');
  await send('/orders',bearer,'zh-CN','workbench');
  await open('登录');
  await send('/login',null,'zh-CN','workbench');
  await settings('设置鉴权','业务');
  await dialog().getByLabel('鉴权方式').selectOption('apiKey');
  await dialog().getByLabel('请求头名称').fill('X-Shop-Key');
  await dialog().getByLabel('环境变量名').fill('shopKey');await save();
  await settings('公共请求头','业务');
  await button('停用 X-Client').click();await save();
  await open('查订单');
  await send('/orders',null,'zh-CN',null,'shop-test-credential');
  await button('请求头').click();await button('覆盖 X-Client').click();
  await page.getByLabel('请求头值 1',{exact:true}).fill('order-ui');
  await send('/orders',null,'zh-CN','order-ui','shop-test-credential');
  await button('恢复继承 X-Client').click();
  await open('登录');await send('/login',null,'zh-CN',null);
  await settings('公共请求头','业务');
  await button('恢复继承 X-Client').click();await save();
  await open('父接口');await send('/parent',null,'en-US','workbench','shop-test-credential');
  await settings('设置鉴权','业务');
  await dialog().getByLabel('鉴权方式').selectOption('inherit');await save();
  await send('/parent',bearer,'en-US','workbench');
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.testPolicyCurl=text;};});
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).waitFor();
  const curl=await app.evaluate(()=>globalThis.testPolicyCurl);
  assert.match(curl,/AUTHVALUE/);assert.match(curl,/X-Client: workbench/i);assert.ok(!curl.includes('qa-test-credential'));
  const file=path.join(profile,'orders.json');await chooseDestination(app,file,'订单.postman_collection.json');
  await button('管理文件夹 业务 / 订单').click();
  await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 2 条 HTTP 请求',{exact:true}).waitFor();
  const json=await readFile(file,'utf8'),collection=JSON.parse(json);
  assert.ok(!json.includes('qa-test-credential'));
  assert.equal(collection.auth.bearer[0].value,'{{authValue}}');
  const login=collection.item[0].item[0].item.find(item=>item.name==='登录');
  assert.equal(login.request.auth.type,'noauth');
  assert.ok(login.request.header.some(row=>row.key.toLowerCase()==='accept-language' && row.value==='zh-CN'));
  await page.getByLabel('接口所属项目').selectOption(other);
  await open('普通接口',null);
  await send('/other',null,undefined,null);
  assert.equal(hits.length,9);
  console.log('PASS: 9 explicit sends, project/folder/request headers and auth, opt-out, restart, two environments, project isolation, cURL and Postman export.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
