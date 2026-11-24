import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';

export async function checkOperations({page,app,button,pane,editor,run,container,docker,remoteExec,root,cwd,shots,localId}) {
  const paneId=await pane.getAttribute('data-session-id');
  const remoteTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  docker('exec',container,'chown','-R','tester:tester',cwd);
  docker('exec','-d',container,'sh','-c','echo $$ >/tmp/hot-pid; exec yes >/dev/null');
  const hot=remoteExec('cat','/tmp/hot-pid');
  await run('echo $$ > before.pid',0);
  await run('echo keep-this-output',0);
  await editor.fill('echo my draft');
  await openTerminalTool(page,'系统性能');
  await page.getByLabel('性能刷新间隔').selectOption('2');
  await button('CPU进程排行').click();
  const table=page.getByRole('table',{name:'进程排行'});
  await page.waitForFunction(pid=>{
    const cells=document.querySelector('table[aria-label="进程排行"] tbody tr')?.cells;
    return cells?.[1].textContent===pid && parseFloat(cells[2].textContent)>0;
  },hot);
  await page.screenshot({path:path.join(shots,'processes.png')});
  await button('内存进程排行').click();
  assert.equal(await table.getByText('内存',{exact:true}).getAttribute('aria-sort'),'descending');
  await page.locator('[id="'+localId+'"]').click();
  await button('CPU进程排行').click();await table.locator('tbody tr').first().waitFor();
  assert.ok(await table.locator('tbody tr').count()<=10);
  await page.locator('[id="'+remoteTab+'"]').click();
  await openTerminalTool(page,'系统性能');
  assert.equal(await editor.inputValue(),'echo my draft');
  const old=remoteExec('cat',cwd+'/before.pid');
  await editor.evaluate(el=>el.setSelectionRange(4,4));
  // Cut this SSH session on the disposable server without stopping the listener.
  remoteExec('sh','-ec',`p="$1"; while [ "$p" -gt 1 ]; do
    case "$(cat /proc/$p/comm)" in sshd*) kill -9 "$p"; exit;; esac
    p=$(awk '/^PPid:/ {print $2}' /proc/$p/status)
  done; exit 1`,'--',old);
  await button('重新连接').waitFor();
  await page.screenshot({path:path.join(shots,'disconnected.png')});
  await button('重新连接').click();
  await page.waitForFunction(()=>document.querySelector('.terminal-pane[data-focused=true] textarea[aria-label=命令编辑器]')?.value==='echo my draft');
  await pane.getByRole('button',{name:'终端 Agent'}).waitFor();
  assert.equal(await editor.evaluate(el=>el.selectionStart),4);
  assert.equal(await pane.getAttribute('data-session-id'),paneId);
  await pane.getByRole('group',{name:'echo keep-this-output',exact:true}).waitFor();
  await run('pwd > after.cwd && echo $$ > after.pid',0);
  assert.equal(remoteExec('cat',cwd+'/after.cwd'),cwd);
  assert.notEqual(remoteExec('cat',cwd+'/after.pid'),old);
  const filename="报告 John's log.bin", source=path.join(root,filename), saved=path.join(root,'downloaded.bin');
  const payload=randomBytes(512*1024);await writeFile(source,payload);
  const drop=async()=>{
    await page.evaluate(()=>{const el=document.createElement('input');el.type='file';el.id='drop-fixture';el.hidden=true;document.body.append(el);});
    await page.locator('#drop-fixture').setInputFiles(source);
    await pane.evaluate(el=>{const input=document.querySelector('#drop-fixture'),dt=new DataTransfer();dt.items.add(input.files[0]);el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));input.remove();});
  };
  await editor.fill('echo transfer draft');
  await drop();
  const dialog=page.getByRole('dialog',{name:'SSH 文件传输'});
  await dialog.getByText(cwd,{exact:true}).waitFor();
  assert.equal(remoteExec('sh','-c','test ! -e "$1" && echo absent','--',cwd+'/'+filename),'absent');
  await page.screenshot({path:path.join(shots,'upload.png')});
  await dialog.getByRole('button',{name:'上传',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(execFileSync('docker',['exec',container,'cat',cwd+'/'+filename]),payload);
  await writeFile(source,'replacement');await drop();
  await dialog.getByRole('button',{name:'上传',exact:true}).click();await dialog.getByRole('alert').waitFor();
  assert.deepEqual(execFileSync('docker',['exec',container,'cat',cwd+'/'+filename]),payload);
  await dialog.getByRole('button',{name:'取消'}).click();
  await openTerminalTool(page,'SSH 文件传输');
  await dialog.getByRole('button',{name:'上传到此处'}).click();
  const picked=path.join(root,'选择上传.txt');
  await writeFile(picked,'native picker');
  await app.evaluate(({dialog},file)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async(window,options)=>{
      if(options.title!=='选择要上传的文件')return original.call(dialog,window,options);
      dialog.showOpenDialog=original;
      return {canceled:false,filePaths:[file]};
    };
  },picked);
  await dialog.getByRole('button',{name:'选择本机文件…'}).click();
  await dialog.getByText('选择上传.txt',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'上传',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(remoteExec('cat',cwd+'/选择上传.txt'),'native picker');
  await openTerminalTool(page,'SSH 文件传输');
  await page.getByLabel('远端文件').selectOption(filename);
  await page.screenshot({path:path.join(shots,'download.png')});
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},saved);
  await dialog.getByRole('button',{name:'下载到…'}).click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await readFile(saved),payload);
  assert.equal(await editor.inputValue(),'echo transfer draft');
  console.log(JSON.stringify({hotPid:hot,oldShell:old,newShell:remoteExec('cat',cwd+'/after.pid'),samePane:true,cwdRestored:true,selectionStart:4,roundTripBytes:payload.length,collisionPreserved:true}));
}
