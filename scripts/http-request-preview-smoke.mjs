import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-request-preview-'));
const shots=path.resolve('docs/plans/assets/http-request-preview');
const local=[],qa=[],servers=[];
const credentials={local:'local-preview-test',qa:'qa-secret/+ example',login:'login-test-literal'};
let app,page;
async function listen(hits){
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    hits.push({method:req.method,url:req.url,headers:req.headersDistinct,body});
    res.setHeader('Set-Cookie','previewSid=cookie-test-secret; Path=/; HttpOnly');
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.end('已接收订单');
  });
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog',{name:'请求预览',exact:true});
async function open(name,environment='QA'){
  await button(name).click();
  await page.getByLabel('当前环境',{exact:true}).selectOption({label:environment});
}
async function preview(){
  await button('预览请求').click();
  await dialog().waitFor();
  await dialog().getByText('正在检查环境 Cookie…').waitFor({state:'hidden'});
  assert.equal(await dialog().getByText('无法读取当前环境的 Cookie').count(),0);
  for(const value of [...Object.values(credentials),'cookie-test-secret']){
    const html=await dialog().innerHTML();
    assert.ok(!html.includes(value) && !html.includes(encodeURIComponent(value)),'unexpected credential in preview DOM');
  }
}
const close=()=>button('返回编辑').click();
async function rows(name){
  return dialog().getByRole('table',{name,exact:true}).locator('tbody tr').evaluateAll(
    trs=>trs.map(tr=>Array.from(tr.cells,c=>c.textContent)));
}
async function shot(name){
  await page.mouse.move(0,0);await dialog().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
try{
  await mkdir(shots,{recursive:true});
  const urls=[await listen(local),await listen(qa)];
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const window=await app.browserWindow(page);await window.evaluate(win=>win.setContentSize(1420,980));
  await page.evaluate(async({urls,credentials})=>{
    const api=window.reiPanel.http;
    for(const [i,name] of ['本机','QA'].entries())await api.saveEnvironment({id:crypto.randomUUID(),name,variables:[
      {key:'origin',value:urls[i],secret:false},{key:'account',value:i?credentials.qa:credentials.local,secret:false},
      {key:'region',value:i?'华东':'本机',secret:false}]});
    await api.saveProjectPolicy({auth:{kind:'bearer',variable:'account'}});
    await api.saveProjectPolicy({headers:[['X-Client','workbench'],['Accept-Language','en-US']]});
    await api.saveProjectQuery([{pair:['page','1'],enabled:true},{pair:['omit','ignored'],enabled:true}]);
    const folder=await api.createFolder(null,'订单');
    await api.updateFolder(folder.id,{headers:[['accept-language','zh-CN']]});
    await api.updateFolder(folder.id,{query:[{pair:['omit','ignored'],enabled:false}]});
    for(const [name,route,auth] of [['查订单','/orders/{id}?tag=paid&tag=sent'],['登录','/login',{kind:'none'}],
      ['查询鉴权','/key?limit=3',{kind:'queryApiKey',param:'access',variable:'account'}],
      ['取授权','/oauth',{kind:'oauth2',tokenUrl:'{{origin}}/token',clientIdVariable:'region',clientSecretVariable:'account',scope:''}]]){
      await api.save({id:crypto.randomUUID(),name,folderId:folder.id,auth,request:{method:'POST',url:'{{origin}}'+route+'#draft',
        pathParams:[['id','42']],headers:[['Content-Type','application/json']],
        body:name==='登录'?JSON.stringify({password:credentials.login}):'{"region":"{{region}}"}'}});
    }
    await api.save({id:crypto.randomUUID(),name:'表单草稿',request:{method:'POST',url:'{{origin}}/draft?trace={{$guid}}',headers:[['Content-Type','application/x-www-form-urlencoded']],
      body:'tag=first&password=login-test-literal&tag=last'}});
    await api.save({id:crypto.randomUUID(),name:'上传草稿',request:{method:'POST',url:'{{origin}}/upload',body:'',headers:[],
      multipart:[{kind:'text',name:'region',value:'{{region}}'},{kind:'text',name:'password',value:credentials.login},{kind:'text',name:'omitted-part',value:'off',disabled:true}]}});
  },{urls,credentials});
  await button('接口').click();
  await open('POST 查订单','本机');await preview();
  assert.match(await dialog().innerText(),new RegExp('127.0.0.1:'+new URL(urls[0]).port));await close();
  await open('POST 查订单');await preview();
  const address=urls[1]+'/orders/42?tag=paid&tag=sent&page=1';
  assert.equal(await dialog().locator('.http-preview-target code').innerText(),address);
  assert.deepEqual(await rows('查询参数'),[['tag','paid','接口'],['tag','sent','接口'],['page','1','项目']]);
  assert.deepEqual(await rows('请求头'),[['Content-Type','application/json','接口'],['accept-language','zh-CN','订单'],
    ['X-Client','workbench','项目'],['Authorization','Bearer {{account}}','项目']]);
  assert.equal(await dialog().locator('pre').innerText(),'{"region":"华东"}');
  await shot('orders');await close();
  await open('POST 登录');await preview();
  assert.match(await dialog().locator('.http-preview-auth').innerText(),/无需鉴权/);
  assert.ok(!(await rows('请求头')).some(([key])=>key==='Authorization'));
  assert.equal(await dialog().locator('pre').innerText(),'{"password":"••••"}');
  await shot('login');await page.keyboard.press('Escape');
  await open('POST 查询鉴权');await preview();
  assert.ok((await rows('查询参数')).some(r=>r.join('|')==='access|{{account}}|接口'));await close();
  await open('POST 取授权');await preview();
  assert.ok((await rows('请求头')).some(r=>r[0]==='Authorization' && r[1].includes('发送时获取')));await close();
  await open('POST 表单草稿');
  await page.getByLabel('请求 URL').fill('{{origin}}/unsaved?trace={{$guid}}');
  await preview();
  assert.equal(await dialog().locator('.http-preview-target code').innerText(),urls[1]+'/unsaved?trace={{$guid}}&page=1&omit=ignored');
  assert.equal(await dialog().locator('pre').innerText(),'tag=first&password=••••&tag=last');
  await dialog().getByText('动态变量在发送时生成。').waitFor();await close();
  assert.equal(await page.getByLabel('请求 URL').inputValue(),'{{origin}}/unsaved?trace={{$guid}}');
  await open('POST 上传草稿');await preview();
  assert.deepEqual(await dialog().locator('dl dd').allTextContents(),['华东','••••']);
  assert.ok(!(await dialog().innerText()).includes('omitted-part'));await close();
  assert.equal(qa.length,0);assert.equal(local.length,0);
  assert.equal(await page.evaluate(async()=>(await window.reiPanel.http.history({page:0})).items.length),0);
  await open('POST 查订单');await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('已接收订单',{exact:true}).waitFor();
  assert.equal(qa.length,1);
  assert.equal(qa[0].method,'POST');assert.equal(qa[0].url,address.slice(urls[1].length));
  assert.deepEqual(qa[0].headers.authorization,['Bearer '+credentials.qa]);
  assert.deepEqual(qa[0].headers['accept-language'],['zh-CN']);assert.deepEqual(qa[0].headers['x-client'],['workbench']);
  assert.equal(qa[0].body,'{"region":"华东"}');
  await button('实际请求').click();
  const actual=page.getByRole('region',{name:'实际请求快照'});
  await actual.getByText(address,{exact:true}).waitFor();
  await actual.locator('summary').click();
  for(const value of ['workbench','zh-CN','Bearer ••••','{"region":"华东"}'])await actual.getByText(value,{exact:true}).waitFor();
  await preview();assert.ok((await rows('请求头')).some(row=>row.join('|')==='Cookie|••••|环境 Cookie'));
  await close();
  assert.equal(local.length,0);assert.equal(qa.length,1);
  console.log('PASS: project and folder provenance, duplicate query order, auth opt-out, body masking, OAuth and query key, cookie preview. QA 1, local 0.');
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
