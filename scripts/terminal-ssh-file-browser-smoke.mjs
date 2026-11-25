import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';

const root=await mkdtemp('/private/tmp/rei-file-browser-');
const shots=path.resolve('docs/plans/assets/macos-terminal/ssh-file-browser');
const config=root+'/ssh_config',cwd='/srv/checkout',log="订单 John's.log",upload='巡检 记录.bin',archive="归档 John's";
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
  return {id,alias,port,run,key:'[127.0.0.1]:'+port+' '+key};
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
  await app.evaluate(({dialog},file)=>{const original=dialog.showOpenDialog;dialog.showOpenDialog=async(win,options)=>{
    if(options.title!=='选择要上传的文件')return original.call(dialog,win,options);
    dialog.showOpenDialog=original;return {canceled:false,filePaths:[file]};
  };},root+'/'+upload);
  await button(panel,'上传到此处').click();await panel.getByText(cwd+'/logs',{exact:true}).waitFor();await panel.getByText(upload,{exact:true}).waitFor();
  await panel.screenshot({path:shots+'/upload.png',animations:'disabled'});
  const missing=(h,file)=>h.run('sh','-c','test ! -e "$1" && echo absent','--',file)==='absent';
  assert.ok(missing(qa,cwd+'/logs/'+upload));await button(panel,'上传').click();await panel.waitFor({state:'hidden'});
  assert.deepEqual(execFileSync('docker',['exec',qa.id,'cat',cwd+'/logs/'+upload]),payload);
  assert.ok(missing(prod,cwd+'/logs/'+upload));assert.ok(missing(qa,cwd+'/'+upload));
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
  assert.equal(await editor.inputValue(),'echo  end');assert.equal(await editor.evaluate(el=>el.selectionStart),5);
  await page.keyboard.insertText('QA');assert.equal(await editor.inputValue(),'echo QA end');
  await run('pwd > /tmp/final.cwd && echo $$ > /tmp/final.pid');assert.equal(qa.run('cat','/tmp/final.cwd'),cwd);
  assert.equal(qa.run('cat','/tmp/final.pid'),qa.run('cat','/tmp/start.pid'));
  console.log(JSON.stringify({qaDownload:'qa only',prodDownload:'prod only',bytes:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),cwd,originalPid:true,draftCursor:5}));
} catch(reason){if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-1600));throw reason;}
finally{
  try{if(app){const closed=app.close();await button(page,'停止并退出').click({timeout:2500}).catch(()=>{});await closed;}}
  finally{for(const id of containers)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}
