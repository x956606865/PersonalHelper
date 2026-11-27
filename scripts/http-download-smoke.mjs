import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createReadStream} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-download-'));
const shots=path.resolve('docs/plans/assets/http-download');
const fixture=path.join(temp,'fixture.zip'),destination=path.join(temp,'QA 报表.zip'),targetBytes=8*1024*1024;
const sha=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
const qaHits=[],localHits=[];
const secret='test-qa-download';
let app,partialResponse;
const qa=createServer((req,res)=>{
  qaHits.push({url:req.url,authorized:req.headers.authorization==='Bearer '+secret});
  if(!qaHits.at(-1).authorized){res.writeHead(401);res.end();return;}
  res.writeHead(200,{'Content-Type':'application/zip','Content-Length':targetBytes});
  if(req.url==='/partial.zip'){
    partialResponse=res;
    res.write(Buffer.alloc(65536,0xa5));return;
  }
  createReadStream(fixture).pipe(res);
});
const local=createServer((req,res)=>{localHits.push(req.url);res.writeHead(404);res.end();});
async function listen(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;
}
try{
  const [qaUrl,localUrl]=await Promise.all([listen(qa),listen(local)]);await mkdir(shots,{recursive:true});
  // One stored member and a fixed timestamp make a valid, reproducible ZIP exactly 8 MiB long.
  execFileSync('python3',['-c',`
import sys, zipfile
name = "report.bin"
size = 8 * 1024 * 1024 - (30 + 46 + 22 + 2 * len(name))
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    archive.writestr(zipfile.ZipInfo(name), (bytes(range(256)) * ((size + 255) // 256))[:size])
`,fixture]);
  assert.equal((await stat(fixture)).size,targetBytes);
  const expectedHash=await sha(fixture);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog'),env=page.getByLabel('当前环境'),url=page.getByLabel('请求 URL');
  const response=page.getByRole('region',{name:'响应'});
  async function environment(name,base,token){
    await newEnvironment(page);await dialog.getByLabel('环境名称').fill(name);await dialog.getByLabel('变量值 1').fill(base);
    await dialog.getByLabel('变量值 2').fill(token);await saveAndSelectEnvironment(page);await dialog.waitFor({state:'hidden'});
  }
  await button('接口').click();await environment('本机',localUrl,'unused-local');await environment('QA',qaUrl,secret);
  await button('导入').click();await dialog.getByLabel('导入内容').fill("curl '{{baseUrl}}/report.zip?kind=weekly' -H 'Authorization: Bearer {{token}}'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  const history=()=>page.evaluate(()=>window.reiPanel.http.history({page:0}));
  await chooseDestination(app,undefined,'report.zip');await button('发送并下载').click();await button('发送并下载').waitFor();
  assert.deepEqual([qaHits.length,localHits.length],[0,0]);assert.equal((await history()).items.length,0);
  await response.getByText('发送请求后在这里查看响应。',{exact:true}).waitFor();
  await page.screenshot({path:path.join(shots,'cancel-before-send.png')});
  await chooseDestination(app,destination,'report.zip');await button('发送并下载').click();
  await response.getByText('已保存 QA 报表.zip',{exact:true}).waitFor();
  await response.getByText('200 OK',{exact:true}).waitFor();
  assert.equal((await stat(destination)).size,targetBytes);const actualHash=await sha(destination);assert.equal(actualHash,expectedHash);
  execFileSync('/usr/bin/unzip',['-tq',destination]);
  assert.deepEqual(qaHits,[{url:'/report.zip?kind=weekly',authorized:true}]);assert.deepEqual(localHits,[]);
  const logs=await history();assert.equal(logs.items.length,1);assert.equal(logs.items[0].status,200);
  await page.screenshot({path:path.join(shots,'saved.png')});
  // A separate interrupted transfer must preserve an existing file and leave no staging file.
  const existing=path.join(temp,'existing.zip');await writeFile(existing,'original content');
  await url.fill('{{baseUrl}}/partial.zip');await chooseDestination(app,existing,'partial.zip');
  await button('发送并下载').click();await response.getByText('正在接收响应…',{exact:true}).waitFor();
  const closed=once(partialResponse,'close',{signal:AbortSignal.timeout(10000)});
  await button('取消请求').click();await response.getByText('已取消',{exact:true}).waitFor();await closed;
  assert.equal(await readFile(existing,'utf8'),'original content');
  assert.ok(!(await readdir(temp)).some(name=>name.startsWith('.reipanel-')));
  assert.deepEqual(qaHits.map(hit=>hit.url),['/report.zip?kind=weekly','/partial.zip']);
  console.log(JSON.stringify({requestsAfterPickerCancel:0,completedQaRequests:1,localRequests:localHits.length,
    bytes:targetBytes,fixtureSha256:expectedHash,downloadSha256:actualHash,interruptedFilePreserved:true}));
}finally{
  try{await app?.close();}finally{
    for(const server of [qa,local]){server.closeAllConnections();server.close();}
    await rm(temp,{recursive:true,force:true});
  }
}
