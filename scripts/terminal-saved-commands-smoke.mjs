import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const original = 'lsof -i:3000';
const name = '查端口占用';
const edited = 'lsof -i:5173';
const multiline = "printf '%s\\n' \"中文 路径\" \\\n  '第二行|保留'";
const focusedPane = page => page.locator('.terminal-pane[data-focused=true]:visible');
const commandsRun = async profile => (await readFile(path.join(profile, 'saved-runs'), 'utf8')).split('\0').slice(0, -1);

export async function saveCommands(page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  const pane = focusedPane(page);
  const id = await pane.getAttribute('data-session-id');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  for (const [command, title] of [[original, name], [multiline, '多行打印']]) {
    await editor.fill(command);
    await editor.press('Enter');
    await pane.getByRole('group', {name:command,exact:true}).getByLabel(/^退出 /).waitFor();
    await editor.press('Meta+ArrowUp');
    await page.keyboard.press('Enter');
    await pane.getByRole('menuitem', {name:'存为常用命令'}).click();
    const dialog = page.getByRole('dialog', {name:'存为常用命令'});
    await dialog.getByRole('textbox', {name:'名称'}).fill(title);
    assert.equal(await dialog.locator('pre').textContent(), command);
    if (command === original) await dialog.screenshot({path:path.join(profile,'save-command.png')});
    await dialog.getByRole('button', {name:'保存',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  }
  assert.deepEqual(await commandsRun(profile), [original, multiline]);
  return id;
}

export async function recallCommands(page, profile, previousPane) {
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  await page.keyboard.press('Meta+d');
  const pane = focusedPane(page);
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  assert.notEqual(await pane.getAttribute('data-session-id'), previousPane);
  const open = pane.getByRole('button', {name:'常用命令',exact:true});
  const search = pane.getByRole('combobox', {name:'搜索常用命令'});
  const options = pane.getByRole('listbox', {name:'常用命令结果'});
  const blocks = pane.locator('.command-frame');
  const before = [original, multiline];
  assert.equal(await blocks.count(), 0);
  await open.click();
  await search.fill('第二行|保留');
  await options.getByRole('option').click();
  assert.equal(await editor.inputValue(), multiline);
  await open.click();
  await search.fill('端口');
  assert.equal(await options.getByRole('option').count(), 1);
  assert.ok((await options.getByRole('option').innerText()).includes(original));
  await search.press('Enter');
  await search.press('Enter');
  assert.ok(await search.isVisible());
  assert.equal(await editor.inputValue(), multiline);
  await pane.locator('.terminal-entry-slot').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(profile,'saved-command-search.png')});
  await search.press('ArrowRight');
  assert.equal(await editor.inputValue(), original);
  assert.ok(await editor.evaluate(el => el === document.activeElement && el.selectionEnd === el.value.length));
  for (const digit of '3000') await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('5173');
  assert.equal(await editor.inputValue(), edited);
  assert.equal(await blocks.count(), 0);
  assert.deepEqual(await commandsRun(profile), before);
  await page.keyboard.press('Enter');
  await pane.getByRole('group', {name:edited,exact:true}).getByLabel(/^退出 /).waitFor();
  assert.equal(await blocks.count(), 1);
  assert.deepEqual(await commandsRun(profile), [...before, edited]);
  console.log('Saved commands survived a normal quit and relaunch. Both searches, verbatim multiline insertion and one edited execution passed.', profile);
}
