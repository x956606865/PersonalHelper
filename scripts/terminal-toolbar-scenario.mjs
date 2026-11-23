import assert from 'node:assert/strict';
import path from 'node:path';

const barOf=page=>page.getByRole('group',{name:'终端工具栏'});
const pinned=bar=>bar.locator('.terminal-pinned-tool').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('aria-label')));
const trigger=bar=>bar.getByRole('button',{name:'终端工具',exact:true});
export async function checkToolbar({app,page,editor,shots,localId}) {
  const bar=barOf(page),picker=bar.getByRole('dialog',{name:'终端工具',exact:true});
  const sshTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  await editor.fill('echo toolbar-draft');
  assert.deepEqual(await pinned(bar),[]);
  await trigger(bar).click();
  for(const name of ['SSH 隧道','后台任务中心','容器工作区']) {
    await picker.getByRole('button',{name:'固定'+name,exact:true}).click();
    assert.equal(await picker.isVisible(),true);
  }
  await picker.getByRole('button',{name:'取消固定容器工作区',exact:true}).click();
  assert.deepEqual(await pinned(bar),['SSH 隧道','后台任务中心']);
  const win=await app.browserWindow(page);
  for(const [width,shot] of [[1280,'wide'],[960,'compact']]) {
    await win.evaluate((w,width)=>w.setSize(width,780),width);
    await page.waitForFunction(w=>window.innerWidth===w,width);
    const anchor=await trigger(bar).boundingBox(),menu=await picker.boundingBox();
    assert.ok(menu && anchor && menu.x>=0 && menu.y>=anchor.y+anchor.height && menu.x+menu.width<=width,JSON.stringify({width,anchor,menu}));
    await page.screenshot({path:path.join(shots,shot+'.png'),clip:{x:Math.max(0,Math.floor(menu.x-125)),y:Math.floor(anchor.y-5),width:Math.ceil(menu.width+260),height:Math.ceil(menu.y-anchor.y+menu.height+18)}});
  }
  await page.keyboard.press('Escape');assert.equal(await picker.isVisible(),false);
  await bar.getByRole('button',{name:'SSH 隧道',exact:true}).click();
  await page.getByRole('dialog',{name:'SSH 隧道'}).waitFor();await page.keyboard.press('Escape');
  await trigger(bar).click();await picker.getByRole('button',{name:'容器工作区',exact:true}).click();
  await page.getByRole('dialog',{name:'容器工作区'}).waitFor();await page.keyboard.press('Escape');
  assert.equal(await editor.inputValue(),'echo toolbar-draft');
  await page.locator('[id="'+localId+'"]').click();assert.deepEqual(await pinned(bar),['后台任务中心']);
  await trigger(bar).click();await page.locator('.terminal-tab[aria-selected=true]').click();
  assert.equal(await picker.isVisible(),false);
  await page.locator('[id="'+sshTab+'"]').click();assert.deepEqual(await pinned(bar),['SSH 隧道','后台任务中心']);
}
export async function checkReopenedToolbar(page) {
  const bar=barOf(page);await trigger(bar).waitFor();
  assert.deepEqual(await pinned(bar),['后台任务中心']);
  await trigger(bar).click();const picker=bar.getByRole('dialog',{name:'终端工具'});
  assert.equal(await picker.getByRole('button',{name:'取消固定后台任务中心'}).getAttribute('aria-pressed'),'true');
  assert.equal(await picker.getByRole('button',{name:'固定容器工作区'}).getAttribute('aria-pressed'),'false');
  console.log('PASS: empty defaults, pin/unpin, tool launch, SSH visibility, draft, light dismissal, two widths and real app restart');
}
