import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-rss-'));
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/rss-reader');
let edition=1,offline=false,app,page;
const hits=[];
const entries=[
  ['ops-4','本周发布｜订阅服务上线','2026-11-27','这周我们整理了订阅服务的上线清单。','从订阅列表检查最新公告，再打开原文查看完整发布记录。'],
  ['ops-3','维护窗口调整至周五晚间','2026-11-26','本次维护窗口将在晚间开始。','维护期间已有订阅仍可离线阅读。'],
  ['ops-2','数据库备份校验完成','2026-11-24','例行备份已完成恢复验证。','下一次演练将加入只读副本。']
];
const item=([id,title,date,p1,p2])=>`<item><guid isPermaLink="false">${id}</guid><title>${title}</title><atom:link xmlns:atom="http://www.w3.org/2005/Atom" rel="self" href="/ops"/><link>/posts/${id}</link><pubDate>${new Date(date+'T09:00:00Z').toUTCString()}</pubDate><description><![CDATA[<p>${p1}</p><p>${p2}</p><script>NEVER_RENDER</script>]]></description></item>`;
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(offline){res.writeHead(503).end();return;}
  res.setHeader('Content-Type','application/xml; charset=utf-8');
  if(req.url==='/encoding'){res.setHeader('Content-Type','application/xml; charset=not-supported');res.end('<rss/>');return;}
  if(req.url==='/ops')res.end('<rss version="2.0"><channel><title>运维周报</title>'+(edition===1?entries.slice(1):[entries[0],[...entries[1].slice(0,4),'维护时间已更新，请以最新公告为准。']]).map(item).join('')+'</channel></rss>');
  else if(req.url==='/atom')res.end('<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/notes/"><title>开发札记</title><entry><id>a1</id><title>给订阅源加上稳定标识</title><updated>2026-11-25T09:00:00Z</updated><link rel="alternate" href="feed-ids"/><content src="full"/><summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>条目的 ID 保持稳定。</p><p>刷新时保留已读状态。</p><style>HIDDEN_STYLE</style></div></summary></entry></feed>');
  else res.end('<html><body>Not a feed</body></html>');
});
const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const itemButton=title=>page.locator('button.rss-item').filter({hasText:title});
const listButton=name=>page.locator('button.rss-source').filter({has:page.getByText(name,{exact:true})});
const error=()=>page.getByRole('alert');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(7000);
  await (await app.browserWindow(page)).evaluate(win=>win.setContentSize(1120,760));
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  await button('RSS').click();
}
async function add(url){
  await button('添加订阅').click();await dialog().getByLabel('订阅地址').fill(url);await button('订阅',dialog()).click();
}
async function count(n){await page.waitForFunction(expected=>document.querySelectorAll('.rss-item').length===expected,n);}
try{
  await mkdir(shots,{recursive:true});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  await launch();
  await add(origin+'/encoding');await error().getByText(/不支持的字符编码/).waitFor();await button('取消',dialog()).click();
  await add(origin+'/invalid');await error().getByText('请输入 RSS 或 Atom 订阅地址。',{exact:false}).waitFor();await button('取消',dialog()).click();
  await add(origin+'/ops');await count(2);
  await itemButton(entries[1][1]).click();await page.getByRole('heading',{name:entries[1][1]}).waitFor();
  assert.ok(await button('打开原文').isVisible());
  assert.ok((await page.locator('.rss-body').innerText()).includes(entries[1][4]));
  assert.ok(!(await page.locator('.rss-body').innerText()).includes('NEVER_RENDER'));
  await button('文章列表').click();await add(origin+'/ops');await dialog().waitFor({state:'hidden'});await count(2);
  assert.equal(hits.filter(h=>h==='/ops').length,1);
  edition=2;await button('刷新').click();await count(3);assert.equal(await itemButton(entries[1][1]).getAttribute('data-read'),'true');
  await itemButton(entries[1][1]).click();await page.locator('.rss-body').getByText(/以最新公告为准/).waitFor();
  await button('文章列表').click();assert.equal(await itemButton(entries[2][1]).count(),1);
  await add(origin+'/atom');await count(1);await listButton('全部文章').click();await count(4);
  assert.deepEqual(await page.locator('.rss-item-title').allTextContents(),[entries[0][1],entries[1][1],'给订阅源加上稳定标识',entries[2][1]]);
  await page.locator('.rss-page').screenshot({path:path.join(shots,'list.png')});
  await itemButton('给订阅源加上稳定标识').click();await page.locator('.rss-body').getByText(/条目的 ID/).waitFor();
  assert.match(await page.locator('.rss-body').textContent(),/^条目的 ID 保持稳定。\n+刷新时保留已读状态。$/);
  await page.locator('.rss-page').screenshot({path:path.join(shots,'atom-summary.png')});
  await app.evaluate(({shell})=>{shell.openExternal=async url=>{globalThis.testOriginal=url;};});
  await button('打开原文').click();assert.equal(await app.evaluate(()=>globalThis.testOriginal),origin+'/notes/feed-ids');
  await button('标为未读').click();await button('标为已读').waitFor();
  await button('文章列表').click();await button('未读').click();await count(3);
  offline=true;await listButton('运维周报').click();await button('刷新').click();await error().getByText(/503/).waitFor();
  await app.close();app=undefined;const before=hits.length;await launch();await count(4);
  assert.equal(await itemButton(entries[1][1]).getAttribute('data-read'),'true');
  await itemButton(entries[0][1]).click();await page.locator('.rss-body').getByText(new RegExp(entries[0][3])).waitFor();
  await page.locator('.rss-page').screenshot({path:path.join(shots,'article.png')});
  assert.equal(hits.length,before);
  await listButton('开发札记').click();await button('移除订阅').click();await button('取消',dialog()).click();await count(1);
  await itemButton('给订阅源加上稳定标识').click();
  await page.evaluate(async()=>{
    const api=window.reiPanel.rss;
    const {feeds}=await api.list(null,false,60);
    await api.remove(feeds.find(feed=>feed.title==='开发札记').id);
  });
  await count(3);assert.equal(await listButton('全部文章').getAttribute('aria-pressed'),'true');
  assert.equal(await listButton('开发札记').count(),0);
  console.log('PASS: RSS and Atom, duplicate add, refresh merge, unread filter, original URL, offline restart, invalid source, failed refresh and removal.');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
