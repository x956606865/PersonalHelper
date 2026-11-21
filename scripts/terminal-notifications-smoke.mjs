import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
const exec = promisify(execFile);

export async function verifyTerminalNotifications(app, page, profile) {
  const nav = page.getByRole('navigation');
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', { name:'命令编辑器' });
  const rename = async title => {
    await editor.waitFor();
    await page.getByRole('tab',{selected:true}).dblclick();
    const field = page.getByRole('textbox',{name:'标签名称'});
    await field.fill(title); await field.press('Enter');
  };
  const run = async command => {
    await editor.waitFor();
    await editor.fill(command); await editor.press('Enter');
  };
  const section = cmd => pane.getByRole('group',{name:cmd,exact:true});
  const returned = async (name, id, cmd, code) => {
    await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('group',{name:cmd,exact:true}).waitFor();
    assert.equal(await page.getByRole('tab',{selected:true}).innerText(),name);
    assert.equal(await pane.getAttribute('data-session-id'),id);
    assert.equal(await section(cmd).getAttribute('data-selected'),'true');
    await section(cmd).getByLabel('退出 ' + code,{exact:true}).waitFor();
    assert.ok(await editor.evaluate(el => el === document.activeElement));
    await page.keyboard.type('printf "input-ok-%s\\n" ' + code); await page.keyboard.press('Enter');
    await pane.locator('.xterm-rows > div').filter({hasText:new RegExp('^input-ok-' + code + '\\s*$')}).waitFor();
  };
  // Record calls while forwarding to the real macOS notification API and its click event.
  await app.evaluate(({app,Notification,BrowserWindow}) => {
    app.focus({steal:true}); BrowserWindow.getAllWindows().find(w => w.isVisible())?.focus();
    globalThis.terminalNoticeAudit = [];
    const show = Notification.prototype.show;
    Notification.prototype.show = function() {
      const record = {title:this.title,body:this.body,clicked:0};
      globalThis.terminalNoticeAudit.push(record);
      this.on('click',() => record.clicked++);
      this.on('failed',(_event,error) => { record.error = error; });
      return show.call(this);
    };
  });
  await nav.waitFor();
  await page.evaluate(() => {
    window.terminalToastAudit = [];
    new MutationObserver(records => {
      for (const r of records) for (const el of r.addedNodes) {
        if (el.nodeType === 1 && el.matches('.toast') && el.textContent.includes('查看命令')) window.terminalToastAudit.push(el.textContent);
      }
    }).observe(document.querySelector('.toasts'), {childList:true});
  });
  await nav.getByRole('button',{name:'终端',exact:true}).click();
  await rename('开发');
  const quiet = 'sleep 31; print stayed-here';
  await run(quiet);
  await editor.waitFor({timeout:45000});
  await section(quiet).getByLabel('退出 0',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.terminalToastAudit),[]);
  assert.deepEqual(await app.evaluate(() => globalThis.terminalNoticeAudit),[]);
  console.log('Focused pane: 31 seconds, no in-app or native alert.');
  // Run in a split so the click must restore the pane as well as the tab.
  await page.keyboard.press('Meta+d'); await page.locator('.terminal-pane:visible').nth(1).waitFor();
  const dev = await pane.getAttribute('data-session-id');
  const success = 'sleep 32; print build-finished';
  await run(success);
  await page.keyboard.press('Meta+Alt+ArrowLeft');
  await page.keyboard.press('Meta+t'); await rename('测试');
  const test = await pane.getAttribute('data-session-id');
  const failure = 'sleep 52; print tests-failed; (exit 7)';
  await run(failure);
  await nav.getByRole('button',{name:'待办',exact:true}).click();
  const toast = page.locator('.toast').filter({hasText:'开发 · 命令成功'});
  await toast.waitFor({timeout:45000});
  assert.match(await toast.innerText(),/耗时 3[23] 秒/);
  await page.screenshot({animations:'disabled',path:path.join(profile,'long-command-workbench.png')});
  await toast.getByRole('button',{name:'查看命令'}).click();
  await returned('开发',dev,success,0);
  assert.equal(await page.evaluate(() => window.terminalToastAudit.length),1);
  await exec('/usr/bin/open',['-a','Finder',profile]);
  for (let i = 0; i < 50 && await app.evaluate(({app}) => app.isActive()); i++) {
    await new Promise(resolve => setTimeout(resolve,100));
  }
  assert.equal(await app.evaluate(({app}) => app.isActive()),false);
  console.log('Development toast clicked; Finder is active, waiting for macOS banner.',profile);
  try {
    const click = await exec('/usr/bin/swift',['scripts/terminal-notification-click.swift','测试 · 命令失败',path.join(profile,'long-command-macos.png')],{timeout:150000});
    console.log(click.stdout.trim());
    await returned('测试',test,failure,7);
  } finally {
    console.log('Native delivery audit',await app.evaluate(() => globalThis.terminalNoticeAudit));
  }
  assert.equal(await page.evaluate(() => window.terminalToastAudit.length),1);
  const native = await app.evaluate(() => globalThis.terminalNoticeAudit);
  assert.equal(native.length,1); assert.equal(native[0].title,'测试 · 命令失败');
  assert.match(native[0].body,/耗时 5[23] 秒 · 退出码 7/); assert.equal(native[0].clicked,1);
  console.log('Native click returned to the failed block and accepted shell input.',profile);
}
