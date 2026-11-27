import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-review-paths-'));
const shots=path.resolve('docs/plans/assets/review-2026-11-27/http');
const secret='私钥 /'+randomUUID(),hits=[];
const server=createServer((req,res)=>{hits.push(req.url);res.end('OK');});
let app;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);
  await (await app.browserWindow(page)).evaluate(win=>win.setContentSize(1230,820));
  await app.evaluate(({clipboard})=>{clipboard.writeText=value=>{globalThis.copiedPathCommand=value;};});
  await page.evaluate(async({origin,secret})=>{
    const api=window.reiPanel.http,folder=await api.createFolder(null,'网关');
    await api.updateFolder(folder.id,{query:[{pair:['region','qa'],enabled:true}]});
    await api.saveEnvironment({id:crypto.randomUUID(),name:'QA',variables:[{key:'reset',value:secret,secret:true}]});
    await api.save({id:crypto.randomUUID(),folderId:folder.id,name:'凭据验证',request:{method:'GET',headers:[],body:'',
      url:origin+'/reset/{token}/{apiKey}/{password}',pathParams:[['token','v1-{{reset}}'],['apiKey','{{$guid}}'],['password','private-key-{{$timestamp}}']]}});
  },{origin,secret});
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();await button('GET 凭据验证').click();
  await page.getByLabel('当前环境').selectOption({label:'QA'});
  await button('复制为 cURL').click();
  await page.getByText(/已复制 cURL.*运行前请设置 RESET/).waitFor();
  const command=await app.evaluate(()=>globalThis.copiedPathCommand);
  assert.ok(!command.includes(secret));assert.ok(!command.includes('private-key'));assert.ok(command.includes('uuidgen'));assert.deepEqual(hits,[]);
  await page.locator('main.http-page').screenshot({path:path.join(shots,'curl-path.png')});
  await promisify(execFile)('/bin/zsh',['-fc',command],{env:{...process.env,RESET:secret,PASSWORD_PREFIX:'private-key-'}});
  assert.equal(hits.length,1);
  const received=new URL(hits[0],origin),parts=received.pathname.split('/').map(decodeURIComponent);
  assert.equal(parts[2],'v1-'+secret);assert.match(parts[3],/^[\da-f]{8}-[\da-f-]{27}$/i);
  assert.match(parts[4],/^private-key-\d+$/);
  assert.equal(received.searchParams.get('region'),'qa');
  const rowNames=page.getByLabel(/^参数名称 \d+$/);
  await button('查询参数').click();await button('添加参数').click();
  await button('管理文件夹 网关').click();await page.getByRole('menuitem',{name:'删除文件夹…'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'删除文件夹',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.deepEqual(await rowNames.evaluateAll(els=>els.map(el=>el.value)),['region']);
  async function importOpenApi(version){
    const spec={openapi:'3.0.3',info:{title:'订单接口',version:'1.0'},servers:[{url:origin+'/'+version}],paths:{'/orders':{get:{summary:'订单列表',operationId:'orders',responses:{200:{description:'OK'}}}}}};
    await button('导入请求').click();
    const file=path.join(root,'orders.json');await writeFile(file,JSON.stringify(spec));
    await page.getByLabel('接口文件').setInputFiles(file);
    await button('导入 1 条请求').click();await page.getByRole('dialog').waitFor({state:'hidden'});
  }
  await importOpenApi('v1');
  await button('GET 订单列表').click();await button('查询参数').click();
  await button('添加参数').click();
  await importOpenApi('v2');
  await page.waitForFunction(()=>document.querySelector('[aria-label="请求 URL"]').value.endsWith('/v2/orders'));
  assert.equal(await rowNames.count(),0);
  assert.equal(hits.length,1);
  console.log('PASS · sensitive path, dynamic UUID, one HTTP hit, folder detachment and OpenAPI reimport');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
}
