import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-field-focus-'));
const shots = path.resolve('docs/plans/assets/field-focus');
const executablePath = path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`);

async function verifyBorder(field, frame = field) {
  await field.focus();
  assert.ok(await field.evaluate(node => node === document.activeElement));
  const colors = await frame.evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const probe = document.createElement('span');
    probe.style.borderColor = 'var(--field-focus-border)';
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).borderTopColor;
    probe.remove();
    const css = getComputedStyle(node);
    return {
      expected,
      sides: ['Top', 'Right', 'Bottom', 'Left'].map(side => [css['border'+side+'Width'], css['border'+side+'Style'], css['border'+side+'Color']]),
      outline: css.outlineStyle,
      shadow: css.boxShadow
    };
  });
  assert.deepEqual(colors.sides, Array(4).fill(['1px', 'solid', colors.expected]));
  assert.equal(colors.shadow, 'none');
  assert.equal(colors.outline, 'none');
  assert.deepEqual(await field.evaluate(node => [getComputedStyle(node).outlineStyle, getComputedStyle(node).boxShadow]), ['none', 'none']);
  return colors.expected;
}

let app;
try {
  await mkdir(shots, {recursive:true});
  app = await _electron.launch({executablePath, args:['--core-user-data='+profile, '--use-mock-keychain']});
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1160, 740));
  await page.emulateMedia({reducedMotion:'reduce', colorScheme:'light'});
  const button = name => page.getByRole('button', {name, exact:true});
  const dialog = page.getByRole('dialog');
  await page.evaluate(() => window.reiPanel.http.saveEnvironment({id:crypto.randomUUID(), name:'QA', variables:[
    {key:'baseUrl', value:'https://qa.example.test', secret:false},
    {key:'region', value:'华南', secret:false}
  ]}));
  await button('接口').click();
  const picker = page.getByLabel('当前环境', {exact:true});
  await picker.selectOption({label:'QA'});
  await verifyBorder(picker, page.locator('.http-environment-picker'));
  await button('管理环境').click();
  const value = dialog.getByLabel('变量值 2', {exact:true});
  const name = dialog.getByLabel('环境名称');
  const schemeColors = [];
  for (const scheme of ['light','dark']) {
    await page.emulateMedia({reducedMotion:'reduce', colorScheme:scheme});
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), scheme);
    await verifyBorder(name);
    const before = await value.boundingBox();
    await value.click();
    await value.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.ok(await value.evaluate(el => el === document.activeElement));
    await value.press('ArrowRight');
    schemeColors.push(await verifyBorder(value));
    assert.deepEqual(await value.boundingBox(), before);
    assert.equal(await value.inputValue(), '华南');
    await page.mouse.move(1,1);
    await dialog.screenshot({path:path.join(shots, scheme+'.png')});
  }
  assert.notEqual(...schemeColors);
  await button('关闭').click();
  await page.emulateMedia({reducedMotion:'reduce', colorScheme:'light'});
  await verifyBorder(page.getByLabel('搜索已保存请求'), page.locator('.http-library-search'));
  await verifyBorder(page.getByLabel('请求 URL'), page.locator('.http-address:visible'));
  await button('导入').click();
  const multiline = dialog.getByLabel('导入内容');
  await multiline.fill('curl https://qa.example.test/orders');
  await verifyBorder(multiline);
  await dialog.screenshot({path:path.join(shots,'multiline.png')});
  await button('取消').click();
  await page.evaluate(() => window.reiPanel.navigation.set('todo', true));
  await button('待办').click();
  const quickAdd = page.locator('.quick-add:visible').first();
  await verifyBorder(quickAdd.locator('input'), quickAdd);
  console.log('PASS packaged focus borders in both themes, keyboard and pointer input, search, URL, select, multiline editor and task entry');
} finally {
  try { await app?.close(); } finally { await rm(profile, {recursive:true, force:true}); }
}
