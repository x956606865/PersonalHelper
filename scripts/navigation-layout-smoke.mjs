import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(os.tmpdir(), 'rei-nav-layout-'));
const shots = path.resolve('docs/plans/assets/navigation-layout');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: ['.', '--core-user-data=' + profile, '--use-mock-keychain'], env });
  page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1060, 760));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const button = name => page.getByRole('button', { name, exact: true });
const menu = () => page.getByRole('menu', { name: '更多模块' });
const item = name => menu().getByRole('menuitem', { name: new RegExp(name) });
const rail = () => page.getByRole('navigation', { name:'主导航', exact:true });
const position = label => page.getByRole('combobox', {name:label + '展示位置'});
async function folded(label, value) {
  await position(label).selectOption(value);
  await page.waitForFunction(([label, value]) => document.querySelector('select[aria-label="' + label + '展示位置"]').value === value, [label, value]);
}
try {
  // Migrate a previous install's saved switches.
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify({enabled:['today','calendar','projects','tables','todo']}));
  await mkdir(shots, {recursive:true});
  await launch();
  await button('设置').click();
  assert.equal(await button('更多').count(), 0);
  assert.equal(await page.getByRole('checkbox', {name:'接口',exact:true}).isChecked(), false);
  await folded('项目','more');
  await folded('表格','more');
  await button('上移表格').click();
  await page.waitForFunction(() => {
    const labels = [...document.querySelectorAll('.module-toggle')].map(el => el.textContent);
    return labels.indexOf('表格') < labels.indexOf('项目');
  });
  const row = label => page.locator('.module-row').filter({has:page.getByRole('checkbox',{name:label,exact:true})});
  await row('日历').locator('.module-grip').dragTo(row('今日'));
  await page.waitForFunction(() => document.querySelector('.module-toggle').textContent === '日历');
  assert.deepEqual(await rail().locator('.rail-scroll button').allTextContents(), ['日历','今日','待办']);
  await page.screenshot({path:path.join(shots,'settings.png'),animations:'disabled'});

  await button('更多').hover();
  await menu().waitFor();
  assert.deepEqual(await menu().locator('button span').allTextContents(), ['表格','项目']);
  await item('项目').hover();
  await item('项目').click();
  await menu().waitFor({state:'hidden'});
  await page.getByRole('heading',{name:'项目',exact:true}).first().waitFor();
  await button('更多').hover();
  await item('项目').waitFor();
  assert.equal(await item('项目').getAttribute('aria-current'),'page');
  await page.screenshot({path:path.join(shots,'more.png'),animations:'disabled'});
  await page.mouse.move(650, 100);
  await menu().waitFor({state:'hidden'});
  await button('更多').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.activeElement?.textContent.includes('表格'));
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.activeElement?.textContent.includes('项目'));
  await page.keyboard.press('Escape');
  await menu().waitFor({state:'hidden'});
  assert.equal(await button('更多').evaluate(el=>document.activeElement===el),true);
  await app.close(); app = undefined;

  await launch();
  await button('设置').click();
  assert.equal(await position('表格').inputValue(),'more');
  assert.deepEqual(await rail().locator('.rail-scroll button').allTextContents(), ['日历','今日','待办']);
  await page.getByRole('checkbox',{name:'表格',exact:true}).click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="表格展示位置"]').disabled && ![...document.querySelectorAll('.module-toggle')].find(el => el.textContent === '表格').querySelector('input').checked);
  await button('更多').hover();
  await item('项目').waitFor();
  assert.equal(await item('表格').count(),0);
  await page.mouse.move(650,100);
  await folded('项目','rail');
  await button('更多').waitFor({state:'hidden'});
  for (const label of ['日历','今日','待办','项目']) await folded(label,'more');
  assert.equal(await rail().locator('.rail-scroll button').count(),0);
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(720, 520));
  await button('更多').hover();
  const box = await menu().boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 720 && box.y + box.height <= 520);
  await item('日历').click();
  await menu().waitFor({state:'hidden'});
  await page.keyboard.press('Meta+4');
  await page.getByRole('heading',{name:'项目',exact:true}).first().waitFor();
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1060, 760));
  await app.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({canceled:false,filePaths:[directory]}); }, profile);
  await page.evaluate(async () => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(r.error.message); return r.value; };
    const make = async name => take(await api.projects.create({id:crypto.randomUUID(),name,category:'software'})).id;
    const fe = await make('前端开发'), be = await make('接口服务');
    take(await api.projectGroups.create({id:crypto.randomUUID(),name:'开发组',primaryProjectId:fe,projectIds:[fe,be],hiddenTabs:['git']}));
    const selection = take(await api.services.chooseDirectory());
    take(await api.services.create({id:crypto.randomUUID(),projectId:fe,name:'前端预览',directorySelectionId:selection.selectionId,
      startCommand:'echo preview',stopCommand:null,actions:[],ports:[]}));
  });
  const switchTo = async (name, list) => {
    await page.getByRole('dialog',{name:'选择项目工作空间'}).getByRole('region',{name:list})
      .locator('.ws-switcher-main').filter({hasText:name}).click();
    await page.getByRole('navigation',{name:'项目导航：'+name}).waitFor();
  };
  await rail().getByRole('button',{name:'项目视角'}).click();
  await switchTo('前端开发','单个项目列表');
  await button('设置').click();
  const modes = page.getByRole('group',{name:'导航视角'});
  assert.equal(await modes.getByRole('button',{name:'项目视角'}).getAttribute('aria-pressed'),'true');
  await button('上移任务').click();
  await page.waitForFunction(() => document.querySelector('.rail-scroll button').textContent === '任务');
  const workspaceRow = label => page.locator('.module-row').filter({has:position(label)});
  await workspaceRow('文档').locator('.module-grip').dragTo(workspaceRow('服务'));
  for (const label of ['文档','Git']) await folded(label,'more');
  await page.screenshot({path:path.join(shots,'workspace-settings.png'),animations:'disabled'});
  await button('服务').click();
  await page.getByRole('complementary',{name:'本地服务列表'}).getByRole('button',{name:/前端预览/}).waitFor();
  await button('更多').hover();
  await item('文档').click();
  await page.keyboard.press('Meta+4');
  await page.getByRole('heading',{name:'前端开发 · 本地服务'}).waitFor();
  await page.getByRole('button',{name:/切换工作空间/}).click();
  await switchTo('开发组','项目组列表');
  await button('更多').hover();
  assert.deepEqual(await menu().locator('button span').allTextContents(), ['文档']);
  await page.screenshot({path:path.join(shots,'workspace-more.png'),animations:'disabled'});
  await app.close(); app = undefined;
  await launch();
  await page.getByRole('navigation',{name:'项目导航：开发组'}).waitFor();
  assert.equal(await page.locator('.rail-scroll button').first().textContent(),'任务');
  await button('更多').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'更多',exact:true}).waitFor();
  assert.equal(await button('更多').getAttribute('data-active'),'true');
  console.log('Navigation layout verified: migration, enable, keyboard and drag reorder, hover, focus, folded shortcuts, restart, empty and all-folded states.');
} finally {
  await app?.close();
  await rm(profile, {recursive:true,force:true});
}
