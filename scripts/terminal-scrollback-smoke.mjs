import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyTerminalScrollback(page, profile) {
  const nav = page.getByRole('navigation', { name: '主导航' });
  const terminal = nav.getByRole('button', { name: '终端', exact: true });
  await terminal.click();
  const settings = page.getByRole('button', { name: '终端设置', exact: true });
  const limit = page.getByRole('dialog').getByRole('combobox', { name: '每个窗格的回滚行数', exact: true });
  const done = page.getByRole('button', { name: '完成', exact: true });
  await settings.click();
  assert.deepEqual(await limit.locator('option').evaluateAll(options => options.map(o => Number(o.value))), [10000, 50000, 100000]);
  assert.equal(await limit.inputValue(), '50000');
  await limit.selectOption('10000');
  await limit.selectOption('50000');
  await page.getByRole('combobox', { name: '本机字体列表' }).locator('option', { hasText: 'Menlo' }).waitFor({ state: 'attached' });
  await page.screenshot({ path: path.join(profile, 'scrollback-settings.png'), animations: 'disabled' });
  await done.click();

  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const rows = pane.locator('.xterm-rows > div');
  const command = async text => {
    await pane.locator('textarea:focus').waitFor();
    await page.keyboard.insertText(' ' + text);
    await page.keyboard.press('Enter');
  };
  await command("printf 'shell-%s\\n' $$");
  const pidLine = rows.filter({ hasText: /^shell-\d+\s*$/ });
  await pidLine.waitFor();
  const pid = (await pidLine.textContent()).trim().slice('shell-'.length);
  await command("/usr/bin/jot -w 'build-line-%05d' 20000 1");
  const last = rows.filter({ hasText: /^build-line-20000\s*$/ });
  await last.waitFor();
  const session = await pane.getAttribute('data-session-id');
  await nav.getByRole('button', { name: '待办', exact: true }).click();
  await pane.waitFor({ state: 'hidden' });
  await terminal.click();
  assert.equal(await pane.getAttribute('data-session-id'), session);
  await page.keyboard.press('Meta+f');
  await page.getByRole('textbox', { name: '搜索终端输出' }).fill('build-line-00001');
  await page.getByLabel('匹配项', { exact: true }).filter({ hasText: '1/1' }).waitFor();
  await rows.filter({ hasText: /^build-line-00001\s*$/ }).waitFor();
  await page.screenshot({ path: path.join(profile, 'scrollback-first-line.png') });
  await page.keyboard.press('Meta+ArrowDown');
  await last.waitFor();
  await command("printf 'resumed-%s\\n' $$");
  await rows.filter({ hasText: 'resumed-' + pid }).waitFor();
  await page.screenshot({ path: path.join(profile, 'scrollback-end.png') });

  // Changing the cap in a second tab also trims the hidden first tab.
  await page.keyboard.press('Meta+t');
  await settings.click();
  await limit.selectOption('10000');
  await done.click();
  await page.getByRole('tab').first().click();
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('textbox', { name: '搜索终端输出' });
  await search.fill('build-line-20000');
  const matches = page.getByLabel('匹配项', { exact: true });
  await matches.filter({ hasText: '1/1' }).waitFor();
  await search.fill('build-line-00001');
  await matches.filter({ hasText: '无匹配' }).waitFor();
  await page.keyboard.press('Escape');

  // A fresh renderer reads the persisted limit before constructing its first terminal.
  await settings.click();
  await limit.selectOption('100000');
  await done.click();
  await page.reload();
  await terminal.click();
  await settings.click();
  assert.equal(await limit.inputValue(), '100000');
  console.log('Passed: 50k scrollback, 20k lines, module switch, first-line search, return to prompt, saved limit.', profile);
}
