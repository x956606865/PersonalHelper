import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

export async function verifyTerminalEditor(app, page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端', exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const rows = pane.locator('.xterm-rows > div');
  const dock = pane.locator('.terminal-entry-slot');
  const ready = async () => {
    await editor.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '命令编辑器');
  };
  const send = async cmd => {
    await ready(); await page.keyboard.insertText(cmd); await page.keyboard.press('Enter');
  };
  await ready();
  const shell = await pane.getAttribute('data-session-id');
  const bounds = await pane.boundingBox();
  const dockBottom = async () => { const r = await dock.boundingBox(); return Math.round(r.y + r.height); };
  const bottom = await dockBottom();
  assert.ok(Math.abs(bounds.y + bounds.height - bottom) < 15);
  const project = path.join(profile, 'editor-demo');
  await mkdir(project);
  const compiler = createRequire(import.meta.url).resolve('esbuild/bin/esbuild');
  await writeFile(path.join(project,'package.json'), JSON.stringify({
    name:'editor-demo', version:'1.0.0', scripts:{build: JSON.stringify(compiler) + ' app.ts --bundle --outfile=dist/app.js --analyze'},
  }));
  await writeFile(path.join(project,'app.ts'), "export const message: string = 'Hello';");
  await send('cd ' + JSON.stringify(project));
  await send('npm run build');
  await ready();
  assert.match(await readFile(path.join(project,'dist/app.js'),'utf8'), /Hello|app/);
  await send('ls dist');
  await ready();
  const line1 = "printf '%s\\n' '第一行' > editor-result";
  await page.keyboard.insertText(line1);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.insertText("printf '%s\\n' '替换我' >> editor-result");
  const replacement = line1 + "\nprintf '%s\\n' '中文 edited' >> editor-result";
  const savedClipboard = await app.evaluateHandle(async ({clipboard, ClipboardItem}) => {
    const items = await clipboard.read();
    return Promise.all(items.map(async item => new ClipboardItem(Object.fromEntries(
      await Promise.all(item.types.map(async type => [type, await item.getType(type)])),
    ))));
  });
  try {
    const line = rows.filter({hasText:/^app\.js\s*$/}).last();
    const glyphs = await line.evaluate(el => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const r = document.createRange(); r.setStart(text, 0); r.setEnd(text, 1);
      const box = r.getBoundingClientRect();
      return { x: box.left, y: box.top + box.height / 2, width: box.width };
    });
    await page.mouse.move(glyphs.x + 1, glyphs.y);
    await page.mouse.down();
    await page.mouse.move(glyphs.x + glyphs.width * 6, glyphs.y, {steps:6});
    await page.mouse.up();
    await ready();
    await page.keyboard.press('Meta+c');
    assert.equal((await app.evaluate(({clipboard}) => clipboard.readText())).trim(), 'app.js');
    assert.ok((await editor.inputValue()).includes('替换我'));
    await editor.click();
    await page.keyboard.press('Meta+a');
    await app.evaluate(({clipboard}, text) => clipboard.writeText(text), replacement);
    await page.keyboard.press('Meta+v');
    await page.waitForFunction(text => document.activeElement.value === text, replacement);
  } finally {
    await app.evaluate(({clipboard}, items) => items.length ? clipboard.write(items) : clipboard.clear(), savedClipboard);
    await savedClipboard.dispose();
  }
  assert.equal(await editor.inputValue(), replacement);
  assert.equal(await dockBottom(), bottom);
  await assert.rejects(readFile(path.join(project,'editor-result')), {code:'ENOENT'});
  await page.screenshot({path:path.join(profile,'docked-editor.png')});
  await page.keyboard.press('Enter');
  await ready();
  assert.equal(await readFile(path.join(project,'editor-result'),'utf8'), '第一行\n中文 edited\n');

  const long = "/usr/bin/jot -w 'compile-module-%03d' 180";
  await send(long); await ready();
  await page.keyboard.insertText("printf 'saved-%s\\n' draft");
  const grid = await pane.locator('.terminal-surface').boundingBox();
  await page.mouse.move(grid.x + 120, grid.y + grid.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -900);
  const sticky = pane.getByRole('button',{name:long,exact:true});
  await sticky.waitFor();
  const firstVisible = await rows.first().innerText();
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('-ok');
  assert.equal(await rows.first().innerText(), firstVisible);
  assert.equal(await dockBottom(), bottom);
  await page.screenshot({path:path.join(profile,'editor-scrollback.png')});
  await sticky.click();
  await rows.filter({hasText:/^compile-module-001\s*$/}).waitFor();
  assert.equal(await editor.inputValue(), "printf 'saved-%s\\n' draft-ok");
  await editor.click();
  await page.keyboard.press('Enter');
  await rows.filter({hasText:/^saved-draft-ok\s*$/}).waitFor();
  await ready();

  await send("read -r response; printf 'reply-%s\\n' \"$response\"");
  await editor.waitFor({state:'detached'});
  await page.keyboard.type('from-pty');
  await page.keyboard.press('Enter');
  await rows.filter({hasText:/^reply-from-pty\s*$/}).waitFor();
  await send('vim -u NONE -n editor-result');
  await editor.waitFor({state:'detached'});
  await rows.filter({hasText:'中文 edited'}).first().waitFor();
  await page.keyboard.type(':q!'); await page.keyboard.press('Enter'); await ready();
  assert.equal(await pane.getAttribute('data-session-id'), shell);
  await send("(sleep 0.4; printf 'background-%s\\n' visible) &");
  await ready();
  await page.keyboard.insertText('retained draft');
  await rows.filter({hasText:/background-visible/}).last().waitFor();
  assert.equal(await editor.inputValue(), 'retained draft');
  console.log('Multiline input used macOS Command+V');
  console.log('Pinned editor passed: multiline draft, stable dock and scroll position, sticky command, foreground input and Vim.', profile);
}

export async function verifyEditorShellKeys(page, profile, userShell) {
  await page.getByRole('navigation').getByRole('button', {name:'终端', exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const search = pane.getByRole('textbox', {name:'搜索命令历史'});
  const ready = () => page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '命令编辑器');
  const caret = () => editor.evaluate(el => [el.selectionStart, el.selectionEnd]);
  const fillAt = async (text, start, end = start) => {
    await editor.fill(text);
    await editor.evaluate((el, [s,e]) => el.setSelectionRange(s,e), [start,end]);
  };
  if (userShell) {
    await editor.waitFor({timeout:90000});
    await editor.fill(' source "$REI_EDITOR_FIXTURE/editor-setup.zsh"');
    await page.keyboard.press('Enter');
  }
  await ready();
  await editor.fill('cd "$REI_EDITOR_FIXTURE"');
  await page.keyboard.press('Enter'); await ready();
  const file = '构建 结果.txt';
  await writeFile(path.join(profile,file), 'ok');
  const prefix = "print -r -- '🍎' 构";
  const suffix = ' > completion-result';
  await fillAt(prefix + suffix, prefix.length);
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.activeElement?.value?.includes('结果.txt'));
  const completed = await editor.inputValue();
  assert.ok(completed.endsWith(suffix));
  assert.ok((await caret())[0] <= completed.length - suffix.length + 1);
  await page.keyboard.insertText(' 继续编辑');
  await assert.rejects(readFile(path.join(profile,'completion-result')), {code:'ENOENT'});
  await page.keyboard.press('Enter'); await ready();
  assert.equal(await readFile(path.join(profile,'completion-result'),'utf8'), '🍎 构建 结果.txt 继续编辑\n');

  await editor.fill('rei_build bu');
  await page.keyboard.press('Tab');
  const candidates = pane.getByRole('listbox', {name:'补全候选'});
  await candidates.waitFor();
  assert.deepEqual(await candidates.getByRole('option').allTextContents(), ['build-debug','build-release']);
  assert.equal(await editor.inputValue(), 'rei_build bu');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  assert.equal((await editor.inputValue()).trim(), 'rei_build build-release');

  await editor.fill('touch candidate-{001..205}'); await page.keyboard.press('Enter'); await ready();
  await editor.fill('cat candidate-'); await page.keyboard.press('Tab');
  await candidates.getByRole('option',{name:'candidate-001',exact:true}).waitFor();
  await page.keyboard.press('ArrowUp');
  await candidates.getByRole('option',{name:'candidate-205',selected:true,exact:true}).waitFor();
  await page.keyboard.press('ArrowRight');
  assert.equal(await editor.inputValue(), 'cat candidate-205');

  const draft = 'print -r -- 保留原草稿';
  await fillAt(draft, 12, 15);
  const beforeSearch = await pane.locator('.terminal-surface').boundingBox();
  await page.keyboard.press('Control+r');
  await search.fill('archived-');
  const options = pane.getByRole('option');
  await options.nth(1).waitFor();
  assert.match(await options.nth(0).innerText(), /archived-release/);
  await page.keyboard.press('ArrowDown');
  assert.equal(await options.nth(1).getAttribute('aria-selected'), 'true');
  assert.deepEqual(await pane.locator('.terminal-surface').boundingBox(), beforeSearch);
  await page.screenshot({path:path.join(profile,'editor-history.png')});
  await page.keyboard.press('Escape'); await ready();
  assert.equal(await editor.inputValue(), draft);
  assert.deepEqual(await caret(), [12,15]);
  const result = path.join(profile,'history-result');
  await assert.rejects(readFile(result), {code:'ENOENT'});
  await page.keyboard.press('Control+r');
  await search.fill('absent-match-932');
  await pane.getByText('无匹配命令').waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await search.inputValue(),'absent-match-932');
  await search.fill('archived-'); await options.nth(1).waitFor();
  await page.keyboard.press('Control+r');
  assert.equal(await options.nth(1).getAttribute('aria-selected'),'true');
  await assert.rejects(readFile(result), {code:'ENOENT'});
  await page.keyboard.press('ArrowRight'); await ready();
  assert.equal(await editor.inputValue(), 'print -r -- archived-debug >> history-result');
  await assert.rejects(readFile(result), {code:'ENOENT'});
  await page.keyboard.press('Enter'); await ready();
  assert.equal(await readFile(result,'utf8'), 'archived-debug\n');
  await page.keyboard.press('Control+r'); await search.fill('cd "$REI_EDITOR_FIXTURE"'); await options.first().waitFor();
  assert.equal(await options.first().innerText(), 'cd "$REI_EDITOR_FIXTURE"');
  await search.fill('archived-release'); await options.first().click(); await ready();
  assert.equal(await editor.inputValue(), 'print -r -- archived-release >> history-result');
  assert.equal(await readFile(result,'utf8'), 'archived-debug\n');
  console.log('Packaged editor shell keys passed: mid-line Unicode path, editing, programmed completion list, saved and live history, Escape selection restore and Enter-only execution.', profile);
}

async function prepareBranchFixture(page, profile) {
  const keyboard = page.keyboard;
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const branches = ['feat-api-docs','feat-api-tests','feat-cli-docs','feat-cli-tests','feat-ui'];
  const head = async () => (await readFile(path.join(profile,'branches/.git/HEAD'),'utf8')).trim();
  const focused = () => editor.evaluate(el => el === document.activeElement);
  const run = async command => {
    const previous = await editor.elementHandle();
    await keyboard.type(command); await keyboard.press('Enter');
    await page.waitForFunction(field => !field.isConnected, previous);
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '命令编辑器');
    await previous.dispose();
  };
  await page.getByRole('navigation', {name:'主导航'}).waitFor();
  await keyboard.press('Meta+8');
  await editor.waitFor({timeout:90000});
  assert.ok(await focused());
  await run('mkdir "$REI_EDITOR_FIXTURE/branches" && cd "$REI_EDITOR_FIXTURE/branches" && git init -q -b main');
  await run('git -c user.name=Tester -c user.email=test@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m init');
  await run('for name in ' + branches.join(' ') + '; do git branch "$name"; done');
  await run('git branch --list');
  return { keyboard, pane, editor, run, head, focused, branches };
}

export async function verifyCompletionMenu(page, profile) {
  const { keyboard, pane, editor, head, focused, branches } = await prepareBranchFixture(page, profile);
  const list = pane.getByRole('listbox', {name:'补全候选'});
  const options = list.getByRole('option');
  const selected = () => list.getByRole('option', {selected:true}).innerText();
  const caret = () => editor.evaluate(el => [el.selectionStart,el.selectionEnd]);
  const main = 'ref: refs/heads/main';
  assert.equal(await head(), main);

  // At command position the dock must show whole names, even for one-word buffers.
  await keyboard.type('ls');
  await keyboard.press('Tab');
  await options.nth(1).waitFor();
  const commands = await options.allTextContents();
  assert.ok(commands.includes('ls') && commands.includes('lsof'), JSON.stringify(commands));
  const initialBlocks = await pane.locator('.command-frame').count();
  assert.equal(await selected(), commands[0]);
  await keyboard.press('Shift+Tab');
  assert.equal(await selected(), commands.at(-1));
  await keyboard.press('Tab');
  assert.equal(await selected(), commands[0]);
  await keyboard.press('Tab');
  assert.equal(await selected(), commands[1]);
  assert.equal(await editor.inputValue(), 'ls');
  assert.ok(await pane.getByRole('button',{name:'执行命令',exact:true}).isDisabled());
  await page.screenshot({path:path.join(profile,'command-completion-cycle.png')});
  await keyboard.press('Space');
  await list.waitFor({state:'detached'});
  assert.equal((await editor.inputValue()).trimEnd(), commands[1]);
  assert.equal(await pane.locator('.command-frame').count(), initialBlocks);
  assert.ok(await focused());
  // Use the same candidate with Right to verify Space adds no extra separator.
  const spaceDraft = await editor.inputValue();
  const spaceCaret = await caret();
  await keyboard.press('Meta+a');
  await keyboard.type('ls');
  await keyboard.press('Tab');
  await options.nth(1).waitFor();
  await keyboard.press('Tab');
  await keyboard.press('ArrowRight');
  await list.waitFor({state:'detached'});
  assert.equal(await editor.inputValue(), spaceDraft);
  assert.deepEqual(await caret(), spaceCaret);
  await keyboard.press('Meta+a');
  await keyboard.type('ls');
  await keyboard.press('Tab');
  await options.nth(1).waitFor();
  await keyboard.press('Tab');
  await keyboard.down('Enter');
  await keyboard.down('Enter');
  await keyboard.up('Enter');
  await keyboard.press('Enter');
  await list.waitFor({state:'detached'});
  assert.equal(await editor.inputValue(), spaceDraft);
  assert.deepEqual(await caret(), spaceCaret);
  assert.equal(await pane.locator('.command-frame').count(), initialBlocks);
  assert.ok(await focused());
  if (!spaceDraft.endsWith(' ')) await keyboard.press('Space');
  await keyboard.type('-l');
  assert.equal(await editor.inputValue(), commands[1] + ' -l');
  await keyboard.press('Meta+a');
  await keyboard.press('Backspace');

  // Keep a second shell command to the right of the caret throughout completion.
  const prefix = 'git switch feat-';
  const suffix = ' && git branch --show-current';
  await keyboard.type(prefix + suffix);
  for (const _ of suffix) await keyboard.press('ArrowLeft');
  const originalCaret = await caret();
  assert.deepEqual(originalCaret, [prefix.length,prefix.length]);
  const open = async () => {
    await keyboard.press('Tab');
    await options.nth(4).waitFor();
    assert.deepEqual((await options.allTextContents()).sort(), branches);
    assert.equal(await head(),main);
    assert.ok(await focused());
  };
  await open();
  await keyboard.type('cli');
  await list.getByRole('option',{name:'feat-cli-docs',exact:true}).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.entry-completion [role=option]').length === 2);
  await keyboard.press('ArrowDown'); await keyboard.press('ArrowUp');
  assert.equal(await selected(),'feat-cli-docs');
  await keyboard.press('Escape');
  assert.equal(await editor.inputValue(), prefix + suffix);
  assert.deepEqual(await caret(),originalCaret);
  await open();
  await keyboard.press('ArrowDown');
  await page.screenshot({path:path.join(profile,'branch-completion-list.png')});
  await keyboard.type('api');
  await page.waitForFunction(() => document.querySelectorAll('.entry-completion [role=option]').length === 2);
  assert.deepEqual(await options.allTextContents(), branches.slice(0,2));
  await keyboard.press('ArrowDown');
  assert.equal(await selected(),'feat-api-tests');
  assert.equal(await head(),main);
  await keyboard.press('ArrowRight');
  await list.waitFor({state:'detached'});
  const filled = 'git switch feat-api-tests';
  assert.equal(await editor.inputValue(), filled + suffix);
  assert.deepEqual(await caret(),[filled.length,filled.length]);
  await keyboard.type(' --quiet');
  assert.equal(await editor.inputValue(), filled + ' --quiet' + suffix);
  assert.ok(await focused());
  assert.equal(await head(),main);
  await page.screenshot({path:path.join(profile,'branch-completion-draft.png')});
  await keyboard.press('Enter');
  await pane.locator('.xterm-rows > div').filter({hasText:/^feat-api-tests\s*$/}).waitFor();
  assert.equal(await head(),'ref: refs/heads/feat-api-tests');
  console.log('Keyboard-only: five Git branches, filter, arrows, Escape restores mid-line caret, Tab cycles command names, Enter fills without executing on repeat, Right fills, continued editing, HEAD main until Enter → feat-api-tests.',profile);
}

export async function verifyKeywordHistory(page, profile) {
  const { keyboard, pane, editor, run, head, focused } = await prepareBranchFixture(page, profile);
  const search = pane.getByRole('textbox',{name:'搜索命令历史'});
  const options = pane.getByRole('listbox',{name:'匹配的命令'}).getByRole('option');
  const apiTests = 'git switch feat-api-tests';
  const cliTests = 'git switch feat-cli-tests';
  const main = 'ref: refs/heads/main';
  const caret = () => editor.evaluate(el => [el.selectionStart, el.selectionEnd]);
  await run('fc -p "$REI_EDITOR_FIXTURE/keyword-history"');
  await run(apiTests);
  await run(cliTests);
  await run('git switch main');
  assert.equal(await head(),main);

  const draft = 'git status --short';
  await keyboard.type(draft);
  await keyboard.press('ArrowLeft');
  await keyboard.press('Control+r');
  await keyboard.type('  TESTS   switch  ');
  await options.nth(1).waitFor();
  assert.deepEqual(await options.allTextContents(),[cliTests,apiTests]);
  const checkSearchFocus = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  for (const [key, command] of [['Tab',apiTests], ['Tab',cliTests], ['Shift+Tab',apiTests]]) {
    await keyboard.press(key);
    assert.equal(await checkSearchFocus(),'搜索命令历史');
    assert.equal(await pane.getByRole('option',{selected:true}).innerText(),command);
  }
  await keyboard.type('api');
  await pane.getByRole('option',{name:apiTests,exact:true,selected:true}).waitFor();
  assert.deepEqual(await options.allTextContents(),[apiTests]);
  await keyboard.press('Tab');
  assert.equal(await checkSearchFocus(),'搜索命令历史');
  await keyboard.type('xyz');
  await pane.getByText('无匹配命令').waitFor();
  await keyboard.press('Tab');
  await keyboard.press('Shift+Tab');
  assert.equal(await checkSearchFocus(),'搜索命令历史');
  assert.equal(await search.inputValue(),'  TESTS   switch  apixyz');
  await keyboard.press('Escape');
  assert.equal(await editor.inputValue(),draft);
  assert.deepEqual(await caret(),[draft.length - 1,draft.length - 1]);
  assert.ok(await focused());

  await keyboard.press('Control+r');
  await keyboard.type('switch tests');
  const target = pane.getByRole('option',{name:apiTests, selected:true, exact:true});
  await options.nth(1).waitFor();
  await keyboard.press('ArrowDown');
  await target.waitFor();
  await keyboard.press('ArrowUp');
  assert.equal(await options.first().getAttribute('aria-selected'),'true');
  await keyboard.press('ArrowDown');
  await target.waitFor();
  const blocks = await pane.locator('.command-frame').count();
  await keyboard.press('Enter');
  await keyboard.press('Enter');
  assert.ok(await target.isVisible());
  assert.ok(await search.evaluate(el => el === document.activeElement));
  assert.equal(await editor.inputValue(),draft);
  assert.equal(await pane.locator('.command-frame').count(),blocks);
  assert.equal(await head(),main);
  await page.screenshot({path:path.join(profile,'keyword-history-search.png')});

  await keyboard.press('ArrowRight');
  await search.waitFor({state:'detached'});
  assert.equal(await editor.inputValue(),apiTests);
  assert.deepEqual(await caret(),[apiTests.length,apiTests.length]);
  assert.ok(await focused());
  await keyboard.type(' --quiet');
  assert.equal(await editor.inputValue(),apiTests + ' --quiet');
  assert.equal(await head(),main);
  await page.screenshot({path:path.join(profile,'keyword-history-draft.png')});
  await run('');
  assert.equal(await head(),'ref: refs/heads/feat-api-tests');
  console.log('Ctrl+R matched both words, Escape restored caret, double Enter stayed on main, Right filled, edited command switched to feat-api-tests.',profile);
}

export async function verifyHistorySuggestion(page, profile) {
  const { keyboard, pane, editor, run, head } = await prepareBranchFixture(page, profile);
  const suffix = pane.locator('.entry-suggestion-suffix');
  const main = 'ref: refs/heads/main';
  const feature = 'ref: refs/heads/feat-api-tests';
  const command = 'git switch feat-api-tests';
  const prefix = 'git sw';
  const suggested = async draft => {
    await suffix.waitFor();
    assert.equal(await editor.inputValue(), draft);
    assert.equal(await suffix.textContent(), command.slice(draft.length));
  };
  const clearDraft = async () => { await keyboard.press('Meta+a'); await keyboard.press('Backspace'); };
  await run(command);
  assert.equal(await head(), feature);
  await run('git checkout main');
  assert.equal(await head(), main);
  await keyboard.type(prefix);
  await suggested(prefix);
  await page.screenshot({path:path.join(profile,'inline-history-suggestion.png')});
  await keyboard.press('Escape');
  await suffix.waitFor({state:'detached'});
  assert.equal(await editor.inputValue(), prefix);
  assert.deepEqual(await editor.evaluate(el => [el.selectionStart,el.selectionEnd]), [prefix.length,prefix.length]);

  await clearDraft(); await keyboard.type('git switch feat-');
  await suggested('git switch feat-');
  await keyboard.press('Tab');
  const candidates = pane.getByRole('listbox',{name:'补全候选'});
  await candidates.getByRole('option',{name:'feat-api-tests',exact:true}).waitFor();
  assert.equal(await candidates.getByRole('option').count(),5);
  assert.equal(await suffix.count(),0);
  await keyboard.press('Escape');
  assert.equal(await editor.inputValue(), 'git switch feat-');

  await clearDraft(); await keyboard.type(prefix);
  await suggested(prefix);
  await keyboard.press('ArrowLeft');
  await suffix.waitFor({state:'detached'});
  await keyboard.press('ArrowRight');
  await suggested(prefix);
  await keyboard.press('ArrowRight');
  assert.equal(await editor.inputValue(), command);
  await keyboard.type(' --quiet');
  assert.equal(await editor.inputValue(),command + ' --quiet');
  assert.equal(await head(),main);
  await page.screenshot({path:path.join(profile,'inline-history-accepted.png')});
  await run('');
  assert.equal(await head(),feature);

  await run('print accepted >> suggestion-result');
  await keyboard.type('print accepted');
  await suffix.waitFor();
  assert.equal(await suffix.textContent(),' >> suggestion-result');
  await run('');
  assert.equal(await readFile(path.join(profile,'branches/suggestion-result'),'utf8'),'accepted\n');
  console.log('Inline history passed: exact prefix, Escape keeps draft and caret, Tab opens five shell candidates, mid-line Right moves, end-of-line Right accepts, HEAD changes only on Enter, unaccepted redirect never ran.',profile);
}
