import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstat,mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises';

export async function verifyFolderDownload({app,panel,root,shots,cwd,connect,openFiles,qa,prod,log,archive}){
  const remote=cwd+'/logs',destination=root+'/下载',local=destination+'/logs';
  const nested="轮转 文件/片'段.bin",shared=['.rotate',log,'error.log',nested],extra='worker.log';
  const hashes={qa:{},prod:{}};
  for(const h of [qa,prod]){
    h.run('mkdir','-p',remote+'/轮转 文件');
    for(const name of shared){
      h.put(remote+'/'+name,Buffer.concat([Buffer.from(h.alias+' · '+name+'\n'),Buffer.from([0,10,255])]));
    }
    if(h===prod)h.put(remote+'/'+extra,'B only\n');
    for(const name of h===qa?shared:[...shared,extra]){
      hashes[h.alias][name]=h.run('sha256sum',remote+'/'+name).split(' ')[0];
    }
  }
  for(const name of shared)assert.notEqual(hashes.qa[name],hashes.prod[name]);
  const fileHash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
  async function verifyFiles(dir,source,names){
    for(const name of names)assert.equal(await fileHash(dir+'/'+name),hashes[source][name],source+': '+name);
  }
  await mkdir(destination);
  const button=name=>panel.getByRole('button',{name,exact:true});
  async function preview(h){
    await openFiles();await button('logs').click();
    // Stub only the OS directory picker. Listing, preflight, transfer and retry use the real app.
    await app.evaluate(({dialog},dir)=>{
      const previous=dialog.showOpenDialog;
      dialog.showOpenDialog=async(win,options)=>{
        if(options.title!=='选择本机保存目录')return previous.call(dialog,win,options);
        dialog.showOpenDialog=previous;return {canceled:false,filePaths:[dir]};
      };
    },destination);
    await button('下载到…').click();await panel.getByLabel('下载清单').waitFor();
    assert.ok((await panel.locator('header').innerText()).includes(h.alias));
    assert.deepEqual(await panel.locator('.ssh-download-locations dd').allTextContents(),[remote,destination]);
  }
  await connect('qa');await preview(qa);
  assert.deepEqual(await readdir(destination),[]);
  await button('取消').click();await panel.waitFor({state:'hidden'});assert.deepEqual(await readdir(destination),[]);
  await preview(qa);await button('下载').click();await panel.waitFor({state:'hidden'});
  await verifyFiles(local,'qa',shared);assert.deepEqual(await readdir(local+'/'+archive),[]);
  await connect('prod');await preview(prod);
  const label=name=>'logs/'+name;
  const marked=await panel.locator('.ssh-upload-files>div:has(small)>span').allTextContents();
  assert.deepEqual(marked.sort(),shared.map(label).sort());
  await verifyFiles(local,'qa',shared);await assert.rejects(lstat(local+'/'+extra),{code:'ENOENT'});
  await panel.screenshot({path:shots+'/preview.png',animations:'disabled'});
  await button('下载').click();await button('重试未下载项').waitFor();
  await verifyFiles(local,'prod',[extra]);await verifyFiles(local,'qa',shared);
  const extraBefore=await lstat(local+'/'+extra);
  await panel.screenshot({path:shots+'/retry.png',animations:'disabled'});
  // Clear two conflicts at once. Clicking just one row must not transfer the other.
  for(const name of [log,'error.log'])await rename(local+'/'+name,local+'/'+name+'.A');
  await button('重试 '+label(log)).click();await button('重试未下载项').waitFor();
  assert.equal(await button('重试 '+label(log)).count(),0);
  await verifyFiles(local,'prod',[log]);await assert.rejects(lstat(local+'/error.log'),{code:'ENOENT'});
  await verifyFiles(local,'qa',['.rotate',nested]);
  const pending=await panel.locator('.ssh-upload-files>div>span').allTextContents();
  assert.deepEqual(pending.sort(),['.rotate','error.log',nested].map(label).sort());
  for(const name of ['.rotate',nested])await rename(local+'/'+name,local+'/'+name+'.A');
  await button('重试未下载项').click();await panel.waitFor({state:'hidden'});
  const verified=[];
  for(const name of shared){
    const a=await fileHash(local+'/'+name+'.A'),b=await fileHash(local+'/'+name);
    assert.equal(a,hashes.qa[name]);assert.equal(b,hashes.prod[name]);verified.push({name,localA:a,localB:b});
  }
  await verifyFiles(local,'prod',[extra]);assert.deepEqual(await readdir(local+'/'+archive),[]);
  const extraAfter=await lstat(local+'/'+extra);
  assert.equal(extraAfter.ino,extraBefore.ino);assert.equal(extraAfter.mtimeMs,extraBefore.mtimeMs);
  await writeFile(shots+'/verified.json',JSON.stringify({remote,hashes,verified,conflicts:marked,
    singleRetry:label(log),pendingAfterSingleRetry:pending,extraUntouched:true,emptyDirectory:archive},null,2)+'\n');
  console.log('Folder download passed: 4 distinct pairs, 1 B-only file, single and bulk retry.');
}
