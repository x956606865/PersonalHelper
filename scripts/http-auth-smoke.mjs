import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-auth-'));
const shots=path.resolve('docs/plans/assets/http-auth');
const orderFolder=randomUUID(),envIds=[randomUUID(),randomUUID()];
const calls=[],servers=[];
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const kind=()=>page.getByLabel('鉴权方式');
const order=()=>page.getByRole('complementary').getByRole('button',{name:'GET 查订单',exact:true}).click();
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function shot(name){await page.mouse.move(15,20);await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function configure(folder,mode){
  await button('管理文件夹 '+folder).click();await page.getByRole('menuitem',{name:'设置鉴权'}).click();
  await dialog().getByLabel('鉴权方式').selectOption(mode);
}
async function send(expected){
  const n=calls.length;await button('发送').click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.http-summary strong')).some(el=>el.textContent==='200 OK'));
  assert.deepEqual(calls.slice(n),expected);
}
function call(host,path,auth=null,key=null){return {host,path,auth,key};}
try{
  await mkdir(shots,{recursive:true});
  const urls=[];
  for(const host of ['本机','QA']){
    const server=createServer((req,res)=>{
      const record=call(host,req.url,req.headers.authorization??null,req.headers['x-access-id']??null);
      calls.push(record);
      if(req.url==='/redirect'){res.writeHead(302,{location:urls[0]+'/landing'});res.end();return;}
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({host,resource:req.url,echo:record.key??record.auth??''}));
    });
    servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
    urls.push('http://127.0.0.1:'+server.address().port);
  }
  // Seed the previous schema to exercise upgrading an existing library.
  execFileSync('python3',['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("CREATE TABLE folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,parentId TEXT REFERENCES folders(id))")
    db.execute("INSERT INTO folders VALUES(?,?,NULL)",(sys.argv[2],"订单"))
`,path.join(profile,'http-folders.sqlite'),orderFolder]);
  await launch();
  await page.evaluate(async ({orderFolder,envIds,urls})=>{
    const http=window.reiPanel.http;
    const child=await http.createFolder(orderFolder,'明细');
    for(const [i,name] of ['本机','QA'].entries()){
      await http.saveEnvironment({id:envIds[i],name,variables:[
        {key:'baseUrl',value:urls[i],secret:false},{key:'token',value:'fixture-bearer-'+i,secret:true},
        {key:'client',value:'fixture-client-'+i,secret:false}]});
    }
    for(const [name,route] of [['查订单','/orders'],['健康检查','/health']]){
      await http.save({id:crypto.randomUUID(),folderId:child.id,name,
        request:{url:'{{baseUrl}}'+route,method:'GET',headers:[],body:''}});
    }
  },{orderFolder,envIds,urls});
  await button('接口').click();await order();
  await page.getByLabel('当前环境').selectOption(envIds[0]);
  await configure('订单','bearer');await shot('folder');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await button('鉴权').click();assert.equal(await kind().inputValue(),'inherit');
  await page.getByText('订单 · Bearer Token · {{token}}',{exact:true}).waitFor();
  assert.equal(calls.length,0);await send([call('本机','/orders','Bearer fixture-bearer-0')]);
  await page.getByLabel('当前环境').selectOption(envIds[1]);
  await send([call('QA','/orders','Bearer fixture-bearer-1')]);await shot('inherited');
  await page.getByRole('complementary').getByRole('button',{name:'GET 健康检查',exact:true}).click();
  await button('鉴权').click();await kind().selectOption('none');
  await button('保存请求').click();await button('保存').click();await dialog().waitFor({state:'hidden'});
  await app.close();app=undefined;await launch();await button('接口').click();
  await page.getByRole('complementary').getByRole('button',{name:'GET 健康检查',exact:true}).click();
  await button('鉴权').click();assert.equal(await kind().inputValue(),'none');
  assert.equal(calls.length,2);await send([call('QA','/health')]);
  await order();await button('鉴权').click();await page.getByText('订单 · Bearer Token · {{token}}',{exact:true}).waitFor();
  await configure('订单 / 明细','apiKey');await dialog().getByLabel('请求头名称').fill('X-Access-Id');
  await dialog().getByLabel('环境变量名').fill('client');await button('保存').click();await dialog().waitFor({state:'hidden'});
  await page.getByText('订单 / 明细 · API Key · {{client}}',{exact:true}).waitFor();
  await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.testAuthCurl=text;};});
  await button('复制为 cURL').click();await page.getByText(/已复制 cURL/).waitFor();
  const curl=await app.evaluate(()=>globalThis.testAuthCurl);assert.ok(curl.includes('X-Access-Id') && curl.includes('${CLIENT:') && !curl.includes('fixture-client'));
  await send([call('QA','/orders',null,'fixture-client-1')]);
  const detail=await page.evaluate(async()=>{
    const http=window.reiPanel.http;
    return http.historyDetail((await http.history({page:0})).items[0].id);
  });
  assert.ok(detail.body.includes('••••') && !detail.body.includes('fixture-client'));
  await page.getByLabel('请求 URL').fill('{{baseUrl}}/redirect');await button('请求设置').click();await page.getByLabel('跟随重定向').check();await page.keyboard.press('Escape');
  await send([call('QA','/redirect',null,'fixture-client-1'),call('本机','/landing')]);
  await kind().selectOption('bearer');await page.getByLabel('环境变量名').fill('missing');
  assert.ok(await button('发送').isDisabled());
  await page.getByLabel('环境变量名').fill('token');await page.getByLabel('请求 URL').fill('{{baseUrl}}/override');
  await send([call('QA','/override','Bearer fixture-bearer-1')]);
  assert.equal(calls.length,7);
  console.log('PASS: migrated folder; inherited LOCAL/QA Bearer; persisted no-auth; nested API Key; masked history and cURL; cross-origin redirect; per-request override. Total server hits: '+calls.length);
}finally{
  try{await app?.close();}finally{for(const server of servers){server.closeAllConnections();server.close();}await rm(profile,{recursive:true,force:true});}
}
