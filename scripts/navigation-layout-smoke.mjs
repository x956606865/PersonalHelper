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
  console.log('Navigation layout verified: migration, enable, keyboard and drag reorder, hover, focus, folded shortcuts, restart, empty and all-folded states.');
} finally {
  await app?.close();
  await rm(profile, {recursive:true,force:true});
}
