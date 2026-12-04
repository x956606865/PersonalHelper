import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('website');
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.webp':'image/webp','.svg':'image/svg+xml'};
const server = createServer(async (req,res)=>{
  const url = new URL(req.url,'http://localhost');
  const file = path.resolve(root,'.'+(url.pathname === '/' ? '/index.html' : url.pathname));
  try {
    if (!file.startsWith(root+path.sep)) throw Error();
    res.setHeader('Content-Type',types[path.extname(file)] || 'application/octet-stream');
    res.end(await readFile(file));
  } catch {res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({channel:'chrome',headless:true});
try {
  const base = process.env.REI_SITE_URL || 'http://127.0.0.1:'+server.address().port+'/';
  const shots=path.resolve(process.env.REI_SITE_SHOTS || 'docs/engineering/evidence/product-site');
  await mkdir(shots,{recursive:true});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  for (const [name,width,height] of [['desktop',1440,1024],['mobile',390,844]]) {
    await page.setViewportSize({width,height});
    await page.goto(base,{waitUntil:'networkidle'});
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    for (const image of await page.locator('main img').all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate(img => img.decode());
    }
    if (name === 'desktop') {
      await page.locator('#architecture').screenshot({path:path.join(shots,'architecture-desktop.png'),animations:'disabled'});
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const studio = await page.locator('.studio').boundingBox();
    const feature = await page.locator('.feature-window').boundingBox();
    assert.ok(feature.x >= studio.x && feature.y >= studio.y && feature.y + feature.height <= studio.y + studio.height + 1);
    await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled',fullPage:true});
    const tabs=page.getByRole('tab');
    const keys = ['project-mcp','ai-models','api-workspace','api-notes','documents','db-review','db-sandbox','terminal','tables'];
    assert.deepEqual(await tabs.evaluateAll(items => items.map(item => item.dataset.view)), keys);
    assert.doesNotMatch(await page.locator('main').innerText(), /便利贴墙/);
    assert.match(await page.locator('#features').innerText(), /逐条确认/);
    for (const shortcut of await page.locator('[data-show]').all()) {
      await shortcut.click();
      assert.equal(await page.locator('[aria-selected=true]').getAttribute('data-view'), await shortcut.getAttribute('data-show'));
    }
    for (const preview of await page.locator('.studio .zoom, .tool-pair .zoom').all()) {
      await preview.click();
      await page.locator('#light-image').evaluate(img => img.decode());
      assert.equal(await page.locator('#light-image').getAttribute('src'), './assets/' + await preview.getAttribute('data-image') + '.webp');
      await page.getByRole('button',{name:'关闭大图'}).click();
    }
    for (const diagram of await page.locator('.architecture .arch-canvas.zoom').all()) {
      await diagram.click();
      await page.locator('#light-image').evaluate(img => img.decode());
      assert.equal(await page.locator('#light-image').getAttribute('src'), './assets/' + await diagram.getAttribute('data-image') + '.svg');
      await page.getByRole('button',{name:'关闭大图'}).click();
    }
    for (const tab of await tabs.all()) {
      await tab.click();
      assert.equal(await tab.getAttribute('aria-selected'),'true');
      await page.locator('#screen').evaluate(img=>img.decode());
      await page.getByRole('button',{name:'查看大图'}).click();
      await page.locator('#light-image').evaluate(img=>img.decode());
      const key = await tab.getAttribute('data-view');
      assert.equal(await page.locator('#screen').getAttribute('src'), './assets/' + key + '.webp');
      assert.equal(await page.locator('#light-image').getAttribute('src'), await page.locator('#screen').getAttribute('src'));
      assert.equal(await page.locator('#preview').getAttribute('aria-labelledby'), 'tab-' + key);
      assert.equal(await page.locator('#lightbox').evaluate(d=>d.open),true);
      await page.keyboard.press('Escape');
    }
    await tabs.first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await tabs.nth(1).getAttribute('aria-selected'),'true');
    await tabs.first().click();
    for (const link of await page.locator('a.download').all()) assert.equal(await link.getAttribute('href'),'https://github.com/x956606865/PersonalHelper/releases/latest/download/ReiPanel-macOS-arm64.dmg');
    await page.getByText('安装说明',{exact:true}).click();
    await page.locator('.install[open]').waitFor();
  }
  assert.deepEqual(errors,[]);
  console.log('官网桌面和移动端验收通过。');
} finally {await browser.close();server.close();}
