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
    const source = dialog.getByRole('textbox', {name:'命令原文'});
    assert.equal(await source.inputValue(), command);
    if (command === original) {
      await source.press('Meta+a');
      await source.press('ArrowRight');
      for (const digit of '3000') await source.press('Shift+ArrowLeft');
      assert.equal(await source.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '3000');
      await source.press('x');
      assert.equal(await source.inputValue(), original);
      const port = await source.evaluate(el => {
        const style = getComputedStyle(el);
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.font = style.font;
        return { x: parseFloat(style.paddingLeft) + canvas.measureText('lsof -i:30').width, y: el.clientHeight / 2 };
      });
      await source.dblclick({position:port});
      assert.equal(await source.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '3000');
      await dialog.getByRole('button', {name:'将选中文字设为参数'}).click();
      assert.equal(await dialog.getByRole('textbox', {name:'默认值'}).inputValue(), '3000');
      assert.ok(await dialog.getByRole('button', {name:'保存',exact:true}).isDisabled());
      await dialog.getByRole('textbox', {name:'参数名称'}).fill('端口');
      await dialog.screenshot({path:path.join(profile,'saved-command-parameter.png')});
    }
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
  assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.selectionEnd]), [multiline.length, multiline.length]);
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
  const checkSelection = async () => assert.deepEqual(await editor.evaluate(el =>
    [document.activeElement === el, el.selectionStart, el.selectionEnd, el.value.slice(el.selectionStart, el.selectionEnd)]),
    [true, original.indexOf('3000'), original.length, '3000']);
  await checkSelection();
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(profile,'saved-command-parameter-draft.png')});
  await page.keyboard.type('5173');
  assert.equal(await editor.inputValue(), edited);
  assert.equal(await blocks.count(), 0);
  assert.deepEqual(await commandsRun(profile), before);
  await page.keyboard.press('Enter');
  await pane.getByRole('group', {name:edited,exact:true}).getByLabel(/^退出 /).waitFor();
  assert.equal(await blocks.count(), 1);
  assert.deepEqual(await commandsRun(profile), [...before, edited]);
  await open.click();
  await search.fill('端口');
  await options.getByRole('option').click();
  assert.equal(await editor.inputValue(), original);
  await checkSelection();
  assert.equal(await blocks.count(), 1);
  assert.deepEqual(await commandsRun(profile), [...before, edited]);
  console.log('Parameter selection survived relaunch. Typing replaced only the default; recall selected 3000 again. Plain multiline recall and shell execution counts passed.', profile);
}

const revisedMultiline = "printf '%s\\n' '更新后的原文' \\\n  \"中文参数\"";
const renamed = '打印日志';

export async function editSavedCommands(page, profile) {
  const pane = focusedPane(page);
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const open = pane.getByRole('button', {name:'常用命令',exact:true});
  const search = pane.getByRole('combobox', {name:'搜索常用命令'});
  const dialog = page.getByRole('dialog', {name:'编辑常用命令'});
  const save = dialog.getByRole('button', {name:'保存',exact:true});
  const draft = 'echo 尚未执行的草稿';
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  const checkDraft = async () => {
    assert.equal(await editor.inputValue(), draft);
    assert.deepEqual(await editor.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]),
      [true, draft.length - 1, draft.length - 1]);
    assert.deepEqual(await commandsRun(profile), [original, multiline]);
  };
  const openEdit = async title => {
    await open.click();
    await search.fill(title);
    await pane.getByRole('button', {name:'编辑「' + title + '」',exact:true}).click();
    await dialog.waitFor();
  };
  await openEdit('多行打印');
  await dialog.getByRole('textbox', {name:'名称',exact:true}).fill(name);
  await save.click();
  await dialog.getByRole('alert').waitFor();
  await dialog.getByRole('textbox', {name:'名称',exact:true}).fill(renamed);
  await dialog.getByRole('textbox', {name:'命令原文'}).fill(revisedMultiline);
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await checkDraft();

  await openEdit(name);
  const source = dialog.getByRole('textbox', {name:'命令原文'});
  const defaultValue = dialog.getByRole('textbox', {name:'默认值'});
  await source.press('Meta+ArrowRight');
  for (const digit of '3000') await source.press('Shift+ArrowLeft');
  await page.keyboard.type('9191');
  assert.equal(await defaultValue.inputValue(), '9191');
  await source.fill('lsof -i:3000');
  await source.fill('lsof -nP -i:3000');
  assert.equal(await defaultValue.inputValue(), '3000');
  await defaultValue.fill('第一行\n第二行');
  const row = dialog.locator('.saved-parameter-fields');
  const geometry = () => row.evaluate(el => [...el.querySelectorAll('input,textarea,button')].map(field => {
    const box = field.getBoundingClientRect();
    return { y:box.y, height:box.height, line:getComputedStyle(field).lineHeight, padding:getComputedStyle(field).paddingTop };
  }));
  const [label, multilineValue, remove] = await geometry();
  assert.equal(label.y, multilineValue.y);
  assert.equal(label.y, remove.y);
  assert.ok(multilineValue.height > label.height);
  assert.equal(await source.inputValue(), 'lsof -nP -i:第一行\n第二行');
  await defaultValue.fill('8080');
  const [singleLabel, singleValue, singleRemove] = await geometry();
  assert.deepEqual(singleLabel, singleValue);
  assert.equal(singleValue.height, singleRemove.height);
  assert.equal(singleValue.y, singleRemove.y);
  assert.equal(await source.inputValue(), 'lsof -nP -i:8080');
  await dialog.getByRole('button', {name:'取消',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await checkDraft();

  await openEdit(name);
  assert.equal(await source.inputValue(), original);
  assert.equal(await defaultValue.inputValue(), '3000');
  await defaultValue.fill('5173');
  assert.equal(await source.inputValue(), edited);
  await dialog.screenshot({path:path.join(profile,'saved-command-edit.png')});
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await checkDraft();
}

export async function recallEditedCommand(page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  await page.keyboard.press('Meta+d');
  const pane = focusedPane(page);
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const open = pane.getByRole('button', {name:'常用命令',exact:true});
  const search = pane.getByRole('combobox', {name:'搜索常用命令'});
  const options = pane.getByRole('listbox', {name:'常用命令结果'}).getByRole('option');
  await open.click();
  await search.fill('多行打印');
  assert.equal(await options.count(), 0);
  await search.fill(renamed);
  assert.equal(await options.count(), 1);
  await options.click();
  assert.equal(await editor.inputValue(), revisedMultiline);
  await open.click();
  await search.fill('端口');
  assert.equal(await options.count(), 1);
  assert.equal(await options.locator('code').textContent(), edited);
  await search.press('ArrowRight');
  assert.equal(await editor.inputValue(), edited);
  assert.deepEqual(await editor.evaluate(el => [el === document.activeElement, el.value.slice(el.selectionStart, el.selectionEnd)]), [true, '5173']);
  const blocks = pane.locator('.command-frame');
  assert.equal(await blocks.count(), 0);
  assert.deepEqual(await commandsRun(profile), [original, multiline]);
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(profile,'saved-command-edited-default.png')});
  await page.keyboard.press('Enter');
  await pane.getByRole('group', {name:edited,exact:true}).getByLabel(/^退出 /).waitFor();
  assert.equal(await blocks.count(), 1);
  assert.deepEqual(await commandsRun(profile), [original, multiline, edited]);
  console.log('Saved-command rename, source edit, collision, cancel, draft and cursor retention, persistent default and one real execution passed.', profile);
}

const multiCommand = "printf '%s → %s\\n' '2222' 'staging'";
const multiTitle = '打印端口和主机';

export async function saveMultipleParameters(page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  const pane = focusedPane(page);
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  await editor.fill(multiCommand);
  await editor.press('Enter');
  await pane.getByRole('group', {name:multiCommand,exact:true}).getByLabel('退出 0').waitFor();
  await editor.press('Meta+ArrowUp');
  await page.keyboard.press('Enter');
  await pane.getByRole('menuitem', {name:'存为常用命令'}).click();
  const dialog = page.getByRole('dialog', {name:'存为常用命令'});
  await dialog.getByRole('textbox', {name:'名称',exact:true}).fill(multiTitle);
  const source = dialog.getByRole('textbox', {name:'命令原文'});
  const add = dialog.getByRole('button', {name:'将选中文字设为参数'});
  async function select(value) {
    await source.press('Meta+a');
    await source.press('ArrowLeft');
    for (let i = 0; i < multiCommand.indexOf(value); i++) await source.press('ArrowRight');
    for (const char of value) await source.press('Shift+ArrowRight');
  }
  for (const [value,label] of [['staging','主机'],['2222','端口']]) {
    await select(value);
    await add.click();
    await page.keyboard.insertText(label);
  }
  await select('222');
  assert.ok(await add.isDisabled());
  const fields = dialog.locator('.saved-parameter-fields');
  assert.deepEqual(await fields.locator('input').evaluateAll(items => items.map(i => i.value)), ['端口','主机']);
  const first = fields.first().getByRole('textbox', {name:'默认值'});
  await first.fill('8');
  assert.equal(await fields.last().locator('textarea').inputValue(), 'staging');
  await first.fill('2222');
  await dialog.screenshot({path:path.join(profile,'saved-command-multi-parameters.png')});
  await dialog.getByRole('button', {name:'保存',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.evaluate(() => localStorage.setItem('reipanel.terminal.savedCommand.旧版端口',
    '\0parameter:' + JSON.stringify({command:'lsof -i:3000',parameter:{label:'端口',start:8,end:12}})));
}

export async function recallMultipleParameters(page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  await page.keyboard.press('Meta+d');
  const pane = focusedPane(page);
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const selected = () => editor.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
  async function recall(title) {
    await pane.getByRole('button', {name:'常用命令',exact:true}).click();
    const search = pane.getByRole('combobox', {name:'搜索常用命令'});
    await search.fill(title);
    await search.press('ArrowRight');
  }
  await recall('旧版端口');
  assert.equal(await selected(), '3000');
  await recall(multiTitle);
  assert.equal(await selected(), '2222');
  await page.keyboard.type('22');
  await editor.press('Tab');
  assert.equal(await selected(), 'staging');
  await page.keyboard.type('staging-server-01');
  await editor.press('Shift+Tab');
  assert.equal(await selected(), '22');
  await page.keyboard.type('12345');
  await editor.press('Tab');
  assert.equal(await selected(), 'staging-server-01');
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(profile,'saved-command-multi-tab.png')});
  const updated = multiCommand.replace('2222','12345').replace('staging','staging-server-01');
  assert.equal(await editor.inputValue(), updated);
  assert.equal(await pane.locator('.command-frame').count(), 0);
  assert.deepEqual(await commandsRun(profile), [multiCommand]);
  await editor.press('Enter');
  await pane.getByRole('group', {name:updated,exact:true}).getByLabel('退出 0').waitFor();
  assert.deepEqual(await commandsRun(profile), [multiCommand,updated]);
  await recall(multiTitle);
  await editor.press('Escape');
  await pane.locator('.entry-parameter-hint').waitFor({state:'hidden'});
  await editor.fill('rei_build bu');
  await editor.press('Tab');
  await pane.getByRole('option', {name:'build-debug',exact:true}).waitFor();
  assert.deepEqual(await commandsRun(profile), [multiCommand,updated]);
  console.log('Multi-parameter mark, relaunch, forward/back replacement, legacy recall and regular Tab completion passed.', profile);
}
