import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile, unlink, readFile } from 'node:fs/promises';

export async function verifyEditorArrows(page, profile, userShell) {
  await page.getByRole('navigation').getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane:visible').first();
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  const check = async (text, cursor = text.length) => {
    await page.waitForFunction(({text,cursor}) => {
      const el = document.querySelector('.terminal-pane:not([hidden]) .entry-line textarea');
      return el === document.activeElement && el?.value === text && el.selectionStart === cursor && el.selectionEnd === cursor;
    }, {text,cursor}, {timeout:3500});
  };
  await pane.locator('.xterm').waitFor();
  if (!userShell) {
    await editor.waitFor({timeout:3500});
    await pane.getByText('正在启动 zsh…',{exact:true}).waitFor();
    await editor.fill('ls');
    await page.screenshot({path:path.join(profile,'arrows-startup.png')});
    await editor.press('ArrowUp');
    await writeFile(path.join(profile,'startup-ready'), '');
  } else {
    await editor.fill('fc -p "$REI_EDITOR_FIXTURE/history"');
    await editor.press('Enter');
    await pane.getByRole('group',{name:'fc -p "$REI_EDITOR_FIXTURE/history"'}).getByLabel('退出 0').waitFor();
    await editor.fill('ls');
    await editor.press('ArrowUp');
  }
  await check('lsof -i:3000');
  await page.screenshot({path:path.join(profile,'arrows-history.png')});
  await page.keyboard.press('ArrowUp');
  await check('ls -al');
  await page.keyboard.press('ArrowDown');
  await check('lsof -i:3000');
  await page.keyboard.press('ArrowDown');
  await check('ls');
  await page.screenshot({path:path.join(profile,'arrows-draft.png')});
  assert.equal(await pane.locator('.entry-suggestion-suffix').count(),0);
  await editor.press('ArrowLeft');
  await editor.press('ArrowUp');
  await check('lsof -i:3000');
  await editor.press('ArrowDown');
  await check('ls',1);
  await editor.fill('');
  await editor.press('ArrowUp');
  await check('print unrelated');
  await editor.press('ArrowDown');
  await check('');
  await editor.fill('lsof -i:30009');
  await editor.press('ArrowUp');
  await check('lsof -i:30009');
  await editor.press('ArrowLeft');
  await editor.press('ArrowUp');
  await check('lsof -i:30009',12);
  // Observe the caret after zsh's asynchronous no-match reply as well.
  await page.waitForTimeout(250);
  await check('lsof -i:30009',12);
  await editor.press('ArrowDown');
  await check('lsof -i:30009',12);
  await editor.fill('print recent-command');
  await editor.press('Enter');
  await pane.getByRole('group',{name:'print recent-command',exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill('ls');
  await editor.press('ArrowUp');
  await check('lsof -i:3000');
  await editor.press('ArrowDown');
  await check('ls');
  await editor.fill('print first\nprint second');
  await editor.press('ArrowUp');
  assert.ok(await editor.evaluate(el => el.selectionStart <= el.value.indexOf('\n')));
  await editor.press('ArrowDown');
  assert.ok(await editor.evaluate(el => el.selectionStart > el.value.indexOf('\n')));
  if (!userShell) {
    await unlink(path.join(profile,'startup-ready'));
    await page.keyboard.press('Meta+t');
    const next = page.locator('.terminal-pane:visible');
    await next.getByText('正在启动 zsh…',{exact:true}).waitFor();
    const entry = next.getByRole('textbox',{name:'命令编辑器'});
    await entry.fill('print started >> "$ZDOTDIR/early-result"');
    await entry.press('Enter');
    await next.getByText('等待 zsh 就绪后执行…').waitFor();
    await assert.rejects(readFile(path.join(profile,'early-result')), {code:'ENOENT'});
    await writeFile(path.join(profile,'startup-ready'), '');
    await next.getByRole('group',{name:'print started >> "$ZDOTDIR/early-result"'}).getByLabel('退出 0').waitFor();
    assert.equal(await readFile(path.join(profile,'early-result'),'utf8'),'started\n');
    await writeFile(path.join(profile,'startup-question'), '');
    await page.keyboard.press('Meta+t');
    await next.locator('.xterm-rows').filter({hasText:'startup-question'}).waitFor();
    await entry.fill('print preserved');
    await next.locator('.terminal-surface').click();
    await page.keyboard.type('answered');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '命令编辑器');
    assert.equal(await readFile(path.join(profile,'startup-answer'),'utf8'),'answered\n');
    assert.equal(await entry.inputValue(),'print preserved');
  }
  console.log('Passed startup, prefix history, draft restoration, misses, second prompt and multiline arrows.',profile);
}
