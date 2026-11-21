import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

export async function verifyBlockReedit(page, profile) {
  const dir = path.join(profile, 'builds');
  await mkdir(dir);
  await writeFile(path.join(dir, '入口.ts'), 'export const message: string = "compiled";');
  const esbuild = createRequire(import.meta.url).resolve('esbuild');
  await writeFile(path.join(dir, 'build.cjs'), [
    "const [outfile, entry] = process.argv.slice(2);",
    "require('node:fs').appendFileSync('runs', JSON.stringify([outfile, entry]) + '\\n');",
    'try {',
    '  require(' + JSON.stringify(esbuild) + ').buildSync({ entryPoints: [entry], outfile, logLevel: "silent" });',
    '  console.log("构建成功", outfile);',
    '} catch (error) { console.error(error.errors[0].text); process.exitCode = 1; }',
  ].join('\n'));

  const nav = page.getByRole('navigation');
  await nav.getByRole('button', {name:'终端', exact:true}).click();
  const pane = page.locator('.terminal-pane:visible').first();
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const blocks = pane.locator('.command-frame');
  const rows = pane.locator('.xterm-rows > div');
  const runs = async () => (await readFile(path.join(dir, 'runs'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  const command = (outfile, entry) => "node build.cjs '" + outfile + "' \\\n  \"" + entry + '"';
  const failed = command('开发 构建.js', '缺少.ts');
  const second = command('测试 构建.js', '入口.ts');
  const fixed = command('开发 构建.js', '入口.ts');
  const send = async (text, index, status) => {
    await editor.fill(text);
    await editor.press('Enter');
    await blocks.nth(index).getByLabel('退出 ' + status, {exact:true}).waitFor();
    await editor.waitFor();
  };
  await send('cd ' + JSON.stringify(dir), 0, 0);
  await send(failed, 1, 1);
  await send(second, 2, 0);
  const diagnostic = rows.filter({hasText:'Could not resolve "缺少.ts"'});
  await diagnostic.waitFor();
  const originalOutput = await diagnostic.innerText();
  const expectedRuns = [['开发 构建.js','缺少.ts'], ['测试 构建.js','入口.ts']];
  assert.deepEqual(await runs(), expectedRuns);

  const draft = 'print "尚未提交的草稿"';
  await editor.fill(draft);
  await page.keyboard.press('Meta+ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.equal(await blocks.nth(1).getAttribute('data-selected'), 'true');
  await page.keyboard.press('Enter');
  const menu = pane.getByRole('menuitem', {name:'重新编辑', exact:true});
  await menu.waitFor();
  await page.screenshot({path:path.join(profile, 'block-reedit-menu.png')});
  await menu.click();
  const checkDraft = async () => {
    assert.equal(await editor.inputValue(), failed);
    assert.deepEqual(await editor.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, failed.length, failed.length]);
    assert.equal(await blocks.count(), 3);
  };
  await checkDraft();
  await page.keyboard.press('Meta+z');
  assert.equal(await editor.inputValue(), draft);

  await page.keyboard.press('Meta+ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Meta+i');
  await checkDraft();
  // Replace just the last quoted argument, leaving the quotes and line break intact.
  await page.keyboard.press('ArrowLeft');
  for (const ch of '缺少.ts') await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.insertText('入口.ts');
  assert.equal(await editor.inputValue(), fixed);
  assert.equal(await blocks.count(), 3);
  assert.deepEqual(await runs(), expectedRuns);
  await page.screenshot({path:path.join(profile, 'block-reedit-draft.png')});
  await page.keyboard.press('Enter');
  await blocks.nth(3).getByLabel('退出 0', {exact:true}).waitFor();
  assert.equal(await blocks.count(), 4);
  await rows.filter({hasText:'构建成功 开发 构建.js'}).waitFor();
  assert.deepEqual(await runs(), [...expectedRuns, ['开发 构建.js','入口.ts']]);
  assert.match(await readFile(path.join(dir, '开发 构建.js'), 'utf8'), /compiled/);
  assert.equal(await diagnostic.innerText(), originalOutput);
  await blocks.nth(1).getByLabel('退出 1', {exact:true}).waitFor();
  await page.screenshot({path:path.join(profile, 'block-reedit-result.png')});
  console.log('Block menu, Command-I, Command-Z and real esbuild failure/retry passed.', profile);
}
