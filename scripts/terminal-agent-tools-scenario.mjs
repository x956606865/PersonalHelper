import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export function prepareToolHost({remoteExec,put}) {
  const password=randomUUID();
  remoteExec('sh','-ec','apk add --no-cache sudo >/dev/null && apk del ripgrep git >/dev/null && ! command -v rg && ! command -v git');
  put('/etc/sudoers.d/agent-tools','tester ALL=(root) /sbin/apk add ripgrep\n');
  remoteExec('chmod','440','/etc/sudoers.d/agent-tools');
  remoteExec('sh','-ec','echo "tester:$1" | chpasswd','--',password);
  return password;
}

export async function checkToolDrawer({page,editor,shots,host,password}) {
  const draft=host?'printf REMOTE_DRAFT':'printf LOCAL_DRAFT';
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  await openTerminalTool(page,'Agent 工具');
  const drawer=page.getByRole('dialog',{name:'Agent 工具'});
  const rg=drawer.getByRole('region',{name:'rg',exact:true});
  await rg.waitFor();
  assert.equal(await drawer.locator('.agent-tools-environment strong').innerText(),host || '我的 Mac');
  if (!host) {
    await drawer.getByRole('region',{name:'git',exact:true}).getByText('已安装',{exact:true}).waitFor();
    await page.screenshot({path:path.join(shots,'mac.png')});
  } else {
    assert.equal(await rg.locator('.agent-tool-status').innerText(),'未安装');
    assert.equal(await rg.locator('.agent-tool-install code').innerText(),'sudo apk add ripgrep');
    await page.screenshot({path:path.join(shots,'before.png')});
    await rg.getByRole('button',{name:'安装',exact:true}).click();
    const console=drawer.locator('.agent-tool-pty');
    await console.getByText(/password for tester/i).first().waitFor();
    await drawer.getByRole('button',{name:'中断',exact:true}).click();
    await drawer.getByRole('alert').filter({hasText:'退出码'}).waitFor();
    assert.equal(await rg.locator('.agent-tool-status').innerText(),'未安装');
    await rg.getByRole('button',{name:'安装',exact:true}).click();
    await console.getByText(/password for tester/i).first().waitFor();
    await console.locator('textarea').pressSequentially(password);
    await console.locator('textarea').press('Enter');
    await rg.getByText('已安装',{exact:true}).waitFor({timeout:120000});
    assert.match(await rg.innerText(),/ripgrep \d/);
    await drawer.getByRole('region',{name:'git',exact:true}).getByText('未安装',{exact:true}).waitFor();
    await page.screenshot({path:path.join(shots,'installed.png')});
  }
  await drawer.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),draft);
  assert.equal(await editor.evaluate(el=>el.selectionStart),draft.length-1);
}
