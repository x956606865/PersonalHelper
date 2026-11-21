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
  const picker = pane.getByRole('combobox', { name: '选择命令块' });
  const btn = name => pane.getByRole('button', { name, exact: true });
  const send = async text => {
    await pane.locator('textarea:focus').waitFor();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const select = command => picker.selectOption({label:command});
  const status = pane.locator('.block-status');
  const has = async text => rows.filter({hasText:text}).first().waitFor();
  await send('cd ' + JSON.stringify(dir));
  const commands = ['one','two','watch'].map(mode => 'npm run build:' + mode);
  for (const cmd of commands) {
    await send(cmd);
    await picker.locator('option', {hasText:cmd}).waitFor({state:'attached'});
    if (cmd !== commands[2]) await status.filter({hasText:'退出 0'}).waitFor();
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
  await select(commands[0]);
  await btn('折叠块输出').click();
  await rows.filter({hasText:'original-one'}).waitFor({state:'detached'});
  // Changing the font makes xterm reflow the grid while the first block is folded.
  for (const [key, size] of [['Meta+Equal', '15px'], ['Meta+0', '14px']]) {
    await page.keyboard.press(key);
    await page.waitForFunction(size => getComputedStyle(document.querySelector('.xterm-rows')).fontSize === size, size);
    assert.equal(await rows.filter({hasText:'original-one'}).count(), 0);
  }
  await select(commands[1]);
  await btn('在块内搜索').click();
  const local = pane.getByRole('textbox', {name:'搜索当前块输出'});
  await local.fill('BUILD-CHECK');
  await pane.locator('.block-search output').filter({hasText:'1/1'}).waitFor();
  await local.fill('rebuild 1');
  await pane.locator('.block-search output').filter({hasText:'无匹配'}).waitFor();
  await local.fill('original-one');
  await pane.locator('.block-search output').filter({hasText:'无匹配'}).waitFor();
  await local.fill('BUILD-CHECK');
  await page.screenshot({path:path.join(profile,'block-search.png')});
  await btn('清空块输出').click();
  assert.equal(await status.innerText(),'退出 0');
  await select(commands[0]);
  await btn('展开 · ' + commands[0]).click();
  await has('original-one');
  await has('BUILD-CHECK one');
  await btn('折叠块输出').click();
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
  await select(commands[2]);
  await status.filter({hasText:'退出 130'}).waitFor();
  const after = await count();
  await page.screenshot({path:path.join(profile,'block-cleared.png')});
  await send("printf 'shell-ready\\n'");
  await has(/^shell-ready\s*$/);
  assert.equal(await count(), after);
  console.log('Three esbuild runs passed:', { before, after, profile });
}
