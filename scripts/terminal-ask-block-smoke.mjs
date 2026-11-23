import { verifyCommandDraft } from './terminal-draft-command-smoke.mjs';
import { useTestCredentials } from './ai-smoke-credentials.mjs';
import { startBlockFixture, sourceSearch } from './terminal-ask-block-fixture.mjs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { _electron } from 'playwright-core';

const fixture = await mkdtemp('/private/tmp/rei-ask-');
const a = path.join(fixture,'A'), work = path.join(a,'app'), bRoot = path.join(fixture,'B'), b = path.join(bRoot,'module');
const codexDir = path.join(fixture,'codex');
const globalDir = path.join(fixture,'global');
const output = path.resolve('.cache/terminal-tests/ask-block');
for (const folder of [work,b,globalDir,codexDir,output]) await mkdir(folder,{recursive:true});
for (const repo of [a,bRoot]) execFileSync('git',['init','-q',repo]);
for (const [folder,tag] of [[codexDir,'CODEX'],[bRoot,'PARENT'],[globalDir,'GLOBAL'],[a,'REPO'],[work,'LOCAL'],[b,'OTHER']])
  await writeFile(path.join(folder,'AGENTS.md'),'本层的规则标识为 RULE_' + tag + '。\n');
const tag = 'A_ONLY_' + randomUUID().slice(0,8);
for (const dir of [work,b]) await mkdir(path.join(dir,'src'));
await writeFile(path.join(work,'src/app.ts'),"// " + tag + "\nexport const theme = MISSING_THEME_A;\n");
await writeFile(path.join(b,'src/app.ts'),"// B_ONLY MISSING_THEME_A\nexport const theme = 1;\n");
await symlink(path.join(b,'src'),path.join(work,'outside-link'));
await writeFile(path.join(work,'.gitignore'),'ignored.txt\n');
await writeFile(path.join(work,'ignored.txt'),'MISSING_THEME_A IGNORED_PROBE\n');
await writeFile(path.join(work,'Makefile'),'check:\n\t@"' + process.execPath + '" "' + path.resolve('node_modules/typescript/bin/tsc') + '" --noEmit --skipLibCheck src/app.ts\n');
await writeFile(path.join(fixture,'.zshrc'),"PROMPT='%1~ %# '\nrecord_run() { builtin printf '%s\\0' \"$1\" >> \"$ZDOTDIR/runs\"; }\npreexec_functions+=(record_run)\n");
const runs = async () => (await readFile(path.join(fixture,'runs'),'utf8')).split('\0').filter(Boolean);
const live = process.argv.includes('--live');
const verification = 'make -n -C ' + work + ' check';
const profile = path.join(fixture,'profile');
const backend = live ? undefined : await startBlockFixture(verification,b);
if (!live) {
  await mkdir(profile);
  await writeFile(path.join(profile,'navigation.json'), JSON.stringify(['today','terminal']));
}
const app = await _electron.launch({executablePath:path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
  args:live ? [] : ['--core-user-data=' + profile, '--use-mock-keychain'],env:{...process.env, ZDOTDIR:fixture, PI_CODING_AGENT_DIR:globalDir, CODEX_HOME:codexDir}});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  if (backend) {
    await useTestCredentials(app, profile);
    const settings = await page.evaluate(async () => (await window.reiPanel.ai.request({kind:'status'})).settings);
    assert.deepEqual(settings.accounts, []);
    assert.equal(settings.provider, undefined);
    await page.evaluate(provider => window.reiPanel.ai.request(provider), backend.provider);
  }
  // Inspect the inference body only. Keep credentials and unrelated requests out of the test record.
  await app.evaluate(({net}) => {
    const fetch = net.fetch.bind(net);
    globalThis.blockProbe = [];
    net.fetch = (input, init) => {
      if (String(input).endsWith('/responses') || String(input).endsWith('/chat/completions')) {
        const body = String(init?.body ?? '');
        const messages = JSON.parse(body).input ?? JSON.parse(body).messages;
        if (messages.some(m => m.role === 'tool' || m.type === 'function_call_output')) return fetch(input,init);
        globalThis.blockProbe.push({rules:['GLOBAL','REPO','LOCAL','OTHER'].map(tag => body.indexOf('RULE_' + tag)),
          roles:(JSON.parse(body).input ?? JSON.parse(body).messages).map(message => message.role),
          history:body.includes('第二个原因'), other:body.includes('missing-B.log'), error:body.includes('MISSING_THEME_A'),draft:body.includes('UNSENT_DRAFT_B')});
      }
      return fetch(input,init);
    };
  });
  const sent = () => app.evaluate(() => globalThis.blockProbe);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  await page.keyboard.press('Meta+t');
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  const run = async (command, status) => {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 ' + status).waitFor();
  };
  await run('cd ' + work,0);
  await run('make check',2);
  await run('cd ' + b,0);
  await run('cat missing-B.log',1);
  const draft = 'printf UNSENT_DRAFT_B';
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  const position = () => editor.evaluate(el=>[document.activeElement === el,el.selectionStart,el.selectionEnd]);
  const start = await position();
  const before = await runs();
  const blockCount = await pane.locator('.command-frame').count();
  const ask = async (block = 'A') => {
    await editor.press('Meta+ArrowUp');
    if (block === 'A') { await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); }
    await page.keyboard.press('Enter');
    await pane.getByRole('menuitem',{name:'问这个命令块'}).click();
    return page.getByRole('dialog',{name:'问这个命令块'});
  };
  let dialog = await ask();
  const trust = page.getByRole('dialog',{name:'信任此目录？'});
  assert.equal(await dialog.locator('.block-ai-command').textContent(),'make check');
  const send = () => dialog.getByRole('button',{name:'发送',exact:true}).click();
  const question = '简短列出两种可能的原因，并引用出错的标识符。\n第二条请分析编译时是否遗漏了类型声明。如果我追问如何验证这一点，建议用 ' + verification + ' 打印编译参数。';
  await dialog.getByRole('textbox',{name:'问题'}).fill(question);
  await dialog.screenshot({path:path.join(output,'question.png'),mask:[dialog.locator('select')]});
  await send();
  await trust.waitFor();
  assert.equal(await trust.getByRole('textbox').count(),0);
  assert.equal(await page.getByRole('dialog',{name:'问这个命令块'}).count(),0);
  assert.ok((await trust.innerText()).includes(work));
  assert.ok(!(await trust.innerText()).includes(b));
  const cancel = trust.getByRole('button',{name:'取消',exact:true});
  assert.ok(await cancel.evaluate(el => el === document.activeElement));
  await trust.locator('summary').click();
  assert.deepEqual(await trust.locator('details code').allTextContents(), [codexDir,globalDir,a,work].map(dir=>path.join(dir,'AGENTS.md')));
  await trust.screenshot({path:path.join(output,'trust.png')});
  await cancel.click();
  const checkCancelled = async () => {
    await trust.waitFor({state:'hidden'});
    assert.equal(await editor.inputValue(),draft);
    assert.deepEqual(await position(),start);
    assert.deepEqual(await sent(),[]);
  };
  await checkCancelled();
  for (const key of ['Enter','Escape']) {
    dialog = await ask(); await send(); await trust.waitFor();
    assert.ok(await cancel.evaluate(el => el === document.activeElement));
    await page.keyboard.press(key);
    await checkCancelled();
  }
  await assert.rejects(page.evaluate(cwd => window.reiPanel.ai.request({kind:'askBlock',requestId:crypto.randomUUID(),
    block:{cwd,command:'make check',status:2,output:'test'},question:'为什么失败？'}), work), /请先信任/);
  assert.deepEqual(await sent(),[]);
  dialog = await ask();
  await dialog.getByRole('textbox',{name:'问题'}).fill(question);
  if (backend) {
    const models = dialog.getByRole('combobox',{name:'模型',exact:true});
    await models.fill('private-model');
    await models.press('Enter');
    assert.ok(await dialog.getByRole('button',{name:'发送',exact:true}).isEnabled());
    await models.fill('draft');
    await dialog.getByRole('option',{name:'draft-test-model',exact:true}).click();
    await dialog.getByRole('combobox',{name:/思考强度/}).selectOption('low');
  }
  const questionField = dialog.getByRole('textbox',{name:'问题'});
  const [firstLine, secondLine] = question.split('\n');
  await questionField.fill(firstLine);
  await questionField.press('Shift+Enter');
  assert.equal(await questionField.inputValue(),firstLine + '\n');
  await page.keyboard.insertText(secondLine);
  assert.equal(await questionField.inputValue(),question);
  await questionField.press('Enter');
  await trust.getByRole('button',{name:'信任并继续',exact:true}).click();
  const done = () => dialog.getByRole('button',{name:'关闭',exact:true}).waitFor({timeout:95000});
  await done();
  const first = await dialog.locator('.chat-answer').innerText();
  assert.match(first,/MISSING_THEME_A/);
  assert.match(first,/类型声明|编译/);
  assert.equal((await sent()).length,1);
  const [request] = await sent();
  assert.ok(request.error && !request.draft && !request.other);
  const [global,root,sub,other] = request.rules;
  assert.ok(global >= 0 && global < root && root < sub && other === -1);

  const followup = '怎么验证你说的第二个原因';
  const followupField = dialog.getByRole('textbox',{name:'追问'});
  if (backend) {
    assert.equal(await dialog.locator('.chat-answer ol li').count(),2);
    assert.equal(await dialog.locator('.chat-answer strong').innerText(),'可能原因');
    assert.equal(await dialog.locator('.chat-answer code').innerText(),'MISSING_THEME_A');
    await dialog.locator('.chat-answer strong').scrollIntoViewIfNeeded();
    await dialog.screenshot({path:path.join(output,'ai-chat-message.png')});
    await dialog.locator('.ai-command-suggestion').last().scrollIntoViewIfNeeded();
    await dialog.screenshot({path:path.join(output,'ai-chat-multiple-suggestions.png')});
  }
  await followupField.fill(followup);
  await followupField.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});
  assert.equal(await followupField.inputValue(),followup);
  assert.equal((await sent()).length,1);
  await followupField.press('Enter'); await done();
  const answers = await dialog.locator('.chat-answer').allInnerTexts();
  assert.equal(answers.length,2);
  assert.equal(answers[0],first);
  assert.match(answers[1],/类型声明|编译/);
  if (backend) {
    assert.ok(answers[1].includes('src/app.ts:2') && answers[1].includes(tag));
    const evidence = dialog.locator('.chat-turn').nth(1).locator('details');
    await evidence.locator('summary').click();
    assert.deepEqual(await evidence.locator('code').allTextContents(),['.','src/app.ts']);
    await evidence.scrollIntoViewIfNeeded();
    await dialog.screenshot({path:path.join(output,'ask-block-project-search.png')});
  }
  const second = (await sent())[1];
  assert.ok(second.history && second.error && !second.draft && !second.other);
  assert.deepEqual(second.roles.slice(-3),['user','assistant','user']);
  assert.equal(await dialog.locator('pre').last().innerText(),verification);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),draft);
  assert.deepEqual(await position(),start);

  dialog = await ask('B');
  assert.equal(await dialog.locator('.block-ai-command').textContent(),'cat missing-B.log');
  await dialog.getByRole('textbox',{name:'问题'}).waitFor();
  assert.equal(await dialog.locator('.chat-turn').count(),0);
  await dialog.screenshot({path:path.join(output,'followup-b.png'),mask:[dialog.getByRole('combobox',{name:/^AI 服务/})]});
  await dialog.getByRole('button',{name:'取消'}).click();
  dialog = await ask();
  assert.deepEqual(await dialog.locator('.chat-user').allTextContents(),[question,followup]);
  assert.deepEqual(await dialog.locator('.chat-answer').allInnerTexts(),answers);
  assert.equal((await sent()).length,2);
  const field = dialog.getByRole('textbox',{name:'追问'});
  assert.ok(await field.evaluate(el => document.activeElement === el));
  await field.fill('继续检查');
  await dialog.locator('.ai-composer button[type=submit]:enabled').waitFor();
  assert.equal(await dialog.getByRole('alert').count(),0);
  await field.fill('');
  await dialog.screenshot({path:path.join(output,'followup-a.png')});
  const suggestions = dialog.locator('.ai-command-suggestion');
  if (backend) {
    assert.deepEqual(await suggestions.locator('pre').allTextContents(),['pwd','git status --short',sourceSearch,verification]);
    assert.equal(await suggestions.getByRole('button',{name:'填入草稿'}).count(),4);
    const viewport = dialog.locator('.block-ai-response');
    const spacing = await viewport.evaluate(el => {
      const right = el.getBoundingClientRect().left + el.clientLeft + el.clientWidth;
      return {scrolls:el.scrollHeight > el.clientHeight,
        gaps:[...el.querySelectorAll('.chat-user, .ai-command-suggestion')].map(item => right - item.getBoundingClientRect().right)};
    });
    assert.ok(spacing.scrolls && spacing.gaps.every(gap => gap >= 12));
    for (const [i, expected] of ['pwd','git status --short',sourceSearch].entries()) {
      await suggestions.nth(i).getByRole('button',{name:'填入草稿'}).click();
      await dialog.waitFor({state:'hidden'});
      assert.equal(await editor.inputValue(),expected);
      assert.deepEqual(await runs(),before);
      assert.equal(await pane.locator('.command-frame').count(),blockCount);
      dialog = await ask();
    }
  }
  await suggestions.last().getByRole('button',{name:'填入草稿'}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await editor.inputValue(),verification);
  assert.equal(await pane.locator('.command-frame').count(),blockCount);
  assert.deepEqual(await runs(),before);
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(output,'followup-draft.png')});
  await editor.press('Enter');
  await pane.getByRole('group',{name:verification,exact:true}).getByLabel('退出 0').waitFor();
  assert.deepEqual(await runs(),[...before,verification]);
  if (backend) {
    assert.equal(backend.count(), 4);
    await verifyCommandDraft({page, pane, editor, repo:b, runs, backend, output});
    console.log('Temporary profile:', profile, 'Local fixture requests:', backend.count());
  }
  console.log('Verified two real failures, two AI turns for A, clean B, restored A, draft/cursor and exactly one explicit verification command.',output);
} finally {
  const page = app.windows().find(page => !page.isClosed() && page.url().includes('/renderer/index.html'));
  const closing = app.close();
  if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:4000}).catch(() => {});
  await closing;
  backend?.close();
}
