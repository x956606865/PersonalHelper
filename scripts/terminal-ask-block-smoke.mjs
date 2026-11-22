// Opt-in live test. Sends only the generated build fixture and its rules via the configured account.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { _electron } from 'playwright-core';

const fixture = await mkdtemp('/private/tmp/rei-ask-');
const a = path.join(fixture,'A'), work = path.join(a,'app'), b = path.join(fixture,'B');
const globalDir = path.join(fixture,'global');
const output = path.resolve('.cache/terminal-tests/ask-block');
for (const folder of [work,b,globalDir,output]) await mkdir(folder,{recursive:true});
for (const repo of [a,b]) execFileSync('git',['init','-q',repo]);
for (const [folder,tag] of [[globalDir,'GLOBAL'],[a,'REPO'],[work,'LOCAL'],[b,'OTHER']])
  await writeFile(path.join(folder,'AGENTS.md'),'本层的规则标识为 RULE_' + tag + '。\n');
await writeFile(path.join(work,'app.c'),'int main(void) { return MISSING_THEME_A; }\n');
await writeFile(path.join(work,'Makefile'),'check:\n\t@/usr/bin/cc -fsyntax-only app.c\n');
await writeFile(path.join(fixture,'.zshrc'),"PROMPT='%1~ %# '\nrecord_run() { builtin printf '%s\\0' \"$1\" >> \"$ZDOTDIR/runs\"; }\npreexec_functions+=(record_run)\n");
const runs = async () => (await readFile(path.join(fixture,'runs'),'utf8')).split('\0').filter(Boolean);
const app = await _electron.launch({executablePath:path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
  args:[],env:{...process.env, ZDOTDIR:fixture, PI_CODING_AGENT_DIR:globalDir}});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  // Inspect the inference body only. Keep credentials and unrelated requests out of the test record.
  await app.evaluate(({net}) => {
    const fetch = net.fetch.bind(net);
    globalThis.blockProbe = [];
    net.fetch = (input, init) => {
      if (String(input).endsWith('/responses') || String(input).endsWith('/chat/completions')) {
        const body = String(init?.body ?? '');
        globalThis.blockProbe.push({rules:['GLOBAL','REPO','LOCAL','OTHER'].map(tag => body.indexOf('RULE_' + tag)),
          error:body.includes('MISSING_THEME_A'),draft:body.includes('UNSENT_DRAFT_B')});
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
  const draft = 'printf UNSENT_DRAFT_B';
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  const position = () => editor.evaluate(el=>[document.activeElement === el,el.selectionStart,el.selectionEnd]);
  const start = await position();
  const before = await runs();
  const blockCount = await pane.locator('.command-frame').count();
  const ask = async () => {
    await editor.press('Meta+ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    await pane.getByRole('menuitem',{name:'问这个命令块'}).click();
    return page.getByRole('dialog',{name:'问这个命令块'});
  };
  let dialog = await ask();
  const trust = page.getByRole('dialog',{name:'信任此目录？'});
  assert.equal(await dialog.locator('.block-ai-command').textContent(),'make check');
  const send = () => dialog.getByRole('button',{name:'发送',exact:true}).click();
  const question = '为什么失败？引用编译器指出的未声明标识符。在回答末尾给出一条建议命令，供我在当前窗格确认目录，只用 pwd。';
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
  assert.deepEqual(await trust.locator('details code').allTextContents(), [globalDir,a,work].map(dir=>path.join(dir,'AGENTS.md')));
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
  await send();
  await trust.getByRole('button',{name:'信任并继续',exact:true}).click();
  await dialog.getByRole('button',{name:'填入草稿'}).waitFor({timeout:95000});
  assert.match(await dialog.locator('.block-ai-answer').innerText(),/MISSING_THEME_A/);
  assert.equal((await sent()).length,1);
  const [request] = await sent();
  assert.ok(request.error && !request.draft);
  const [global,root,sub,other] = request.rules;
  assert.ok(global >= 0 && global < root && root < sub && other === -1);
  assert.equal(await dialog.locator('pre').innerText(),'pwd');
  await dialog.screenshot({path:path.join(output,'answer.png')});
  await dialog.getByRole('button',{name:'填入草稿'}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await editor.inputValue(),'pwd');
  assert.equal(await pane.locator('.command-frame').count(),blockCount);
  assert.deepEqual(await runs(),before);
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(output,'draft.png')});
  dialog = await ask();
  await dialog.getByRole('textbox',{name:'问题'}).fill('只用一句话解释这个编译错误。');
  await send();
  await dialog.getByRole('button',{name:'关闭',exact:true}).waitFor({timeout:95000});
  assert.equal(await trust.count(),0);
  assert.equal((await sent()).length,2);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),'pwd');
  assert.deepEqual(await runs(),before);
  await editor.press('Enter');
  await pane.getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
  assert.deepEqual(await runs(),[...before,'pwd']);
  assert.ok((await pane.locator('.xterm-rows').innerText()).includes(b));
  console.log('A trust and rule order, zero inference on cancel, B draft/cursor, real compiler error and only explicit pwd execution passed.',output);
} finally {
  const page = app.windows().find(page => !page.isClosed() && page.url().includes('/renderer/index.html'));
  const closing = app.close();
  if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:4000}).catch(() => {});
  await closing;
}
