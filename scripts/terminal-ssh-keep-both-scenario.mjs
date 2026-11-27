import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifyKeepBoth({app,page,panel,root,shots,cwd,connect,openFiles,qa,prod}){
  const local=root+'/下载',logs=local+'/logs',remote=cwd+'/logs';
  await mkdir(local);
  for(const h of [qa,prod])h.put(remote+'/error.log',h.alias+' deployment failed\n');
  prod.put(remote+'/worker.log','B worker\n');
  const remoteHash=(h,file)=>h.run('sha256sum',file).split(' ')[0];
  const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
  const missing=async file=>assert.rejects(lstat(file),{code:'ENOENT'});
  const stamp=async file=>{const stat=await lstat(file);return [stat.ino,stat.mtimeMs];};
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const choose=async files=>app.evaluate(({dialog},files)=>{
    const prev=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{dialog.showOpenDialog=prev;return {canceled:false,filePaths:files};};
  },files);
  const listRow=(scope,name)=>scope.locator('.ssh-upload-files>div').filter({has:page.locator('span',{hasText:name})});
  const edit=page.getByRole('dialog',{name:'保留两份',exact:true}),input=edit.getByRole('textbox',{name:'新文件名'});
  async function preview(h){
    await connect(h.alias);await openFiles();await button(panel,'logs').click();await choose([local]);
    await button(panel,'下载到…').click();await panel.getByLabel('下载清单').waitFor();
  }
  const a=remoteHash(qa,remote+'/error.log'),b=remoteHash(prod,remote+'/error.log');
  assert.notEqual(a,b);await preview(qa);await button(panel,'下载').click();await panel.waitFor({state:'hidden'});
  const original=logs+'/error.log',copy=logs+'/error.prod.log';
  assert.equal(await hash(original),a);
  const before=await stamp(original);
  await preview(prod);
  const row=listRow(panel,'logs/error.log');
  await button(row,'保留两份').click();assert.equal(await input.inputValue(),'error (2).log');
  await input.fill('error.prod.log');await input.press('Escape');await button(row,'保留两份').waitFor();
  await missing(copy);
  await button(row,'保留两份').click();
  for(const invalid of ['../outside.log','.rotate']){
    await input.fill(invalid);await button(edit,'使用此名称').click();await edit.getByRole('alert').waitFor();
  }
  await input.fill('error.prod.log');await button(edit,'使用此名称').click();
  await row.getByText('另存为 error.prod.log').waitFor();await missing(copy);await missing(logs+'/worker.log');
  assert.deepEqual(await stamp(original),before);assert.equal(await hash(original),a);
  await panel.screenshot({path:shots+'/download-preview.png',animations:'disabled'});
  await button(panel,'下载').click();await button(panel,'重试未下载项').waitFor();
  assert.equal(await hash(original),a);assert.deepEqual(await stamp(original),before);assert.equal(await hash(copy),b);
  assert.equal(await hash(logs+'/worker.log'),remoteHash(prod,remote+'/worker.log'));
  await button(panel,'关闭').click();

  // Complete the non-conflicting upload first, then resolve just one pending item in the task center.
  const source=root+'/error.log',sibling=root+'/deploy.txt',uploadAlias="error.发布 '2'.log";
  await writeFile(source,'new upload\n');await writeFile(sibling,'deploy stamp\n');
  await openFiles();await button(panel,'logs').dblclick();await choose([source,sibling]);
  await button(panel,'上传到此处').click();await button(panel,'上传').click();
  await button(panel,'重试未上传项').waitFor();await button(panel,'关闭').click();
  const siblingStamp=()=>prod.run('stat','-c','%i:%Y',remote+'/deploy.txt');
  const completeStamp=siblingStamp();
  await openTerminalTool(page,'后台任务中心');
  const center=page.getByRole('dialog',{name:'后台任务中心'});await center.locator('.background-list button').filter({hasText:'上传 2 项'}).click();
  const pending=listRow(center,'error.log');await button(pending,'保留两份').click();await input.fill(uploadAlias);
  await edit.screenshot({path:shots+'/upload-name.png',animations:'disabled'});
  await button(edit,'使用此名称').click();await pending.getByText('另存为 '+uploadAlias).waitFor();
  prod.run('test','!','-e',remote+'/'+uploadAlias);
  await button(pending,'重试').click();await center.locator('.background-list button').filter({hasText:'上传 2 项'}).getByText('成功').waitFor();
  assert.equal(remoteHash(prod,remote+'/error.log'),b);assert.equal(remoteHash(prod,remote+'/'+uploadAlias),await hash(source));
  assert.equal(siblingStamp(),completeStamp);assert.equal(remoteHash(prod,remote+'/deploy.txt'),await hash(sibling));
  qa.run('test','!','-e',remote+'/'+uploadAlias);
  await writeFile(shots+'/verified.json',JSON.stringify({download:{sourceA:a,sourceB:b,original:await hash(original),copy:await hash(copy),originalUnchanged:true},
    upload:{original:remoteHash(prod,remote+'/error.log'),copy:remoteHash(prod,remote+'/'+uploadAlias),source:await hash(source),completedSiblingUnchanged:true}},null,2)+'\n');
  console.log('PASS: distinct A/B hashes, preview/cancel, invalid and occupied names, background single-item upload retry.');
}
