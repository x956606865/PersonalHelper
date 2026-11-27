import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-curl-'));
const shots=path.resolve('docs/plans/assets/http-copy-curl');
const token=randomUUID(),qaHits=[],localHits=[];
const body=JSON.stringify({note:"发布 O'Reilly 的版本",literal:'$HOME',lines:'第一行\n第二行'},null,2)+'\n';
function endpoint(hits){
  return createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const authorized=req.headers.authorization==='Bearer '+token;
    hits.push({method:req.method,url:req.url,type:req.headers['content-type'],authorized,body:Buffer.concat(chunks)});
    res.writeHead(authorized?200:401,{'content-type':'text/plain; charset=utf-8'});
    res.end(authorized?'QA 接收成功\n':'Unauthorized\n');
  });
}
const qa=endpoint(qaHits),local=endpoint(localHits);
async function listen(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;
}
let app,page,command;
try{
  await mkdir(shots,{recursive:true});await writeFile(path.join(temp,'.zshrc'),'HISTFILE=/dev/null\n');
  const [qaUrl,localUrl]=await Promise.all([listen(qa),listen(local)]);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain'],
    env:{...process.env,ZDOTDIR:temp,REI_HTTP_TEST_CREDENTIAL:token}});
  page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog'),url=page.getByLabel('请求 URL'),env=page.getByLabel('当前环境');
  async function environment(name,address,credential){
    await newEnvironment(page);await dialog.getByLabel('环境名称').fill(name);await dialog.getByLabel('变量值 1').fill(address);
    await dialog.getByLabel('变量值 2').fill(credential);await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});
  }
  await button('接口').click();
  await environment('本机',localUrl,'unused-local');await url.fill('{{baseUrl}}/local');
  await button('新建请求').click();await environment('QA',qaUrl,token);
  await button('导入').click();
  await dialog.getByLabel('导入内容').fill("curl '{{baseUrl}}/old' -H 'Authorization: Bearer {{token}}' --json '{}'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  await button('保存请求').click();await dialog.getByLabel('请求名称').fill('发布检查');await button('保存').click();
  await dialog.waitFor({state:'hidden'});
  await url.fill('{{baseUrl}}/release?tag=beta&tag=stable');await page.getByRole('textbox',{name:'请求体',exact:true}).fill(body);
  await page.getByText('请求已保存',{exact:true}).waitFor({state:'hidden'});
  await page.getByRole('textbox',{name:'请求体',exact:true}).evaluate(el=>el.scrollTop=0);
  // Keep the previous pasteboard inside Electron. Never log its contents.
  await app.evaluate(async({clipboard,ClipboardItem})=>{
    globalThis.priorHttpClipboard=await Promise.all((await clipboard.read()).map(async item=>
      new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
  });
  await page.bringToFront();await button('复制为 cURL').click();
  await page.waitForFunction(()=>document.querySelector('.toast.error') || document.querySelector('.toast:last-child')?.textContent?.includes('cURL'));
  assert.equal(await page.locator('.toast.error').allTextContents().then(items=>items.join(' ')), '');
  await page.getByText('已复制 cURL，运行前请设置 API_TOKEN',{exact:true}).waitFor();
  command=await app.evaluate(({clipboard})=>clipboard.readText());
  assert.ok(command.includes('API_TOKEN') && !command.includes(token) && !command.includes('unused-local'));
  assert.ok(command.includes(qaUrl) && !command.includes(localUrl));
  assert.deepEqual([qaHits.length,localHits.length],[0,0]);
  await page.screenshot({path:path.join(shots,'copied.png')});
  await button('终端').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByLabel('命令编辑器');
  const setup='export API_TOKEN="$REI_HTTP_TEST_CREDENTIAL"';
  await editor.fill(setup);await editor.press('Enter');
  await pane.getByRole('group',{name:setup,exact:true}).getByLabel('退出 0').waitFor();
  await editor.focus();await page.keyboard.press('Meta+v');
  await page.waitForFunction(text=>document.activeElement?.value===text,command);
  assert.deepEqual([qaHits.length,localHits.length],[0,0]);
  await editor.press('Enter');
  await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(localHits.length,0);assert.equal(qaHits.length,1);
  assert.deepEqual(qaHits[0],{method:'POST',url:'/release?tag=beta&tag=stable',type:'application/json',authorized:true,body:Buffer.from(body)});
  await page.getByText('已复制 cURL，运行前请设置 API_TOKEN',{exact:true}).waitFor({state:'hidden'});
  await pane.locator('.xterm-rows').getByText('QA 接收成功',{exact:false}).first().waitFor();
  await page.screenshot({path:path.join(shots,'executed.png')});
  console.log(JSON.stringify({afterCopy:{local:0,qa:0},afterExecute:{local:0,qa:1},authorized:true,orderedTags:['beta','stable'],bodyBytes:Buffer.byteLength(body),clipboardContainsToken:false}));
}finally{
  if(app && command)await app.evaluate(async({clipboard},command)=>{
    if(await clipboard.readText()!==command)return;
    if(globalThis.priorHttpClipboard.length)await clipboard.write(globalThis.priorHttpClipboard);else clipboard.clear();
  },command).catch(()=>{});
  try{
    if(app && page && !page.isClosed()){
      const closed=app.waitForEvent('close',{timeout:20000});await app.evaluate(({app})=>app.quit()).catch(()=>{});
      await Promise.race([closed,page.getByRole('button',{name:'停止并退出',exact:true}).click().catch(()=>{})]);await closed;
    }else await app?.close();
  }finally{
    for(const server of [qa,local]){server.closeAllConnections();server.close();}
    await rm(temp,{recursive:true,force:true});
  }
}
