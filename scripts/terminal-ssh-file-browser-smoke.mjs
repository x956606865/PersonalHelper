import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';

const root=await mkdtemp('/private/tmp/rei-file-browser-');
const reconnectTransfer=process.argv.includes('--reconnect-transfer');
const keepBoth=process.argv.includes('--keep-both');
const backgroundTransfer=process.argv.includes('--background-transfer');
const folderDownload=process.argv.includes('--folder-download');
const folderTest=process.argv.includes('--folder-upload');
const editTest=process.argv.includes('--edit-text');
const rotationTest=process.argv.includes('--log-rotation');
const logTest=rotationTest || process.argv.includes('--logs');
const shots=process.env.REI_TEST_SCREENSHOTS ?? (process.argv.includes('--check-only')?root+'/screenshots':path.resolve('docs/plans/assets/macos-terminal',reconnectTransfer?'ssh-reconnect-transfer':keepBoth?'ssh-keep-both':backgroundTransfer?'ssh-background-transfer':folderDownload?'ssh-folder-download':folderTest?'ssh-folder-upload':editTest?'ssh-text-editor':rotationTest?'ssh-log-rotation':logTest?'ssh-file-log':'ssh-file-browser'));
const config=root+'/ssh_config',cwd='/srv/checkout',log=logTest?'app.log':"订单 John's.log",upload='巡检 记录.bin',archive="归档 John's";
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const containers=[],payload=randomBytes(65536);
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let app,page;
async function host(alias){
  const id=docker('run','--rm','-d','-p','127.0.0.1::22','reipanel-ssh-smoke:local');
  containers.push(id);
  const run=(...args)=>docker('exec',id,...args);
  const put=(file,content)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:content});
  const key=run('sh','-ec','for n in $(seq 1 50); do [ -s /etc/ssh/ssh_host_ed25519_key.pub ] && break; sleep 0.1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  put('/home/tester/.ssh/authorized_keys',await readFile(root+'/key.pub'));run('chown','-R','tester:tester','/home/tester/.ssh');
  run('mkdir','-p',cwd+'/logs/'+archive,cwd+'/config');put(cwd+'/logs/'+log,alias+' only\n');
  put(cwd+'/logs/.rotate','7');put(cwd+'/logs/error.log','');put(cwd+'/README.md',alias+' files');run('chown','-R','tester:tester',cwd);
  const port=Number(docker('port',id,'22/tcp').split(':').at(-1));
  return {id,alias,port,run,put,key:'[127.0.0.1]:'+port+' '+key};
}
try{
  await mkdir(shots,{recursive:true});await writeFile(root+'/'+upload,payload);
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  const qa=await host('qa'),prod=await host('prod');
  await writeFile(root+'/known_hosts',qa.key+'\n'+prod.key+'\n');
  await writeFile(config,'Host qa prod\n HostName 127.0.0.1\n User tester\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  await page.evaluate(hosts=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(hosts)),[qa,prod].map(h=>({name:h.alias,target:'tester@'+h.alias,port:h.port,config})));
  const panel=page.getByRole('dialog',{name:'SSH 文件传输',exact:true});
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  async function run(command){await editor.fill(command);await editor.press('Enter');await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();}
  async function connect(alias){
    await openTerminalTool(page,'SSH 主机');await button(page,'连接 '+alias).click();await run('cd /srv/checkout && echo $$ > /tmp/start.pid');
  }
  const openFiles=()=>openTerminalTool(page,'SSH 文件传输');
  const logs=async()=>{await openFiles();await button(panel,'logs').dblclick();await button(panel,log).waitFor();};
  async function verifyLogRotation(){
    const file=cwd+'/logs/'+log,rotated=file+'.1';
    const append=(path,line)=>qa.run('sh','-ec','printf "%s\\n" "$2" >> "$1"','--',path,line);
    qa.put(file,'开始记录\n');await connect('qa');await editor.fill('echo QA');
    await logs();await button(panel,log).click();await button(panel,'查看日志').click();
    const viewer=page.getByRole('dialog',{name:'查看日志'}),output=viewer.getByLabel('日志原文');
    await viewer.getByText('最近 200 行',{exact:true}).waitFor();await button(viewer,'跟随').click();
    await output.filter({hasText:'开始记录'}).waitFor();
    const pid=qa.run('pidof','tail');
    append(file,'轮转前 001');await output.filter({hasText:'轮转前 001'}).waitFor();
    qa.run('mv',file,rotated);await new Promise(resolve=>setTimeout(resolve,2000));
    assert.equal(await output.textContent(),'开始记录\n轮转前 001\n');
    qa.put(file,'轮转后 002\n');await output.filter({hasText:'轮转后 002'}).waitFor();
    append(rotated,'旧文件专属');append(file,'当前文件 003');
    await output.filter({hasText:'当前文件 003'}).waitFor();
    assert.equal(await output.textContent(),'开始记录\n轮转前 001\n轮转后 002\n当前文件 003\n');
    assert.equal(qa.run('pidof','tail'),pid);
    await viewer.screenshot({path:shots+'/continued.png',animations:'disabled'});
    await button(viewer,'关闭').click();
    qa.run('sh','-ec','for i in $(seq 1 60); do [ ! -d /proc/$1 ] && exit 0; sleep .05; done; exit 1','--',pid);
    assert.equal(await editor.inputValue(),'echo QA');
    console.log(JSON.stringify({gapSeconds:2,lines:['开始记录','轮转前 001','轮转后 002','当前文件 003'],pid,tailExited:true}));
  }
  async function verifyLogViewer(){
    const file=cwd+'/logs/'+log;
    const seed=alias=>Array.from({length:240},(_,i)=>alias+' '+String(i+1).padStart(3,'0')).join('\n')+'\n';
    const append=(h,line)=>h.run('sh','-c','printf "%s\\n" "$2" >> "$1"','--',file,line);
    const tailPid=h=>h.run('sh','-c','pidof tail || :');
    for(const h of [prod,qa])h.put(file,seed(h.alias));
    const viewer=page.getByRole('dialog',{name:'查看日志',exact:true}),output=viewer.getByLabel('日志原文');
    const view=async()=>{await logs();await button(panel,log).click();await button(panel,'查看日志').click();
      await viewer.getByText('最近 200 行',{exact:true}).waitFor();};
    const expected=alias=>seed(alias).split('\n').slice(40).join('\n');
    await connect('prod');await view();assert.equal(await output.textContent(),expected('prod'));
    await button(viewer,'返回目录').click();assert.equal(await button(panel,log).getAttribute('aria-pressed'),'true');
    await button(panel,'关闭').click();
    await connect('qa');await editor.fill('echo  end');await editor.evaluate(el=>el.setSelectionRange(5,5));
    await view();assert.equal(await output.textContent(),expected('qa'));assert.equal(tailPid(qa),'');
    await viewer.screenshot({path:shots+'/preview.png',animations:'disabled'});
    await button(viewer,'跟随').click();
    await output.getByText('qa 240',{exact:false}).waitFor();
    const pid=tailPid(qa);assert.match(pid,/^\d+$/);assert.equal(tailPid(prod),'');
    const marker='ERROR 订单校验失败 · QA';
    append(prod,'ERROR PROD ONLY');append(qa,marker);
    await output.getByText(marker,{exact:false}).waitFor();
    assert.equal(await output.textContent(),expected('qa')+marker+'\n');
    await viewer.screenshot({path:shots+'/following.png',animations:'disabled'});
    await button(viewer,'暂停').click();await viewer.getByText('已暂停',{exact:true}).waitFor();
    await output.evaluate((el,marker)=>{
      el.focus();const node=el.firstChild,offset=node.textContent.indexOf(marker),range=document.createRange();
      range.setStart(node,offset);range.setEnd(node,offset+marker.length);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
      // Exercise the native keyboard copy event without replacing the user's clipboard.
      el.addEventListener('copy',event=>{if(event.isTrusted)el.dataset.copied=selection.toString();event.preventDefault();},{once:true});
    },marker);
    await page.keyboard.press('Meta+c');assert.equal(await output.getAttribute('data-copied'),marker);
    const scroll=await output.evaluate(el=>{el.scrollTop-=80;return el.scrollTop;});
    append(qa,'QA AFTER PAUSE');await new Promise(resolve=>setTimeout(resolve,1500));
    assert.equal(await output.textContent(),expected('qa')+marker+'\n');
    assert.equal(await page.evaluate(()=>getSelection().toString()),marker);
    assert.equal(await output.evaluate(el=>el.scrollTop),scroll);
    await output.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await viewer.screenshot({path:shots+'/paused.png',animations:'disabled'});
    await button(viewer,'继续跟随').click();await output.getByText('QA AFTER PAUSE',{exact:false}).waitFor();
    assert.equal(await output.textContent(),expected('qa')+marker+'\nQA AFTER PAUSE\n');assert.equal(tailPid(qa),pid);
    await button(viewer,'关闭').click();await viewer.waitFor({state:'hidden'});
    qa.run('sh','-ec','for i in $(seq 1 60); do [ ! -d /proc/$1 ] && exit 0; sleep .05; done; exit 1','--',pid);
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
    assert.equal(await editor.inputValue(),'echo  end');assert.equal(await editor.evaluate(el=>el.selectionStart),5);
    await page.keyboard.insertText('QA');assert.equal(await editor.inputValue(),'echo QA end');
    await run('echo $$ > /tmp/final.pid');assert.equal(qa.run('cat','/tmp/final.pid'),qa.run('cat','/tmp/start.pid'));
    console.log(JSON.stringify({preview:200,first:'qa 041',last:'qa 240',tailPid:pid,tailExited:true,copy:marker,sshPid:qa.run('cat','/tmp/final.pid')}));
  }
  if(reconnectTransfer){
    const {verifyReconnectTransfer}=await import('./terminal-ssh-reconnect-transfer-scenario.mjs');
    await verifyReconnectTransfer({app,page,panel,root,shots,cwd,connect,openFiles,qa,prod});
  }else if(keepBoth){
    const {verifyKeepBoth}=await import('./terminal-ssh-keep-both-scenario.mjs');
    await verifyKeepBoth({app,page,panel,root,shots,cwd,connect,openFiles,qa,prod});
  }else if(backgroundTransfer){
    const {verifyBackgroundTransfer}=await import('./terminal-ssh-background-transfer-scenario.mjs');
    await verifyBackgroundTransfer({app,page,panel,editor,root,shots,cwd,connect,openFiles,run,qa,prod});
  }else if(folderDownload){
    const {verifyFolderDownload}=await import('./terminal-ssh-folder-download-scenario.mjs');
    await verifyFolderDownload({app,panel,root,shots,cwd,connect,openFiles,qa,prod,log,archive});
  }else if(folderTest){
    const {verifyFolderUpload}=await import('./terminal-ssh-folder-upload-scenario.mjs');
    await verifyFolderUpload({app,page,panel,pane,root,shots,cwd,connect,qa,prod});
  }else if(editTest){
    const {verifyEdit}=await import('./terminal-ssh-text-editor-scenario.mjs');
    await verifyEdit({qa,prod,connect,openFiles,panel,page,editor,shots,docker});
  }else if(rotationTest){
    await verifyLogRotation();
  }else if(logTest){
    await verifyLogViewer();
  }else{
    await connect('prod');await logs();await button(panel,log).click();
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},root+'/prod.log');
    await button(panel,'下载到…').click();await panel.waitFor({state:'hidden'});assert.equal(await readFile(root+'/prod.log','utf8'),'prod only\n');
    await connect('qa');await editor.fill('echo  end');await editor.evaluate(el=>el.setSelectionRange(5,5));
    await logs();await button(panel,'.rotate').waitFor();
    await button(panel,archive).focus();await page.keyboard.press('Enter');await panel.getByText('目录为空').waitFor();
    await button(panel,'前往 '+cwd+'/logs').click();await button(panel,log).click();
    await panel.screenshot({path:shots+'/logs.png',animations:'disabled'});
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},root+'/qa.log');
    await button(panel,'下载到…').click();await panel.waitFor({state:'hidden'});assert.equal(await readFile(root+'/qa.log','utf8'),'qa only\n');
    await logs();
    const next='retry-after-conflict.txt';
    await writeFile(root+'/'+next,'retry contents');
    qa.put(cwd+'/logs/'+next,'existing');
    await app.evaluate(({dialog},files)=>{const original=dialog.showOpenDialog;dialog.showOpenDialog=async(win,options)=>{
      if(options.title!=='选择要上传的文件')return original.call(dialog,win,options);
      dialog.showOpenDialog=original;return {canceled:false,filePaths:files};
    };},[root+'/'+upload,root+'/'+next]);
    await button(panel,'上传到此处').click();await panel.getByText(cwd+'/logs',{exact:true}).waitFor();await panel.getByText(upload,{exact:true}).waitFor();
    await panel.screenshot({path:shots+'/upload.png',animations:'disabled'});
    const missing=(h,file)=>h.run('sh','-c','test ! -e "$1" && echo absent','--',file)==='absent';
    assert.ok(missing(qa,cwd+'/logs/'+upload));await button(panel,'上传').click();await panel.getByRole('alert').waitFor();
    assert.equal(await panel.getByText(upload,{exact:true}).count(),0);
    await panel.getByText(next,{exact:true}).waitFor();
    assert.equal(qa.run('cat',cwd+'/logs/'+next),'existing');
    await panel.screenshot({path:shots+'/upload-retry.png'});
    qa.run('mv',cwd+'/logs/'+next,cwd+'/logs/existing.txt');
    await button(panel,'重试未上传项').click();await panel.waitFor({state:'hidden'});
    assert.equal(qa.run('cat',cwd+'/logs/'+next),'retry contents');
    assert.deepEqual(execFileSync('docker',['exec',qa.id,'cat',cwd+'/logs/'+upload]),payload);
    assert.ok(missing(prod,cwd+'/logs/'+upload));assert.ok(missing(qa,cwd+'/'+upload));
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
    assert.equal(await editor.inputValue(),'echo  end');assert.equal(await editor.evaluate(el=>el.selectionStart),5);
    await page.keyboard.insertText('QA');assert.equal(await editor.inputValue(),'echo QA end');
    await run('pwd > /tmp/final.cwd && echo $$ > /tmp/final.pid');assert.equal(qa.run('cat','/tmp/final.cwd'),cwd);
    assert.equal(qa.run('cat','/tmp/final.pid'),qa.run('cat','/tmp/start.pid'));
    console.log(JSON.stringify({qaDownload:'qa only',prodDownload:'prod only',bytes:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),cwd,originalPid:true,draftCursor:5}));
  }
} catch(reason){if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-1600));throw reason;}
finally{
  try{if(app){const closed=app.close();await button(page,'停止并退出').click({timeout:2500}).catch(()=>{});await closed;}}
  finally{for(const id of containers)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}
