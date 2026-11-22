import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function verifyDraftSyntax(app, page, profile) {
  const directory = './工程资料/版本归档/日常开发工作区/接口验收/本地构建输出/测试目录/开发草稿|第一版';
  const original = `cat -- '${directory}/构建记录.txt' |\n  tee "$PWD/实际输出.txt"`;
  const final = original.replace('开发草稿', '发布终稿');
  const suffix = ' && print 灰字建议';
  await writeFile(path.join(profile, 'suggestion'), original + suffix);
  const folder = path.join(profile, directory.replace('开发草稿', '发布终稿'));
  await mkdir(folder, {recursive:true});
  const contents = '中文路径、引号内的竖线、真正的管道都通过。\n';
  await writeFile(path.join(folder, '构建记录.txt'), contents);

  await page.getByRole('navigation').getByRole('button', {name:'终端', exact:true}).click();
  await page.keyboard.press('Meta+d');
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const colors = pane.locator('.entry-draft-colors');
  const dock = pane.locator('.terminal-command-editor');
  const divider = page.getByRole('separator', {name:'调整窗格宽度'});
  for (let i = 0; i < 3; i++) await divider.press('ArrowRight');
  const run = async text => {
    await editor.fill(text);
    const old = await editor.elementHandle();
    await editor.press('Enter');
    await page.waitForFunction(el => !el.isConnected, old);
    await old.dispose();
    await editor.waitFor();
  };
  await run('cd "$REI_EDITOR_FIXTURE" && print -s -- "$(<suggestion)"');

  const tokens = () => colors.locator('[data-syntax]').evaluateAll(els => els.map(el =>
    [el.textContent, el.dataset.syntax, getComputedStyle(el).color]));
  await editor.pressSequentially('rei_build build-release');
  const typed = await tokens();
  await editor.fill('rei_build bu');
  await editor.press('Tab');
  await pane.getByRole('option', {name:'build-release',exact:true}).click();
  assert.equal((await editor.inputValue()).trimEnd(), 'rei_build build-release');
  assert.deepEqual(await tokens(), typed);
  await run(await editor.inputValue());
  await editor.press('Control+r');
  await pane.getByRole('textbox', {name:'搜索命令历史'}).fill('rei_build release');
  await pane.getByRole('option', {name:'rei_build build-release',exact:true}).waitFor();
  await page.keyboard.press('ArrowRight');
  assert.equal((await editor.inputValue()).trimEnd(), 'rei_build build-release');
  assert.deepEqual(await tokens(), typed);

  const previousClipboard = await app.evaluateHandle(async ({clipboard, ClipboardItem}) =>
    Promise.all((await clipboard.read()).map(async item => new ClipboardItem(Object.fromEntries(
      await Promise.all(item.types.map(async type => [type, await item.getType(type)])))))));
  try {
    await editor.press('Meta+a');
    await app.evaluate(({clipboard}, text) => clipboard.writeText(text), original);
    await editor.press('Meta+v');
    await colors.locator('.entry-suggestion-suffix').waitFor();
  } finally {
    await app.evaluate(({clipboard}, items) => items.length ? clipboard.write(items) : clipboard.clear(), previousClipboard);
    await previousClipboard.dispose();
  }
  assert.equal(await editor.inputValue(), original);
  assert.equal(await colors.textContent(), original + suffix);
  const string = colors.locator('[data-syntax=string]').filter({hasText:'开发草稿'});
  const pipe = colors.locator('[data-syntax=operator]').filter({hasText:/^\|$/});
  const ink = el => getComputedStyle(el).color;
  assert.notEqual(await pipe.evaluate(ink), await string.evaluate(ink));
  assert.notEqual(await colors.locator('.entry-suggestion-suffix').evaluate(ink), await pipe.evaluate(ink));
  assert.equal(await colors.locator('[data-syntax=variable]').textContent(), '$PWD');
  assert.ok(await string.evaluate(el => el.getClientRects().length > 1), 'Quoted path must soft wrap');
  await dock.screenshot({path:path.join(profile, 'draft-syntax-suggestion.png'), caret:'initial'});

  // Hit-test the actual colored glyph in the native textarea, then extend its selection by keyboard.
  const point = await string.evaluate(el => {
    const offset = el.textContent.indexOf('开发草稿');
    const range = document.createRange();
    range.setStart(el.firstChild, offset); range.setEnd(el.firstChild, offset + 1);
    const box = range.getBoundingClientRect();
    return {x:box.x + 1, y:box.y + box.height / 2};
  });
  await page.mouse.click(point.x, point.y);
  const start = original.indexOf('开发草稿');
  assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.selectionEnd]), [start,start]);
  for (const _ of '开发草稿') await editor.press('Shift+ArrowRight');
  assert.equal(await editor.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '开发草稿');
  await dock.screenshot({path:path.join(profile, 'draft-syntax-selection.png'), caret:'initial'});
  await page.keyboard.insertText('发布终稿');
  assert.equal(await editor.inputValue(), final);
  assert.equal(await colors.textContent(), final);
  assert.equal(await editor.evaluate(el => el.selectionStart), start + '发布终稿'.length);
  const finalTokens = await tokens();
  await editor.press('Enter');
  await pane.getByRole('group', {name:final, exact:true}).waitFor();
  await editor.waitFor();
  assert.equal(await readFile(path.join(profile, '实际输出.txt'), 'utf8'), contents);
  await editor.press('Control+r');
  await pane.getByRole('textbox', {name:'搜索命令历史'}).fill('cat 发布终稿 tee');
  await pane.getByRole('option').filter({hasText:'发布终稿'}).waitFor();
  await page.keyboard.press('ArrowRight');
  assert.equal(await editor.inputValue(), final);
  assert.deepEqual(await tokens(), finalTokens);
  console.log('Passed syntax colors, completion/history, clipboard paste, soft wrap, native caret and CJK selection, and exact shell command/output.', profile);
}
