import {newEnvironment,saveAndSelectEnvironment} from './http-environment-controls.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-redirect-'));
const shots=path.resolve('docs/plans/assets/http-redirect');
const fixture=path.join(root,'fixture.zip'),download=path.join(root,'报表.zip');
const hash=data=>createHash('sha256').update(data).digest('hex');
const token='test-qa-only',qaHits=[],fileHits=[];
let app,filesUrl,zip;
const files=createServer((req,res)=>{
  fileHits.push({url:req.url,auth:req.headers.authorization});
  res.writeHead(200,{'Content-Type':'application/zip'});res.end(zip);
});
const qa=createServer(async(req,res)=>{
  const chunks=[];
  for await(const part of req)chunks.push(part);
  qaHits.push({url:req.url,method:req.method,body:Buffer.concat(chunks).toString(),auth:req.headers.authorization,cookie:req.headers.cookie});
  if(req.url==='/export'){
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401);res.end();return;}
    res.writeHead(302,{Location:filesUrl+'/report.zip'});
  }else if(req.url==='/submit'){
    res.writeHead(307,{Location:'continue','Set-Cookie':'step=1; Path=/'});
  }else if(req.url==='/continue'){
    res.writeHead(303,{Location:'done'});
  }else if(req.url==='/loop')res.writeHead(302,{Location:'/loop'});
  else res.writeHead(200);
  res.end();
});
async function listen(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
try{
  await mkdir(shots,{recursive:true});
  execFileSync('python3',['-c',`import sys, zipfile
with zipfile.ZipFile(sys.argv[1],"w") as archive:
    archive.writestr(zipfile.ZipInfo("report.bin"),bytes(range(256))*32768)`,fixture]);
  zip=await readFile(fixture);
  const qaUrl=await listen(qa);filesUrl=await listen(files);
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog');
  const follow=page.getByRole('checkbox',{name:'跟随重定向'});
  const response=page.getByRole('region',{name:'响应'});
  const trace=response.getByRole('list',{name:'重定向链'});
  await button('接口').click();
  await newEnvironment(page);
  await dialog.getByLabel('环境名称').fill('QA');
  await dialog.getByLabel('变量值 1').fill(qaUrl);
  await dialog.getByLabel('变量值 2').fill(token);
  await saveAndSelectEnvironment(page);
  await button('导入').click();
  await dialog.getByLabel('导入内容').fill("curl '{{baseUrl}}/export' -H 'Authorization: Bearer {{token}}'");
  await button('填入请求').click();
  await button('请求设置').click();assert.equal(await follow.isChecked(),false);await page.keyboard.press('Escape');
  await button('发送').click();
  await response.getByText('302 Found',{exact:true}).waitFor();
  await response.getByText(filesUrl+'/report.zip',{exact:true}).waitFor();
  assert.equal(qaHits.length,1);assert.equal(fileHits.length,0);
  await page.screenshot({path:path.join(shots,'manual.png')});

  await button('请求设置').click();await follow.check();await page.keyboard.press('Escape');
  await button('保存请求').click();await dialog.getByLabel('请求名称').fill('QA 报表');await dialog.getByRole('button',{name:'保存',exact:true}).click();
  const saved=await page.evaluate(()=>window.reiPanel.http.list());
  assert.equal(saved.find(r=>r.name==='QA 报表').request.followRedirects,true);
  await chooseDestination(app,download,'export');
  await button('发送并下载').click();
  await response.getByText('已保存 报表.zip',{exact:true}).waitFor();
  const rows=trace.getByRole('listitem');
  assert.deepEqual(await rows.locator('b').allTextContents(),['302','200']);
  assert.deepEqual(await rows.locator('code').allTextContents(),[qaUrl+'/export',filesUrl+'/report.zip']);
  assert.equal(qaHits.length,2);assert.ok(qaHits.every(hit=>hit.auth==='Bearer '+token));
  assert.deepEqual(fileHits,[{url:'/report.zip',auth:undefined}]);
  const written=await readFile(download);
  assert.equal(written.length,zip.length);assert.equal(hash(written),hash(zip));
  execFileSync('unzip',['-tq',download]);
  await page.screenshot({path:path.join(shots,'followed.png')});

  await button('导入').click();
  await dialog.getByLabel('导入内容').fill("curl -L '{{baseUrl}}/submit' -d 'kind=weekly' -H 'Authorization: Bearer {{token}}'");
  await button('填入请求').click();await button('请求设置').click();assert.equal(await follow.isChecked(),true);await page.keyboard.press('Escape');
  await button('发送').click();await trace.getByText('303',{exact:true}).waitFor();
  assert.deepEqual(await rows.locator('b').allTextContents(),['307','303','200']);
  assert.deepEqual(qaHits.slice(2).map(({url,method,body})=>[url,method,body]),[
    ['/submit','POST','kind=weekly'],['/continue','POST','kind=weekly'],['/done','GET','']]);
  assert.ok(qaHits.slice(3).every(hit=>hit.cookie==='step=1' && hit.auth==='Bearer '+token));
  assert.equal(fileHits.length,1);
  const history=await page.evaluate(()=>window.reiPanel.http.history({page:0}));
  assert.equal(history.items.length,3);
  await page.getByLabel('请求 URL').fill(qaUrl+'/loop');
  await button('发送').click();
  await response.getByText('已停止跟随，重定向超过 20 次。',{exact:true}).waitFor();
  assert.equal(await rows.count(),21);
  assert.equal(qaHits.filter(hit=>hit.url==='/loop').length,21);
  console.log(JSON.stringify({manualFileRequests:0,downloadFileRequests:fileHits.length,downloadAuthorized:!!fileHits[0].auth,
    downloadedBytes:written.length,sha256:hash(written),sameOriginChain:[307,303,200]}));
}finally{
  try{await app?.close();}finally{
    for(const server of [qa,files]){server.closeAllConnections();server.close();}
    await rm(root,{recursive:true,force:true});
  }
}
