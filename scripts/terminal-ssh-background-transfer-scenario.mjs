import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {lstat,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifyBackgroundTransfer({app,page,panel,root,shots,cwd,connect,openFiles,run,qa,prod}){
  const upload=randomBytes(12*1024*1024),large=randomBytes(8*1024*1024);
  const folder=root+'/dist',local=root+'/下载';
  await mkdir(folder);await mkdir(local);await writeFile(folder+'/bundle.bin',upload);
  prod.put(cwd+'/logs/zz-large.bin',large);
  for(const host of [qa,prod]){
    // Slow only the fixture's payload streams so stop lands inside a real SSH transfer.
    host.put('/usr/local/bin/cat',`#!/bin/sh
if [ "$PWD" = /srv/checkout ] && [ "$#" -eq 0 ]; then
  echo upload >> /tmp/transfer-attempts
  count=192
elif [ "$1" = ./logs/zz-large.bin ]; then
  echo download >> /tmp/transfer-attempts
  exec < "$1"
  count=128
else exec /bin/cat "$@"; fi
for n in $(seq 1 "$count"); do head -c 65536 || exit 1; sleep 0.12; done
`);
    host.run('chmod','755','/usr/local/bin/cat');
  }
  const attempts=h=>h.run('wc','-l','/tmp/transfer-attempts').split(/\s/)[0];
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  async function pick(title,value){
    await app.evaluate(({dialog},{title,value})=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async(w,opts)=>{
        if(opts.title!==title)return original.call(dialog,w,opts);
        dialog.showOpenDialog=original;return {canceled:false,filePaths:[value]};
      };
    },{title,value});
  }
  await connect('qa');await openFiles();await pick('选择要上传的文件',folder);
  await button(panel,'上传到此处').click();await button(panel,'上传').click();await button(panel,'收起到后台').click();
  await run('pwd > /tmp/background-pwd');assert.equal(qa.run('cat','/tmp/background-pwd'),cwd);
  await connect('prod');await openFiles();await button(panel,'logs').click();await pick('选择本机保存目录',local);
  await button(panel,'下载到…').click();await panel.getByLabel('下载清单').waitFor();
  const manifest=(await panel.locator('.ssh-upload-files>div>span').allTextContents()).map(name=>name.replace(/\/$/,''));
  await button(panel,'下载').click();await button(panel,'收起到后台').click();
  await run('pwd > /tmp/background-pwd');assert.equal(prod.run('cat','/tmp/background-pwd'),cwd);
  await openTerminalTool(page,'后台任务中心');
  const center=page.getByRole('dialog',{name:'后台任务中心'}),row=name=>center.locator('.background-list button').filter({hasText:name});
  await row('下载 logs').click();await center.locator('.ssh-transfer-progress code').filter({hasText:'zz-large.bin'}).waitFor();
  await center.waitFor();
  await page.waitForFunction(()=>Number.parseInt(document.querySelector('.background-detail .ssh-transfer-progress [title]')?.title)>0);
  assert.match(await row('上传 dist').innerText(),/运行中/);
  await center.screenshot({path:shots+'/running.png',animations:'disabled'});
  await button(center,'停止传输').click();await row('下载 logs').getByText('已停止').waitFor();
  const pending=await center.locator('.ssh-upload-files>div>span').allTextContents();
  assert.deepEqual(pending,manifest.slice(manifest.indexOf('logs/zz-large.bin')));await assert.rejects(lstat(local+'/logs/zz-large.bin'),{code:'ENOENT'});
  assert.ok(!(await readdir(local+'/logs')).some(name=>name.startsWith('.rei-download-')));
  const before=await lstat(local+'/logs/.rotate');
  await center.screenshot({path:shots+'/stopped.png',animations:'disabled'});
  await row('上传 dist').getByText('成功').waitFor({timeout:50000});
  const hash=data=>createHash('sha256').update(data).digest('hex');
  assert.equal(qa.run('sha256sum',cwd+'/dist/bundle.bin').split(' ')[0],hash(upload));
  await button(center,'重试未完成项').click();await row('下载 logs').getByText('成功').waitFor({timeout:45000});
  assert.equal(await readFile(local+"/logs/订单 John's.log",'utf8'),'prod only\n');assert.deepEqual(await readdir(local+"/logs/归档 John's"),[]);
  const after=await lstat(local+'/logs/.rotate');assert.equal(before.ino,after.ino);assert.equal(before.mtimeMs,after.mtimeMs);
  assert.equal(hash(await readFile(local+'/logs/zz-large.bin')),hash(large));
  assert.equal(attempts(qa),'1');assert.equal(attempts(prod),'2');
  await writeFile(shots+'/verified.json',JSON.stringify({uploadSha256:hash(upload),downloadSha256:hash(large),pending,
    uploadRuns:1,downloadRuns:2,completedFileUntouched:true,partialFileRemoved:true,pwd:[cwd,cwd]},null,2)+'\n');
  console.log('PASS: simultaneous SSH upload/download, terminal input, isolated stop, cleanup, retry, hashes.');
}
