import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-rss-'));
const opmlPath=path.join(profile,'exported.opml');
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/rss-reader');
let edition=1,jsonEdition=1,offline=false,seenOpsIfNoneMatch='',app,page;
const hits=[];
// Valid 1x1 coral PNG
const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
const entries=[
  ['ops-4','本周发布｜订阅服务上线','2026-11-27','这周我们整理了订阅服务的上线清单。','从订阅列表检查最新公告，再打开原文查看完整发布记录。'],
  ['ops-3','维护窗口调整至周五晚间','2026-11-26','本次维护窗口将在晚间开始。','维护期间已有订阅仍可离线阅读。'],
  ['ops-2','数据库备份校验完成','2026-11-24','例行备份已完成恢复验证。','下一次演练将加入只读副本。']
];
const item=([id,title,date,p1,p2])=>`<item><guid isPermaLink="false">${id}</guid><title>${title}</title><atom:link xmlns:atom="http://www.w3.org/2005/Atom" rel="self" href="/ops"/><link>/posts/${id}</link><pubDate>${new Date(date+'T09:00:00Z').toUTCString()}</pubDate><description><![CDATA[<p>${p1}</p><p>${p2}</p><script>NEVER_RENDER</script>]]></description></item>`;

const server=createServer((req,res)=>{
  hits.push(req.url);
  if(offline){res.writeHead(503).end();return;}
  if(req.url==='/notes/diagram.png' || req.url==='/notes/full-diagram.png'){
    res.writeHead(200,{'Content-Type':'image/png','Content-Length':String(pngBytes.byteLength)});
    res.end(pngBytes);
    return;
  }
  if(req.url==='/blog-home'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<!doctype html><html><head><title>架构博客</title><link rel="alternate" type="application/feed+json" href="/json-feed"/></head><body><h1>欢迎访问架构博客</h1></body></html>');
    return;
  }
  if(req.url==='/json-feed'){
    const jsonItems=[
      {
        id:'jf-1',
        url:'/posts/json-1',
        title:'边缘节点缓存策略演进',
        summary:'本文仅在源中提供简短摘要，点击提取全文阅读完整方案。',
        date_published:'2026-11-27T11:00:00Z',
        attachments:[{url:'/notes/audio-ep1.mp3',mime_type:'audio/mpeg',size_in_bytes:1048576}],
      },
    ];
    if(jsonEdition>=2){
      jsonItems.unshift({
        id:'jf-muted',
        url:'/posts/ad-1',
        title:'赞助推广：云主机限时特惠',
        content_text:'商业推广讯息，命中静音词后应自动标为已读。',
        date_published:'2026-11-27T12:00:00Z',
      });
    }
    res.writeHead(200,{'Content-Type':'application/feed+json; charset=utf-8'});
    res.end(JSON.stringify({version:'https://jsonfeed.org/version/1.1',title:'现代架构周刊',items:jsonItems}));
    return;
  }
  if(req.url==='/posts/json-1'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(`<!doctype html><html><head><title>边缘节点缓存策略演进</title></head><body>
      <header><nav><a href="/">首页导航噪音</a></nav></header>
      <article>
        <h1>边缘节点缓存策略演进</h1>
        <p>全文提取段落：深入对比多级推拉模型与一致性哈希回源策略。</p>
        <figure><img src="/notes/full-diagram.png" alt="边缘拓扑图"/><figcaption>图 2：边缘节点缓存拓扑</figcaption></figure>
      </article>
      <aside class="sidebar"><p>侧边栏热门广告噪音</p></aside>
    </body></html>`);
    return;
  }
  res.setHeader('Content-Type','application/xml; charset=utf-8');
  if(req.url==='/encoding'){res.setHeader('Content-Type','application/xml; charset=not-supported');res.end('<rss/>');return;}
  if(req.url==='/ops'){
    const currentTag=edition===1?'"ops-e1"':'"ops-e2"';
    const inm=req.headers['if-none-match']??'';
    if(inm)seenOpsIfNoneMatch=String(inm);
    if(inm===currentTag){
      res.writeHead(304,{ETag:currentTag}).end();
      return;
    }
    res.setHeader('ETag',currentTag);
    res.end('<rss version="2.0"><channel><title>运维周报</title>'+(edition===1?entries.slice(1):[entries[0],[...entries[1].slice(0,4),'维护时间已更新，请以最新公告为准。']]).map(item).join('')+'</channel></rss>');
    return;
  }
  if(req.url==='/atom')res.end(`<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/notes/"><title>开发札记</title><entry><id>a1</id><title>给订阅源加上稳定标识</title><updated>2026-11-25T09:00:00Z</updated><link rel="alternate" href="feed-ids"/><link rel="enclosure" href="slides.pdf" type="application/pdf" length="204800"/><content src="full"/><summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>条目的 ID 保持稳定，详见<a href="guide">阅读设计指南</a>。</p><blockquote style="border-left:4px solid red"><p>刷新时保留已读状态。</p></blockquote><pre><code class="language-ts">const stableKey = entry.id || entry.link;</code></pre><figure><img src="diagram.png" alt="标识流转图"/><figcaption>图 1：标识流转示意图</figcaption></figure><style>HIDDEN_STYLE</style></div></summary></entry></feed>`);
  else res.end('<html><body>Not a feed</body></html>');
});

const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
const dialog=()=>page.getByRole('dialog');
const reader=()=>page.getByRole('region',{name:'文章阅读'});
const listPane=()=>page.getByRole('region',{name:'文章列表区'});
const itemButton=title=>page.locator('button.rss-item').filter({hasText:title});
const listButton=name=>page.locator('button.rss-source').filter({has:page.getByText(name,{exact:true})});
const folderButton=name=>page.locator('button.rss-folder-select').filter({has:page.getByText(name,{exact:true})});
const error=()=>page.getByRole('alert');

async function setWindowSize(w,h){
  await (await app.browserWindow(page)).evaluate((win,[width,height])=>win.setContentSize(width,height),[w,h]);
}

async function launch(){
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    env,args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(8000);
  await setWindowSize(1120,760);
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

  // Basic validation & RSS 2.0 + Atom 1.0 ingestion
  await add(origin+'/encoding');await error().getByText(/不支持的字符编码/).waitFor();await button('取消',dialog()).click();
  await add(origin+'/invalid');await error().getByText('请输入 RSS 或 Atom 订阅地址。',{exact:false}).waitFor();await button('取消',dialog()).click();
  await add(origin+'/ops');await count(2);
  await itemButton(entries[1][1]).click();await page.getByRole('heading',{name:entries[1][1]}).waitFor();
  assert.ok(await button('打开原文',reader()).isVisible());
  assert.ok((await page.locator('.rss-body').innerText()).includes(entries[1][4]));
  assert.ok(!(await page.locator('.rss-body').innerText()).includes('NEVER_RENDER'));
  await button('文章列表').click();await add(origin+'/ops');await dialog().waitFor({state:'hidden'});await count(2);
  assert.equal(hits.filter(h=>h==='/ops').length,1);

  edition=2;await button('刷新').click();await count(3);await button('刷新').waitFor();
  assert.equal(await itemButton(entries[1][1]).getAttribute('data-read'),'true');
  // M3: refreshing /ops again sends If-None-Match: "ops-e2" and handles 304 cleanly
  await button('刷新').click();await button('刷新').waitFor();
  assert.equal(seenOpsIfNoneMatch,'"ops-e2"');

  await itemButton(entries[1][1]).click();await page.locator('.rss-body').getByText(/以最新公告为准/).waitFor();
  await button('文章列表').click();assert.equal(await itemButton(entries[2][1]).count(),1);
  await add(origin+'/atom');await count(1);await listButton('全部文章').click();await count(4);
  assert.deepEqual(await page.locator('.rss-item-title').allTextContents(),[entries[0][1],entries[1][1],'给订阅源加上稳定标识',entries[2][1]]);
  // M1: verify snippet rendered in list rows
  assert.ok((await page.locator('.rss-item-snippet').first().innerText()).length>5);
  await page.locator('.rss-page').screenshot({path:path.join(shots,'list.png')});

  // M2 (rich HTML + image proxy + external link + enclosure)
  await itemButton('给订阅源加上稳定标识').click();
  await page.locator('.rss-body').getByText(/条目的 ID 保持稳定/).waitFor();
  const bodyText=await page.locator('.rss-body').innerText();
  assert.ok(!bodyText.includes('HIDDEN_STYLE'));
  assert.match(await page.locator('pre.rss-code-block').innerText(),/stableKey/);
  assert.match(await page.locator('blockquote.rss-quote').innerText(),/刷新时保留已读状态/);
  const quoteBorders=await page.locator('blockquote.rss-quote').evaluate(el=>{
    const s=getComputedStyle(el);
    return [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth];
  });
  assert.deepEqual(quoteBorders,['1px','1px','1px','1px']);

  await page.waitForFunction(()=>{
    const img=document.querySelector('.rss-figure img');
    return Boolean(img && img.getAttribute('src')?.startsWith('reipanel-asset://rss-image/') && img.complete && img.naturalWidth===1);
  });
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m2-rich-article.png')});

  await app.evaluate(({shell})=>{shell.openExternal=async url=>{globalThis.testOriginal=url;};});
  await button('打开原文',reader()).click();assert.equal(await app.evaluate(()=>globalThis.testOriginal),origin+'/notes/feed-ids');
  await page.getByRole('link',{name:'阅读设计指南'}).click();
  assert.equal(await app.evaluate(()=>globalThis.testOriginal),origin+'/notes/guide');
  await button('打开附件（application/pdf · 200 KB）').click();
  assert.equal(await app.evaluate(()=>globalThis.testOriginal),origin+'/notes/slides.pdf');

  // Star & unread toggle from reader + list row quick actions
  await button('收藏',reader()).click();await button('取消收藏',reader()).waitFor();
  await button('标为未读',reader()).click();await button('标为已读',reader()).waitFor();
  await button('文章列表').click();
  await button('未读',listPane()).click();await count(3);
  await button('收藏',listPane()).click();await count(1);
  assert.ok((await itemButton('给订阅源加上稳定标识').innerText()).includes('已收藏'));
  await button('全部',listPane()).click();await count(4);

  // M1: list row quick action button (toggle read directly from list without opening article)
  await page.getByRole('button',{name:'标为未读 '+entries[1][1],exact:true}).click();
  await page.getByRole('button',{name:'标为已读 '+entries[1][1],exact:true}).waitFor();
  assert.equal(await itemButton(entries[1][1]).getAttribute('data-read'),'false');
  await page.getByRole('button',{name:'标为已读 '+entries[1][1],exact:true}).click();
  await page.getByRole('button',{name:'标为未读 '+entries[1][1],exact:true}).waitFor();
  assert.equal(await itemButton(entries[1][1]).getAttribute('data-read'),'true');

  // Keyword search & clear
  await page.getByLabel('搜索文章').fill('备份校验');await count(1);
  assert.equal(await itemButton(entries[2][1]).count(),1);
  await button('清空搜索').click();await count(4);

  // Edit feed custom title & folder, then verify M1 sidebar leading icon sub-pixel alignment + right-click context menu
  await listButton('运维周报').click();await button('编辑订阅').click();
  await dialog().getByLabel('显示名称').fill('核心运维动态');
  await dialog().getByLabel('分组').fill('基础设施');
  await button('保存',dialog()).click();await dialog().waitFor({state:'hidden'});
  await folderButton('基础设施').waitFor();
  await listButton('核心运维动态').waitFor();

  // Move pointer away from sidebar so idle right-edge unread counts align flush with 全部文章
  await page.mouse.move(600,10);
  const iconXs=await Promise.all([
    listButton('全部文章').locator('svg').first().boundingBox(),
    folderButton('基础设施').locator('svg').first().boundingBox(),
    listButton('开发札记').locator('svg').first().boundingBox(),
  ]);
  assert.ok(Math.abs(iconXs[0].x-iconXs[1].x)<=1 && Math.abs(iconXs[1].x-iconXs[2].x)<=1,'sidebar icons misaligned: '+JSON.stringify(iconXs));
  const unreadRights=await Promise.all([
    listButton('全部文章').locator('small').boundingBox(),
    folderButton('基础设施').locator('small').boundingBox(),
    listButton('开发札记').locator('small').boundingBox(),
  ]);
  const r0=unreadRights[0].x+unreadRights[0].width,r1=unreadRights[1].x+unreadRights[1].width,r2=unreadRights[2].x+unreadRights[2].width;
  assert.ok(Math.abs(r0-r1)<=1 && Math.abs(r1-r2)<=1,'sidebar unread counts misaligned: '+JSON.stringify([r0,r1,r2]));

  // Right-click folder -> rename folder via Popover menu -> rename back
  await folderButton('基础设施').click({button:'right',position:{x:16,y:10}});
  const menu=page.getByRole('menu');
  await menu.waitFor();
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m1-context-menu.png')});
  await menu.getByRole('menuitem',{name:'重命名分组',exact:true}).click();
  await dialog().getByLabel('分组名称').fill('核心底座');
  await button('保存',dialog()).click();await dialog().waitFor({state:'hidden'});
  await folderButton('核心底座').waitFor();
  await folderButton('核心底座').click({button:'right',position:{x:16,y:10}});
  await menu.waitFor();
  await menu.getByRole('menuitem',{name:'重命名分组',exact:true}).click();
  await dialog().getByLabel('分组名称').fill('基础设施');
  await button('保存',dialog()).click();await dialog().waitFor({state:'hidden'});
  await folderButton('基础设施').waitFor();

  // M1: Wide 3-column split-view (1380 x 820) + Prev/Next navigation + zero single-side borders check
  await setWindowSize(1380,820);
  await page.waitForFunction(()=>document.querySelector('.rss-layout')?.getAttribute('data-split')==='true');
  await listButton('全部文章').click();await count(4);
  await itemButton(entries[0][1]).click();
  await reader().getByRole('heading',{name:entries[0][1]}).waitFor();
  assert.ok(await listPane().isVisible(),'expected list pane visible alongside reader in 3-column mode');
  const selectedRowBorders=await page.locator('.rss-item-row[data-selected="true"]').evaluate(el=>{
    const s=getComputedStyle(el);
    return [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth];
  });
  assert.deepEqual(selectedRowBorders,['0px','0px','0px','0px']);
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m1-split-three-pane.png')});

  await button('下一篇',reader()).click();
  await reader().getByRole('heading',{name:entries[1][1]}).waitFor();
  await button('上一篇',reader()).click();
  await reader().getByRole('heading',{name:entries[0][1]}).waitFor();

  // R-14: In Unread filter [A, B, C], opening middle item B immediately removes B from the unread list,
  // yet Prev must stay enabled (pointing to A) and Next must advance to C instead of jumping back to A!
  await button('标为未读',reader()).click();
  await button('标为已读',reader()).waitFor();
  await button('未读',listPane()).click();
  await count(3);
  await itemButton('给订阅源加上稳定标识').click();
  await reader().getByRole('heading',{name:'给订阅源加上稳定标识'}).waitFor();
  await count(2);
  assert.equal(await button('上一篇',reader()).isDisabled(),false,'R-14: Prev button must stay enabled after middle unread item is marked read');
  assert.equal(await button('下一篇',reader()).isDisabled(),false,'R-14: Next button must stay enabled after middle unread item is marked read');
  await page.locator('.rss-page').screenshot({path:path.join(shots,'r14-unread-middle-nav.png')});
  await button('下一篇',reader()).click();
  await reader().getByRole('heading',{name:entries[2][1]}).waitFor();
  await button('标为未读',reader()).click();
  await button('标为已读',reader()).waitFor();
  await button('全部',listPane()).click();
  await count(4);

  // M2: Homepage autodiscovery -> JSON Feed 1.1 + On-demand Full-Text Extraction
  await add(origin+'/blog-home');
  await listButton('现代架构周刊').waitFor();
  await itemButton('边缘节点缓存策略演进').click();
  await reader().getByText(/本文仅在源中提供简短摘要/).waitFor();
  await button('提取全文',reader()).click();
  await reader().getByText(/深入对比多级推拉模型与一致性哈希回源策略/).waitFor();
  assert.ok(!(await reader().innerText()).includes('侧边栏热门广告噪音'));
  await page.waitForFunction(()=>{
    const img=document.querySelector('.rss-reader .rss-figure img');
    return Boolean(img && img.complete && img.naturalWidth===1);
  });
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m2-fulltext-reader.png')});
  await button('显示源内容',reader()).click();
  await reader().getByText(/本文仅在源中提供简短摘要/).waitFor();
  await button('显示全文',reader()).click();
  await reader().getByText(/深入对比多级推拉模型与一致性哈希回源策略/).waitFor();

  // M3: Reading settings (image cache stats + muteKeywords + deferred showImages)
  await setWindowSize(1180,780);
  await page.waitForFunction(()=>document.querySelector('.rss-layout')?.getAttribute('data-split')==='false');
  await button('文章列表').click();
  await button('阅读设置').click();
  await dialog().getByText(/已缓存 2 张图片/).waitFor();
  await dialog().getByLabel('自动刷新频率').selectOption('30');
  await dialog().getByLabel('历史文章缓存保留期').selectOption('180');
  await dialog().getByRole('checkbox').uncheck();
  await dialog().getByLabel('关键词静音过滤').fill('赞助推广\n招聘专场');
  await page.screenshot({path:path.join(shots,'m3-settings-cache-mute.png')});
  await button('保存设置',dialog()).click();await dialog().waitFor({state:'hidden'});

  // M3: Refresh JSON feed with muted item -> auto-marked read on ingestion!
  jsonEdition=2;
  await listButton('现代架构周刊').click();
  await button('刷新').click();
  await count(2);
  assert.equal(await itemButton('赞助推广：云主机限时特惠').getAttribute('data-read'),'true');

  //OPML export via mocked save dialog
  await app.evaluate(({dialog:electronDialog},target)=>{
    electronDialog.showSaveDialog=async()=>({canceled:false,filePath:target});
  },opmlPath);
  await button('导出 OPML').click();
  await page.getByText(/已导出 3 个订阅源/).waitFor();
  const exportedXml=await readFile(opmlPath,'utf8');
  assert.match(exportedXml,/核心运维动态/);
  assert.match(exportedXml,/基础设施/);
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m1-grouped.png')});

  // Offline error icon in sidebar + collapsed folder error icon + true offline disk-cached image rendering across restart!
  offline=true;
  await listButton('核心运维动态').click();await button('刷新').click();await error().getByText(/503/).waitFor();
  await listButton('核心运维动态').locator('.rss-error-icon').waitFor();
  await page.getByRole('button',{name:'收起分组 基础设施',exact:true}).click();
  await folderButton('基础设施').locator('.rss-error-icon').waitFor();
  await page.locator('.rss-page').screenshot({path:path.join(shots,'m1-sidebar-error.png')});
  await page.getByRole('button',{name:'展开分组 基础设施',exact:true}).click();

  await app.close();app=undefined;const before=hits.length;await launch();
  await listButton('全部文章').click();await count(6);
  const persistedSettings=await page.evaluate(()=>window.reiPanel.rss.getSettings());
  assert.deepEqual(persistedSettings,{
    autoRefreshMinutes:30,
    retentionDays:180,
    showImages:false,
    muteKeywords:['赞助推广','招聘专场'],
  });
  // Verify deferred image button loads cached PNG from userData/rss-images/ even while server is 100% offline (503)!
  await itemButton('给订阅源加上稳定标识').click();
  assert.equal(await page.locator('.rss-figure img').count(),0);
  await button('加载图片：标识流转图').click();
  await page.waitForFunction(()=>{
    const img=document.querySelector('.rss-figure img');
    return Boolean(img && img.complete && img.naturalWidth===1);
  });
  await page.locator('.rss-page').screenshot({path:path.join(shots,'article.png')});
  assert.equal(hits.length,before,'expected zero network requests during offline cached article & image read');

  // Batch mark-all-read, removal & OPML import restore
  await button('文章列表').click();await listButton('全部文章').click();
  await button('全部标为已读').click();
  await button('未读',listPane()).click();await count(0);
  await button('全部',listPane()).click();await count(6);

  await listButton('核心运维动态').click();await button('移除订阅').click();await button('移除订阅',dialog()).click();
  await dialog().waitFor({state:'hidden'});
  await listButton('核心运维动态').waitFor({state:'hidden'});
  assert.equal(await listButton('核心运维动态').count(),0);

  offline=false;
  await app.evaluate(({dialog:electronDialog},target)=>{
    electronDialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});
  },opmlPath);
  await button('导入 OPML').click();
  await listButton('核心运维动态').waitFor();
  await folderButton('基础设施').waitFor();

  console.log('PASS: M1 + M2 + M3 RSS experience smoke (3-pane split view, prev/next, sidebar alignment & error badges, Popover context menu & folder rename, list snippets & quick actions, homepage autodiscovery, JSON Feed 1.1, full-text extraction & toggle, HTTP 304 ETag refresh, mute keywords auto-read, 200MB disk image cache offline hit, OPML roundtrip).');
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
