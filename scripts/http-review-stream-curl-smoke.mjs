import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {WebSocketServer} from 'ws';

const profile=await mkdtemp(path.join(tmpdir(),'rei-review-stream-'));
const shots=path.resolve('docs/plans/assets/review-part2/stream');
const server=new WebSocketServer({host:'127.0.0.1',port:0});
let app;
try{
  await once(server,'listening');await mkdir(shots,{recursive:true});
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  // Capture the packaged copy action without replacing the user's pasteboard.
  await app.evaluate(({clipboard})=>{clipboard.writeText=async text=>{globalThis.fixtureCurl=text;};});
  const page=await app.firstWindow();
  page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();
  const url=page.getByLabel('请求 URL');
  const endpoint='http://127.0.0.1:'+server.address().port+'/events';
  await url.fill(endpoint);
  async function copy(notice){
    await button('复制为 cURL').click();
    await page.getByText(notice,{exact:true}).waitFor();
    return app.evaluate(()=>globalThis.fixtureCurl);
  }
  assert.doesNotMatch(await copy('已复制 cURL'),/--variable|--follow/);
  await url.fill(endpoint+'?api_key=test-only');
  assert.match(await copy('已复制 cURL，需要 cURL 8.3.0 或更高版本，运行前请设置 API_KEY'),/--variable/);
  await page.getByLabel('请求方法').selectOption('PATCH');
  await button('请求设置').click();await page.getByRole('checkbox',{name:'跟随重定向'}).check();
  await page.keyboard.press('Escape');
  await page.getByText('已复制 cURL，需要 cURL 8.3.0 或更高版本，运行前请设置 API_KEY',{exact:true}).waitFor({state:'hidden'});
  const cmd=await copy('已复制 cURL，需要 cURL 8.16.0 或更高版本，运行前请设置 API_KEY');
  assert.ok(cmd.includes('--follow') && cmd.includes('--variable') && !cmd.includes('test-only'));
  await page.screenshot({path:path.join(shots,'curl-version.png')});
  await button('新建 WebSocket').click();
  await page.getByLabel('WebSocket 地址').fill('ws://127.0.0.1:'+server.address().port);
  const connection=once(server,'connection');
  await button('连接').click();const [peer]=await connection;
  await page.getByText('已连接',{exact:true}).waitFor();
  const rows=page.getByRole('table',{name:'WebSocket 消息记录'}).locator('tbody tr');
  for(let i=1;i<=1011;i++)peer.send('部署事件 '+i);
  await page.getByText('已省略 11 条 · 最近 1000 条',{exact:true}).waitFor();
  assert.equal(await rows.first().locator('td').last().innerText(),'部署事件 12');
  assert.equal(await rows.last().locator('td').last().innerText(),'部署事件 1011');
  await page.locator('.toast').first().waitFor({state:'hidden'});
  await page.locator('section.http-stream').screenshot({path:path.join(shots,'retention.png')});
  // Exactly 16 such entries occupy 1 MiB; all older lines should be gone.
  for(let i=1;i<=17;i++)peer.send(('record '+i+' ').padEnd(65536,'x'));
  await page.getByText('已省略 1012 条 · 最近 16 条',{exact:true}).waitFor();
  assert.ok((await rows.first().locator('td').last().innerText()).startsWith('record 2 '));
  const large='出'.repeat(21845)+'😀'+'z'.repeat(1000);
  const delivered=once(peer,'message');
  await page.getByLabel('消息正文').fill(large);await button('发送消息').click();
  assert.equal((await delivered)[0].toString(),large);
  await page.locator('.http-ws-preview-size').waitFor();
  const preview=await rows.last().locator('td').last().evaluate(td=>td.lastChild.textContent);
  assert.equal(preview,'出'.repeat(21845));
  assert.ok((await rows.last().innerText()).includes('发送'));
  await button('断开').click();await page.getByText('已断开',{exact:true}).waitFor();
  assert.equal(await rows.count(),16);
  console.log('PASS: cURL notices for plain, 8.3.0 and 8.16.0 commands; WebSocket count and byte retention, UTF-8 preview and full outgoing payload.');
}finally{
  try{await app?.close();}finally{
    for(const peer of server.clients)peer.terminate();
    server.close();await rm(profile,{recursive:true,force:true});
  }
}
