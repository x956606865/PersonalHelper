import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-html-'));
const shots=path.resolve('docs/plans/assets/http-html-preview');
const hits=[];
let app,source;
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(req.url==='/orders'){
    res.writeHead(200,{'Content-Type':'text/html; charset=UTF-8'});res.end(source);
  }else if(req.url==='/client.js'){
    res.writeHead(200,{'Content-Type':'text/javascript'});res.end('document.title="客户端资源已加载"');
  }else res.writeHead(204).end();
});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  source=`<!doctype html>
<html lang="zh-CN">
<head>
  <title>订单服务</title>
  <style>
    body { margin: 32px; color: #302a30; font: 15px/1.6 system-ui; }
    h1 { font-size: 26px; margin: 8px 0; }
    p { margin: 0 0 16px; }
  </style>
</head>
<body>
  <main>
    <img src="${origin}/logo.png" alt="订单服务">
    <h1 style="color: #793650">登录已过期</h1>
    <p>请重新登录后查看订单。</p>
  </main>
  <script src="${origin}/client.js"></script>
</body>
</html>`;
  await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();await page.getByLabel('请求 URL').fill(origin+'/orders');
  assert.deepEqual(hits,[]);await button('发送').click();
  const response=page.getByRole('region',{name:'响应',exact:true});
  const frame=response.frameLocator('iframe[title="HTML 响应预览"]');
  const title=frame.getByRole('heading',{name:'登录已过期',exact:true});
  await title.waitFor();await response.getByText('200 OK',{exact:true}).waitFor();
  assert.equal(await button('预览').getAttribute('aria-pressed'),'true');
  assert.match(await frame.locator('main').innerText(),/订单服务/);
  assert.equal(await title.evaluate(el=>getComputedStyle(el).fontSize),'26px');
  assert.equal(await title.evaluate(el=>getComputedStyle(el).color),'rgb(121, 54, 80)');
  assert.equal(await response.locator('iframe').getAttribute('sandbox'),'');
  await page.mouse.move(4,15);await response.screenshot({path:path.join(shots,'preview.png')});
  for(let i=0;i<2;i++){
    await button('原文').click();assert.equal(await response.getByLabel('响应原文').textContent(),source);
    if(!i)await response.screenshot({path:path.join(shots,'source.png')});
    await button('预览').click();await title.waitFor();await frame.getByText('请重新登录后查看订单。',{exact:true}).waitFor();
  }
  await button('响应头').click();await button('正文').click();await title.waitFor();
  assert.equal(await frame.locator('script').count(),0);assert.equal(await frame.locator('img[src]').count(),0);
  await app.close();app=undefined;assert.deepEqual(hits,['/orders']);
  console.log(JSON.stringify({business:1,image:0,script:0,rawMatches:true,embeddedStyles:true,inlineStyles:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
