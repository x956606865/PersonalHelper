import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';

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
  logs) [ "$5" = 0123456789ab ] || exit 15; echo REMOTE_LOG_ONLY;;
  *) exit 12;;
esac
`);
  remoteExec('chmod','755','/usr/local/bin/docker');
  await button('刷新 Docker 状态').click();
  const row=panel.getByRole('article',{name:'remote-web'});
  await row.waitFor();await panel.screenshot({path:path.join(shots,'ssh.png')});
  await row.getByRole('button',{name:'日志'}).click();
  await panel.getByText('REMOTE_LOG_ONLY').waitFor();await button('关闭').click();
  assert.equal(await editor.inputValue(),'echo remote-draft');
  const calls=remoteExec('cat','/home/tester/docker-calls');
  assert.match(calls,/--context ssh-fixture logs --tail 300 --timestamps 0123456789ab/);
  console.log('PASS: SSH missing CLI, remote-only listing and logs, independent draft');
}
