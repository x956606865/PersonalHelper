import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { waitFor } from './terminal-stream-fixture.mjs';

export async function verifyTerminalBlocks(page, profile) {
  const dir = path.join(profile, 'builds');
  const compiler = createRequire(import.meta.url).resolve('esbuild');
  await mkdir(dir);
  await writeFile(path.join(dir, 'entry.ts'), 'export const message: string = "compiled";');
  await writeFile(path.join(dir, 'build.cjs'), `
    const esbuild = require(${JSON.stringify(compiler)}), fs = require('node:fs');
    const mode = process.argv[2];
    let count = 0;
    function build() {
      esbuild.buildSync({ entryPoints: ['entry.ts'], bundle: true, outfile: 'dist/bundle.js' });
      if (mode === 'watch') {
        console.log('rebuild', ++count);
        fs.writeFileSync('count', String(count));
      } else {
        console.log('BUILD-CHECK', mode);
        console.log(mode === 'one' ? 'original-one' : 'remove-two');
      }
    }
    build();
    if (mode === 'watch') setInterval(build, 650);
  `);
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({scripts: Object.fromEntries(
    ['one','two','watch'].map(mode => ['build:' + mode, 'node build.cjs ' + mode]))}));
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  const pane = page.locator('.terminal-pane:visible').first();
  const rows = pane.locator('.xterm-rows > div');
  const frame = name => pane.getByRole('group', {name, exact:true});
  const menu = pane.getByRole('menu', {name:'命令块操作'});
  const item = name => menu.getByRole('menuitem', {name, exact:true});
  const send = async text => {
    await pane.locator('textarea:focus').waitFor();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const has = async text => rows.filter({hasText:text}).first().waitFor();
  await send('cd ' + JSON.stringify(dir));
  const commands = ['one','two','watch'].map(mode => 'npm run build:' + mode);
  for (const cmd of commands) {
    await send(cmd);
    await frame(cmd).waitFor();
    if (cmd !== commands[2]) await frame(cmd).getByLabel('退出 0').waitFor();
  }
  await has('rebuild 1');
  const count = async () => Number(await readFile(path.join(dir,'count'), 'utf8'));
  const before = await count();
  await page.keyboard.press('Meta+f');
  const global = pane.getByRole('textbox', {name:'搜索终端输出'});
  const globalCount = pane.getByLabel('匹配项', {exact:true});
  await global.fill('BUILD-CHECK');
  await globalCount.filter({hasText:/[12]\/2/}).waitFor();
  await global.fill('');
  await page.keyboard.press('Escape');
  await frame(commands[0]).getByRole('button', {name:'折叠输出'}).click();
  await rows.filter({hasText:'original-one'}).waitFor({state:'detached'});
  // Changing the font makes xterm reflow the grid while the first block is folded.
  for (const [key, size] of [['Meta+Equal', '15px'], ['Meta+0', '14px']]) {
    await page.keyboard.press(key);
    await page.waitForFunction(size => getComputedStyle(document.querySelector('.xterm-rows')).fontSize === size, size);
    assert.equal(await rows.filter({hasText:'original-one'}).count(), 0);
  }
  const second = rows.filter({hasText:'BUILD-CHECK two'});
  const secondPoint = async () => {
    const rect = await second.boundingBox();
    return [rect.x + 30, rect.y + rect.height / 2];
  };
  await page.mouse.move(...await secondPoint());
  await frame(commands[1]).getByRole('button', {name:'命令块操作'}).waitFor();
  assert.equal(await frame(commands[1]).getAttribute('data-selected'), null);
  await page.mouse.click(...await secondPoint());
  assert.equal(await frame(commands[1]).getAttribute('data-selected'), 'true');
  await frame(commands[1]).getByRole('button', {name:'命令块操作'}).click();
  await menu.waitFor();
  await page.screenshot({path:path.join(profile,'block-menu.png')});
  // Verify the two clipboard payloads without replacing the user's pasteboard.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => { window.copiedBlockText = text; };
  });
  await item('复制命令').click();
  assert.equal(await page.evaluate(() => window.copiedBlockText), commands[1]);
  await page.mouse.click(...await secondPoint(), {button:'right'});
  await item('复制输出').click();
  const copied = await page.evaluate(() => window.copiedBlockText);
  assert.ok(copied.includes('BUILD-CHECK two\nremove-two'));
  assert.ok(!copied.includes('original-one') && !copied.includes('rebuild'));
  await frame(commands[1]).getByRole('button', {name:'命令块操作'}).click();
  await item('在块内搜索').click();
  const local = pane.getByRole('textbox', {name:'搜索当前块输出'});
  await local.fill('BUILD-CHECK');
  await pane.locator('.block-search output').filter({hasText:'1/1'}).waitFor();
  await local.fill('rebuild 1');
  await pane.locator('.block-search output').filter({hasText:'无匹配'}).waitFor();
  await local.fill('original-one');
  await pane.locator('.block-search output').filter({hasText:'无匹配'}).waitFor();
  await local.fill('BUILD-CHECK');
  await page.screenshot({path:path.join(profile,'block-search.png')});
  await page.keyboard.press('Escape');
  await page.mouse.click(...await secondPoint(), {button:'right'});
  await item('清空此块输出').click();
  await frame(commands[1]).getByLabel('退出 0').waitFor();
  await frame(commands[0]).getByRole('button',{name:'展开输出'}).click();
  await has('original-one');
  await has('BUILD-CHECK one');
  await frame(commands[0]).getByRole('button',{name:'折叠输出'}).click();
  await rows.filter({hasText:'original-one'}).waitFor({state:'detached'});
  await page.keyboard.press('Meta+f');
  await global.fill('remove-two');
  await globalCount.filter({hasText:'无匹配'}).waitFor();
  await global.fill('BUILD-CHECK');
  await globalCount.filter({hasText:'1/1'}).waitFor();
  await has('original-one');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await count()) >= before + 2);
  await pane.locator('textarea:focus').waitFor();
  await page.keyboard.press('Control+c');
  await frame(commands[2]).getByLabel('退出 130').waitFor();
  await page.keyboard.press('Meta+ArrowUp');
  assert.equal(await frame(commands[2]).getAttribute('data-selected'), 'true');
  await page.keyboard.press('ArrowUp');
  assert.equal(await frame(commands[1]).getAttribute('data-selected'), 'true');
  await page.keyboard.press('Enter');
  await menu.waitFor();
  assert.equal(await item('清空此块输出').isDisabled(), true);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+ArrowDown');
  const after = await count();
  await page.screenshot({path:path.join(profile,'block-cleared.png')});
  await send("printf 'shell-ready\\n'");
  await has(/^shell-ready\s*$/);
  assert.equal(await count(), after);
  console.log('Three esbuild runs passed:', { before, after, profile });
}
