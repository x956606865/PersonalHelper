import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-review-request-'));
const shots=path.resolve('docs/plans/assets/review-part2/request');
const envId=randomUUID(),sid='tenant/'+randomUUID(),manual='Custom '+randomUUID(),gateway=randomUUID();
const publicUrl='https://dev.api.example.com/dev/v1';
const hits=[];
let upgrades=0,app,page;
const server=createServer((req,res)=>{
  hits.push({url:req.url,auth:req.headersDistinct.authorization??[],tenant:req.headersDistinct['x-tenant-key']??[]});
  res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end('收到请求 '+hits.length);
});
server.on('upgrade',(_req,socket)=>{upgrades++;socket.destroy();});
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const dialog=()=>page.getByRole('dialog');
const area=()=>page.locator('main.http-page:visible');
async function shot(name,section){
  await page.mouse.move(4,4);await section.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
}
async function open(name){await button('GET '+name).click();await field('当前环境').selectOption(envId);}
async function send(){
  const index=hits.length;
  await button('发送').click();
  await page.getByRole('region',{name:'响应',exact:true}).getByText('收到请求 '+(index+1),{exact:true}).waitFor();
  assert.equal(hits.length,index+1);
  return hits[index];
}

try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  await (await app.browserWindow(page)).evaluate(win=>win.setContentSize(1296,880));
  await app.evaluate(({clipboard})=>{clipboard.writeText=value=>{globalThis.fidelityCurl=value;};});
  await page.evaluate(async({origin,envId,manual,gateway,publicUrl,sid})=>{
    const api=window.reiPanel.http;
    await api.saveEnvironment({id:envId,name:'QA',variables:[
      {key:'baseUrl',value:publicUrl,secret:false},
      {key:'token',value:'dev',secret:true},
      {key:'link',value:'https://dev.api.example.com/login?access_token=dev',secret:false},
      {key:'endpoint',value:origin,secret:false},
      {key:'customer',value:'仓库 A/B',secret:false},
      {key:'tenant',value:sid,secret:true},
      {key:'gateway',value:gateway,secret:true},
      {key:'manual',value:manual,secret:true},
      {key:'parent',value:'unused-parent',secret:true},
      {key:'up',value:'..',secret:false},
      {key:'apiKey',value:'v1',secret:true},
      {key:'hostToken',value:'Abcd1234',secret:true},
      {key:'privateHost',value:'https://%41bCd1234.example.test',secret:false},
      {key:'hostKey',value:'Qa49Z',secret:true},
      {key:'shortHost',value:'https://Qa49Z.example.test',secret:false},
      {key:'privatePath',value:'https://dev.example.test/%41bcd1234',secret:false},
      {key:'privateQuery',value:'https://dev.example.test/?value=%64ev',secret:false},
      {key:'privateUser',value:'https://user:pw@dev.example.test/',secret:false},
      {key:'pin',value:'a7f',secret:true},
      {key:'shortPath',value:'https://dev.example.test/reset/%617f',secret:false},
      {key:'shortTicket',value:'https://dev.example.test/lookup?ticket=%617f',secret:false},
    ]});
    const folder=await api.createFolder(null,'联调');
    const request=(name,route,auth,headers,pathParams)=>api.save({id:crypto.randomUUID(),name,folderId:folder.id,auth,
      request:{method:'GET',body:'',url:'{{endpoint}}'+route,headers,pathParams}});
    const authorization=[['Authorization','{{manual}}']];
    await request('网关鉴权','/users/{customer}/{tenant}/{trace}?trace={{$guid}}',{kind:'apiKey',header:'X-Tenant-Key',variable:'gateway'},
      authorization,[['customer','{{customer}}'],['tenant','{{tenant}}'],['trace','{{$guid}}']]);
    await request('查询签名','/query',{kind:'queryApiKey',param:'k',variable:'gateway'},authorization);
    await request('手写凭据','/manual',{kind:'none'},authorization);
    await request('匿名访问','/public',{kind:'none'},[]);
    await api.saveProjectPolicy({auth:{kind:'bearer',variable:'parent'}});
    await api.save({id:crypto.randomUUID(),kind:'websocket',name:'事件订阅',
      request:{url:origin.replace('http:','ws:')+'/rooms/{roomId}',format:'text',body:''}});
  },{origin,envId,manual,gateway,publicUrl,sid});
  await button('接口').click();await open('网关鉴权');
  await button('预览请求').click();
  const preview=dialog(),address=await preview.locator('.http-preview-target code').innerText();
  assert.ok(address.includes('/users/'+encodeURIComponent('仓库 A/B')+'/••••/'));
  assert.ok(!address.includes(encodeURIComponent(sid)));
  assert.match(await preview.getByRole('table',{name:'请求头'}).innerText(),/Authorization\s+••••/);
  assert.match(await preview.innerText(),/X-Tenant-Key\s+\{\{gateway\}\}/);
  await shot('request-preview',preview);await button('返回编辑').click();
  const param=field('路径参数 customer');
  await param.fill('{{unconfigured}}');await page.getByText('缺少变量：unconfigured',{exact:true}).waitFor();
  assert.ok(await button('发送').isDisabled());await param.fill('{{up}}');
  await page.getByText('路径参数不能形成单独的 . 或 .. 路径段。',{exact:true}).waitFor();
  assert.ok(await button('发送').isDisabled());await param.fill('{{customer}}');
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).first().waitFor();
  const command=await app.evaluate(()=>globalThis.fidelityCurl);
  assert.match(command,/TENANT:url/);assert.match(command,/Authorization: /);assert.match(command,/X-Tenant-Key: /i);
  for(const secret of [manual,sid,gateway])assert.ok(!command.includes(secret));
  assert.equal(hits.length,0);
  const first=await send();
  await promisify(execFile)('/bin/zsh',['-fc',command],{env:{...process.env,GATEWAY:gateway,MANUAL:manual,TENANT:sid}});
  assert.equal(hits.length,2);
  for(const item of [first,hits[1]]){
    const parsed=new URL(item.url,origin),trace=parsed.searchParams.get('trace');
    assert.match(trace,/^[\da-f]{8}-[\da-f-]{27}$/i);
    const parts=parsed.pathname.split('/');
    assert.equal(parts.length,5);
    assert.deepEqual(parts.map(decodeURIComponent),['','users','仓库 A/B',sid,trace]);
    assert.deepEqual(item.auth,[manual]);assert.deepEqual(item.tenant,[gateway]);
  }
  await open('查询签名');const query=await send();assert.deepEqual(query.auth,[manual]);
  assert.deepEqual([...new URL(query.url,origin).searchParams],[['k',gateway]]);
  await open('手写凭据');assert.deepEqual((await send()).auth,[manual]);
  await open('匿名访问');assert.deepEqual((await send()).auth,[]);
  const collectionFile=path.join(root,'联调.postman_collection.json');
  await chooseDestination(app,collectionFile,path.basename(collectionFile));await button('管理文件夹 联调').click();
  await page.getByRole('menuitem',{name:'导出 Postman Collection v2.1…'}).click();
  await page.getByText('已导出 4 条 HTTP 请求',{exact:true}).waitFor();
  const raw=await readFile(collectionFile,'utf8'),items=JSON.parse(raw).item[0].item;
  for(const name of ['网关鉴权','查询签名','手写凭据']){
    const request=items.find(row=>row.name===name).request;
    assert.deepEqual(request.header.filter(h=>h.key==='Authorization').map(h=>h.value),['{{manual}}']);
  }
  assert.equal(items.find(row=>row.name==='匿名访问').request.header.length,0);
  for(const value of [manual,gateway,sid])assert.ok(!raw.includes(value));

  const environmentFile=path.join(root,'QA.postman_environment.json');
  await chooseDestination(app,environmentFile,path.basename(environmentFile));await field('当前环境').selectOption('export');
  await page.getByText('已导出环境「QA」，凭据值已留空',{exact:true}).waitFor();
  const exported=JSON.parse(await readFile(environmentFile,'utf8'));
  assert.deepEqual(exported.values.slice(0,3).map(v=>[v.key,v.value,v.type]),[
    ['baseUrl',publicUrl,'default'],['token','','secret'],['link','','secret']]);
  for(const key of ['privateHost','shortHost','privatePath','privateQuery','privateUser','shortPath','shortTicket']){
    const item=exported.values.find(v=>v.key===key);
    assert.equal(item.value,'');assert.equal(item.type,'secret');
  }
  // Import a foreign document containing a populated token and credential-bearing link.
  exported.values=exported.values.slice(0,3);
  exported.values[1].value='dev';Object.assign(exported.values[2],{value:publicUrl+'/login?access_token=dev',type:'default'});
  exported.values.push({key:'apiKey',value:'v1',type:'secret',enabled:true});
  await field('当前环境').selectOption('import');await field('Postman 环境文件').setInputFiles({
    name:'foreign.postman_environment.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(exported))});
  assert.equal(await field('变量值 1').inputValue(),publicUrl);assert.ok(!await field('保密 1').isChecked());
  for(const i of [2,3]){assert.equal(await field('变量值 '+i).inputValue(),'');assert.ok(await field('保密 '+i).isChecked());}
  await page.getByText('已导出环境「QA」，凭据值已留空',{exact:true}).waitFor({state:'hidden'});
  await shot('environment-import',dialog());
  await button('导入环境').click();await dialog().waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(async()=>{
    const imported=(await window.reiPanel.http.listEnvironments()).find(e=>e.name==='QA (2)');
    return imported.variables.slice(0,3).map(v=>v.value);
  }),[publicUrl,'','']);
  await button('WS 事件订阅').click();await field('当前环境').selectOption(envId);
  await page.getByText('请在 WebSocket 地址中将 {roomId} 替换为实际值或 {{环境变量}}。',{exact:true}).waitFor();
  assert.ok(await button('连接').isDisabled());assert.equal(upgrades,0);
  await shot('websocket-path',area().locator('.http-ws'));
  assert.equal(hits.length,5);assert.equal(upgrades,0);
  console.log('PASS: 4 editor sends and 1 copied cURL, manual and inherited auth, masked headers, path escaping and dynamic values, missing/dot/WS paths blocked, portable collection and environment verified.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
