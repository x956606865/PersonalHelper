import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';

export async function checkRemoteDocker({page,editor,put,remoteExec,shots}) {
  const button=name=>page.getByRole('button',{name,exact:true});
  await editor.fill('echo remote-draft');await openTerminalTool(page,'容器工作区');
  const panel=page.getByRole('dialog',{name:'容器工作区'});
  await panel.getByText(/没有安装 Docker CLI/).waitFor();
  assert.equal(await panel.getByRole('article').count(),0);
  // Deterministic remote CLI fixture. It cannot access the Mac Docker socket.
  put('/usr/local/bin/docker',`#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/docker-calls"
if [ "$1 $2" = 'context show' ]; then echo ssh-fixture; exit 0; fi
[ "$1 $2" = '--context ssh-fixture' ] || exit 14
shift 2
case "$1" in
  info) printf 'isolated-engine\\t29.0\\n';;
  ps) echo '{"ID":"0123456789ab","Names":"remote-web","Image":"example/web:fixture","State":"running","Status":"Up 1 minute"}';;
  logs) [ "$5" = 0123456789ab ] || exit 15; echo REMOTE_LOG_ONLY; [ ! -f "$HOME/extra-log" ] || cat "$HOME/extra-log";;
  exec) case "$2 $3" in '-it 0123456789ab'|'-i 0123456789ab') :;; *) exit 16;; esac; shift 3; export REI_DOCKER_FIXTURE=remote-web; exec "$@";;
  *) exit 12;;
esac
`);
  remoteExec('chmod','755','/usr/local/bin/docker');
  await button('刷新 Docker 状态').click();
  const row=panel.getByRole('article',{name:'remote-web'});
  await row.waitFor();
  await row.getByRole('button',{name:'日志'}).click();
  await panel.getByText('REMOTE_LOG_ONLY').waitFor();
  put('/home/tester/extra-log','ERROR remote service unavailable\n');
  await panel.getByLabel('容器日志').filter({hasText:'remote service unavailable'}).waitFor();
  const logReads=()=>remoteExec('cat','/home/tester/docker-calls').split('\n').filter(line=>line.includes(' logs ')).length;
  await button('暂停更新').click();
  const paused=logReads();await page.waitForTimeout(2400);assert.equal(logReads(),paused);
  put('/home/tester/extra-log','INFO remote service restored\n');
  await button('继续更新').click();
  await panel.getByLabel('容器日志').filter({hasText:'remote service restored'}).waitFor();
  await button('返回容器').click();await row.waitFor();
  const closed=logReads();await page.waitForTimeout(2400);assert.equal(logReads(),closed);
  const source=await page.getByRole('tab',{selected:true}).getAttribute('id');
  await row.getByRole('button',{name:'打开 Shell 标签'}).click();await panel.waitFor({state:'hidden'});
  const terminal=page.locator('.terminal-pane[data-focused=true]').getByLabel('命令编辑器');
  await terminal.fill('echo container-draft');
  await openTerminalTool(page,'后台任务中心');
  const tasks=page.getByRole('dialog',{name:'后台任务中心'});
  const location=await tasks.locator('.background-source').innerText();
  assert.ok(location.includes('remote-web') && location.includes('ssh-fixture') && location.includes('tester@fixture'),location);
  await tasks.getByLabel('后台命令').fill('printf "%s" "$REI_DOCKER_FIXTURE" > ~/background-result; pwd; exit 3');
  await tasks.getByRole('button',{name:'在后台运行'}).click();
  await tasks.getByText('退出码 3',{exact:true}).waitFor();
  assert.match(await tasks.locator('.background-detail pre').innerText(),/^\/home\/tester\r?$/m);
  assert.equal(remoteExec('cat','/home/tester/background-result'),'remote-web');
  await tasks.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await terminal.inputValue(),'echo container-draft');
  await terminal.fill('pwd; echo remote-shell > ~/container-shell-result; exit');
  await terminal.press('Enter');await page.getByText('进程已退出（0）',{exact:true}).waitFor();
  assert.equal(remoteExec('cat','/home/tester/container-shell-result'),'remote-shell');
  assert.equal(await page.getByRole('tab',{name:'remote-web',exact:true}).getAttribute('aria-selected'),'true');
  const bounds=await page.locator('.terminal-page').boundingBox();
  await page.screenshot({clip:{...bounds,height:210},path:path.join(shots,'ssh-blocks.png')});
  await page.locator('[id="'+source+'"]').click();
  assert.equal(await editor.inputValue(),'echo remote-draft');
  const calls=remoteExec('cat','/home/tester/docker-calls');
  assert.match(calls,/--context ssh-fixture logs --tail 300 --timestamps 0123456789ab/);
  assert.equal(calls.split('\n').filter(line=>line.includes(' exec -it 0123456789ab ')).length,2);
  await openTerminalTool(page,'容器工作区');
  await panel.getByRole('article',{name:'remote-web'}).getByRole('button',{name:'打开 Shell 标签'}).click();
  await panel.waitFor({state:'hidden'});
  const containerTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  const closeTab=async id=>{
    const tab=page.locator('[id="'+id+'"]');
    await tab.locator('..').getByTitle('关闭标签').click();await button('关闭终端').click();
    await tab.waitFor({state:'detached'});
  };
  await closeTab(source);
  await page.locator('[id="'+containerTab+'"]').click();
  const verify='echo "$REI_DOCKER_FIXTURE" > ~/after-host-close';
  await terminal.fill(verify);await terminal.press('Enter');
  await page.getByRole('group',{name:verify,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(remoteExec('cat','/home/tester/after-host-close'),'remote-web');

  await openTerminalTool(page,'后台任务中心');
  await tasks.getByLabel('后台命令').fill('echo $$ >> ~/starts; echo switch-ready; while [ ! -e ~/released ]; do sleep .1; done; echo "$REI_DOCKER_FIXTURE still running"; exec sleep 60');
  await tasks.getByRole('button',{name:'在后台运行'}).click();
  await tasks.locator('.background-detail pre').filter({hasText:'switch-ready'}).waitFor();
  const pid=remoteExec('cat','/home/tester/starts');assert.match(pid,/^\d+$/);
  await tasks.getByRole('button',{name:'关闭',exact:true}).click();await closeTab(containerTab);
  await page.getByRole('tab').first().click();
  remoteExec('touch','/home/tester/released');await openTerminalTool(page,'后台任务中心');
  await tasks.locator('.background-detail pre').filter({hasText:'remote-web still running'}).waitFor();
  assert.equal(remoteExec('cat','/home/tester/starts'),pid);remoteExec('kill','-0',pid);
  await tasks.screenshot({path:path.join(shots,'after-closing-both.png')});
  await tasks.getByRole('button',{name:'停止任务'}).click();await tasks.getByText('已停止',{exact:true}).waitFor();
  remoteExec('test','!','-d','/proc/'+pid);
  await writeFile(path.join(shots,'verification.json'),JSON.stringify({context:'ssh-fixture',container:'remote-web',
    sshHostTabClosed:true,containerCommandAfterHostClose:'remote-web',containerTabClosed:true,
    pid,starts:1,output:'remote-web still running',afterStop:'process absent',dockerCli:'fixture on real SSH host'},null,2)+'\n');
  console.log('PASS: SSH missing CLI, remote listing, logs, container shell and background task via the same remote Docker context, both drafts retained');
}
