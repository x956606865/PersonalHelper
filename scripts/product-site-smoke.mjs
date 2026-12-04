import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('website');
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.webp':'image/webp'};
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
  const shots=path.resolve('docs/engineering/evidence/product-site');
  await mkdir(shots,{recursive:true});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  for (const [name,width,height] of [['desktop',1440,1024],['mobile',390,844]]) {
    await page.setViewportSize({width,height});
    await page.goto(base,{waitUntil:'networkidle'});
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const tabs=page.getByRole('tab');
    for (const tab of await tabs.all()) {
      await tab.click();
      assert.equal(await tab.getAttribute('aria-selected'),'true');
      await page.locator('#screen').evaluate(img=>img.decode());
      await page.getByRole('button',{name:'查看大图'}).click();
      await page.locator('#light-image').evaluate(img=>img.decode());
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
    await page.evaluate(()=>{document.activeElement.blur();window.scrollTo({top:0,behavior:'instant'});});
    await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled',fullPage:true});
  }
  assert.deepEqual(errors,[]);
  console.log('官网桌面和移动端验收通过。');
} finally {await browser.close();server.close();}
