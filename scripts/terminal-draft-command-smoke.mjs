import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { utimes, writeFile } from 'node:fs/promises';

export const projectDescription = '用这个项目配置的脚本运行类型检查';
export const description = '找出当前仓库最近一天改过的 TypeScript 文件';
export const oneDay = "find . -name .git -prune -o -type f -name '*.ts' -mtime -1d -print";

export async function verifyCommandDraft({page, pane, editor, repo, runs, backend, output}) {
  const initialRequests = backend.count();
  for (const [name,hours] of [['today.ts',2],['two-days.ts',48],['four-days.ts',96],['notes.md',2]]) {
    const file = path.join(repo,name);
    await writeFile(file,'');
    const time = new Date(Date.now() - hours*3600000);
    await utimes(file,time,time);
  }
  const draft = 'printf UNSENT_COMMAND_DRAFT';
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  const cursor = () => editor.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]);
  const before = await runs(), start = await cursor(), count = await pane.locator('.command-frame').count();
  const dialog = page.getByRole('dialog',{name:'起草命令',exact:true});
  const open = async (request = description) => {
    await pane.getByRole('button',{name:'起草命令'}).click();
    const model = dialog.getByRole('combobox',{name:/^模型/});
    await model.locator('option:checked').filter({hasText:'draft-test-model'}).waitFor({state:'attached'});
    assert.equal(await dialog.getByRole('combobox',{name:/思考强度/}).inputValue(),'low');
    const descriptionField = dialog.getByRole('textbox',{name:'描述你想做什么'});
    await descriptionField.fill(request);
    await descriptionField.press('Enter');
  };
  const trust = page.getByRole('dialog',{name:'信任此目录？'});
  await open();
  assert.equal(await trust.locator('.block-ai-command').innerText(),repo);
  await trust.getByRole('button',{name:'取消'}).click();
  assert.equal(await editor.inputValue(),draft);
  assert.deepEqual(await cursor(),start);
  await assert.rejects(page.evaluate(({cwd, question}) => window.reiPanel.ai.request({
    kind:'draftCommand',requestId:crypto.randomUUID(),cwd,question,
  }), {cwd:repo, question:description}), /请先信任/);
  assert.equal(backend.count(),initialRequests);
  await open();
  await trust.getByRole('button',{name:'信任并继续'}).click();
  await dialog.locator('.ai-command-suggestion').nth(1).waitFor();
  assert.deepEqual(await dialog.locator('pre').allTextContents(),['pwd',oneDay]);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.deepEqual(await cursor(),start);
  assert.equal(await editor.inputValue(),draft);
  await open();
  await dialog.locator('.ai-command-suggestion').nth(1).waitFor();
  assert.deepEqual(await dialog.locator('pre').allTextContents(),['pwd',oneDay]);
  await dialog.screenshot({path:path.join(output,'natural-command-preview.png')});
  const followup = dialog.getByRole('textbox',{name:'追问'});
  await followup.fill('把刚才的时间范围改成三天');
  await followup.press('Enter');
  const revised = dialog.locator('.chat-turn').nth(1);
  const threeDays = oneDay.replace('-1d','-3d');
  await revised.locator('.ai-command-suggestion').waitFor();
  assert.equal(await revised.locator('pre').innerText(),threeDays);
  assert.deepEqual(await dialog.locator('.chat-turn').first().locator('pre').allTextContents(),['pwd',oneDay]);
  assert.deepEqual(await runs(),before);
  await dialog.screenshot({path:path.join(output,'draft-command-followup.png')});
  await revised.getByRole('button',{name:'填入草稿'}).click();
  assert.equal(await editor.inputValue(),threeDays);
  assert.deepEqual(await runs(),before);
  assert.equal(await pane.locator('.command-frame').count(),count);
  // Reopen a fresh draft and verify manual editing still works after accepting a revision.
  await open();
  await dialog.locator('.ai-command-suggestion').nth(1).getByRole('button',{name:'填入草稿'}).click();
  assert.equal(await editor.inputValue(),oneDay);
  await editor.evaluate(el => {
    const digit = el.value.indexOf('-1d') + 1;
    el.setSelectionRange(digit,digit+1);
  });
  await page.keyboard.type('3');
  assert.equal(await editor.inputValue(),threeDays);
  assert.deepEqual(await runs(),before);
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(output,'natural-command-edited.png')});
  await editor.press('Enter');
  await pane.getByRole('group',{name:threeDays,exact:true}).getByLabel('退出 0').waitFor();
  assert.deepEqual(await runs(),[...before,threeDays]);
  const rows = await pane.locator('.xterm-rows').innerText();
  for (const name of ['today.ts','two-days.ts']) assert.ok(rows.includes('./'+name),name);
  for (const name of ['four-days.ts','notes.md']) assert.ok(!rows.includes('./'+name),name);
  assert.equal(backend.count(),initialRequests + 4);
  const script = 'typecheck-' + randomUUID().slice(0,8);
  await writeFile(path.join(repo,'package.json'),JSON.stringify({scripts:{[script]:'tsc --noEmit'}}));
  const after = await runs();
  await open(projectDescription);
  assert.equal(await dialog.locator('pre').innerText(),'npm run ' + script);
  await dialog.getByText('已查阅的项目路径（2）').click();
  await dialog.getByText('上下文规则（4）').click();
  const paths = await dialog.locator('details code').allTextContents();
  assert.ok(paths.includes('package.json') && paths.includes('.'));
  assert.equal(paths.filter(name => name.endsWith('/AGENTS.md')).length,4);
  await dialog.screenshot({path:path.join(output,'natural-command-project.png')});
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.deepEqual(await runs(),after);
  console.log('Project draft: four rule layers, directory listing and file reading returned the generated script name.');
  console.log('Draft: cancelled trust and preview preserved cursor; selected model and directory matched; only the edited three-day command ran.');
}
