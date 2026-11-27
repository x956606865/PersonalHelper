import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,readdir,rename,stat,writeFile} from 'node:fs/promises';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifyReconnectTransfer({app,page,panel,root,shots,cwd,connect,openFiles,qa,prod}){
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const hash=data=>createHash('sha256').update(data).digest('hex');
  const blob=randomBytes(4*1024*1024),prodBlob=randomBytes(blob.length);
  const local=root+'/received',alias='02-QA.bin',original='已有本机文件';
  const dirs=new Map([[qa,'release'],[prod,'metrics']]);
  await mkdir(local+'/release',{recursive:true});await writeFile(local+'/release/02.bin',original);
  const conflict=local+'/release/03.txt';
  await writeFile(conflict,'保留原文');
  for(const [host,folder] of dirs){
    host.run('mkdir','-p',cwd+'/'+folder);
    host.put(cwd+'/'+folder+'/01.txt',host.alias);host.put(cwd+'/'+folder+'/02.bin',host===qa?blob:prodBlob);
    if(host===qa)host.put(cwd+'/release/03.txt','单项重试');
    host.put('/usr/local/bin/cat',`#!/bin/sh
case "$1" in
  ./*/01.txt) echo first >> /tmp/transfers; exec /bin/cat "$@";;
  ./*/02.bin) echo second >> /tmp/transfers; exec < "$1";;
  *) exec /bin/cat "$@";;
esac
for i in $(seq 1 64); do head -c 65536 || exit 1; sleep ${host===qa?'.12':'.35'}; done
`);
    host.run('chmod','755','/usr/local/bin/cat');
  }
  const attempts=h=>h.run('/bin/cat','/tmp/transfers').split('\n');
  const tasks=()=>page.evaluate(async()=>(await window.reiPanel.terminal.backgroundSnapshot()).tasks);
  let qaTab;
  for(const [h,folder] of [[prod,'metrics'],[qa,'release']]){
    await connect(h.alias);
    if(h===qa)qaTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
    await openFiles();await button(panel,folder).click();
    await app.evaluate(({dialog},local)=>{
      const orig=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{dialog.showOpenDialog=orig;return {canceled:false,filePaths:[local]};};
    },local);
    await button(panel,'下载到…').click();await panel.getByLabel('下载清单').waitFor();
    if(h===qa){
      await panel.locator('.ssh-upload-files > div').filter({hasText:'02.bin'}).getByRole('button',{name:'保留两份'}).click();
      const edit=page.getByRole('dialog',{name:'保留两份',exact:true});
      await edit.getByRole('textbox',{name:'新文件名'}).fill(alias);await button(edit,'使用此名称').click();
    }
    await button(panel,'下载').click();await button(panel,'收起到后台').click();
  }
  const center=page.getByRole('dialog',{name:'后台任务中心'}),openCenter=()=>openTerminalTool(page,'后台任务中心');
  const row=folder=>center.locator('.background-list button').filter({hasText:'下载 '+folder});
  await openCenter();await row('release').click();
  await page.waitForFunction(()=>document.querySelector('.background-detail .ssh-transfer-progress code')?.textContent==='release/02.bin'
    && parseInt(document.querySelector('.background-detail [title]')?.title)>0);
  const current=await tasks(),a=current.find(t=>t.command==='下载 release'),b=current.find(t=>t.command==='下载 metrics');
  assert.equal(a.transfer.done,1);assert.equal(b.status,'running');
  const stamp=async()=>{const s=await stat(local+'/release/01.txt');return [s.ino,s.mtimeMs];};
  const before=await stamp(),pid=qa.run('/bin/cat','/tmp/start.pid');
  qa.run('sh','-ec',`p="$1"; while [ "$p" -gt 1 ]; do
    case "$(cat /proc/$p/comm)" in sshd*) kill -9 "$p"; exit;; esac
    p=$(awk '/^PPid:/ {print $2}' /proc/$p/status)
  done; exit 1`,'--',pid);
  await row('release').getByText('等待重连').waitFor();
  const paused=(await tasks()).find(t=>t.id===a.id);
  assert.ok(paused.transfer.bytes>0 && paused.transfer.bytes<blob.length);
  assert.equal((await tasks()).find(t=>t.id===b.id).status,'running');
  assert.deepEqual(await readdir(local+'/release'),['01.txt','02.bin','03.txt']);
  await rename(conflict,conflict+'.original');
  await center.getByText('另存为 '+alias).waitFor();await center.screenshot({path:shots+'/waiting.png',animations:'disabled'});
  await button(center,'继续未完成项').click();await center.getByRole('alert').filter({hasText:'请先重新连接'}).waitFor();
  await button(center,'关闭').click();await page.locator('[id="'+qaTab+'"]').click();
  await button(page,'重新连接').click();await page.locator('.terminal-pane[data-focused=true]').getByRole('textbox',{name:'命令编辑器'}).waitFor();
  await openCenter();await row('release').click();await center.getByText('另存为 '+alias).waitFor();
  assert.deepEqual(attempts(qa),['first','second']);
  await button(center,'继续未完成项').click();
  await row('release').getByText('失败').waitFor({timeout:45000});
  assert.ok(!(await readdir(local+'/release')).includes('03.txt'));
  assert.equal(await readFile(conflict+'.original','utf8'),'保留原文');
  const pending=center.locator('.ssh-upload-files > div').filter({hasText:'release/03.txt'});
  await pending.getByText('本机已有同名项').waitFor();
  await center.screenshot({path:shots+'/awaiting-conflict.png',animations:'disabled'});
  await button(pending,'重试').click();
  for(const folder of ['release','metrics'])await row(folder).getByText('成功').waitFor({timeout:45000});
  assert.equal(await readFile(conflict,'utf8'),'单项重试');
  assert.deepEqual(await stamp(),before);assert.equal(await readFile(local+'/release/02.bin','utf8'),original);
  const qaHash=hash(await readFile(local+'/release/'+alias)),prodHash=hash(await readFile(local+'/metrics/02.bin'));
  assert.equal(qaHash,hash(blob));assert.equal(prodHash,hash(prodBlob));
  assert.equal(await readFile(local+'/release/01.txt','utf8'),'qa');
  assert.equal(await readFile(local+'/metrics/01.txt','utf8'),'prod');
  const final=await tasks();
  assert.deepEqual(final.map(t=>t.id).sort(),[a.id,b.id].sort());
  assert.deepEqual(attempts(qa),['first','second','second']);assert.deepEqual(attempts(prod),['first','second']);
  await center.screenshot({path:shots+'/completed.png',animations:'disabled'});
  await writeFile(shots+'/verified.json',JSON.stringify({taskIds:[a.id,b.id],interruptedBytes:paused.transfer.bytes,
    completedFileBefore:before,completedFileAfter:await stamp(),alias,qaHash,prodHash,qaAttempts:attempts(qa),prodAttempts:attempts(prod)},null,2)+'\n');
  console.log('PASS: same tasks, isolated disconnect, manual resume, preserved original and alias, exact hashes.');
}
