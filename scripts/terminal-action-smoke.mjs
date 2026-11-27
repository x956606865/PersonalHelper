import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,chmod} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-action-');
const bound=process.argv.includes('--bound-host');
const batch=process.argv.includes('--batch');
const liveLogs=batch || process.argv.includes('--live-logs')?await import('./terminal-action-live-logs.mjs'):undefined;
const promptInput=process.argv.includes('--prompt-input');
const shots=process.env.REI_TEST_SCREENSHOTS ?? (process.argv.includes('--check-only')?root+'/shots':path.resolve('docs/plans/assets/macos-terminal',bound?'action-bound-host':batch?'action-batch':liveLogs?'action-live-logs':promptInput?'action-prompt-input':'actions'));
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const containers=[];
const cwd='/srv/services', name='查看服务日志';
const command='./service-logs api 20 "ready"';
const script=promptInput?`#!/bin/sh
set -eu
echo run >> runs
printf '请输入服务名：'
IFS= read -r service
printf '显示多少行？'
IFS= read -r lines
printf '%s\\n' "$#" "$1" "$service" "$lines" > received
printf '是否保存到文件？ [y/N] '
IFS= read -r save
printf '%s\\n' "$save" > answered
printf '请输入服务名：'
IFS= read -r second_service
echo "$second_service" > second-service
printf '已读取 %s 的 %s 行日志\\n' "$service" "$lines"
`:`#!/bin/sh
set -eu
printf 'run\\n' >> runs
printf '%s\\n' "$#" "$1" "$2" "$3" "$PWD" > received
printf '继续显示日志？ [y/N] '
IFS= read -r answer
printf '%s\\n' "$answer" > answered
printf 'logs for %s: %s\\n' "$1" "$3"
`;
const fixtureImage=process.env.REI_ACTION_IMAGE || 'reipanel-ssh-draft-smoke:local';
const b=(scope,name)=>scope.getByRole('button',{name,exact:true});
let app,page;
async function waitFor(check){
  const end=Date.now()+10000;
  while(true){try{return await check();}catch(error){if(Date.now()>end)throw error;await delay(100);}}
}
async function host(label){
  const id=docker('run','--rm','-d','--hostname',label,'-p','127.0.0.1::22',fixtureImage,'sh','-ec',
    'passwd -d root >/dev/null; mkdir -p -m 700 /root/.ssh; ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=prohibit-password');
  containers.push(id);
  const exec=(...args)=>docker('exec',id,...args);
  const put=(file,data)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:data});
  await waitFor(()=>exec('test','-s','/etc/ssh/ssh_host_ed25519_key.pub'));
  put('/root/.ssh/authorized_keys',await readFile(root+'/key.pub'));exec('chmod','600','/root/.ssh/authorized_keys');
  exec('mkdir','-p',cwd);
  if(!batch || label==='ops-a'){put(cwd+'/service-logs',liveLogs?.logScript??script);exec('chmod','755',cwd+'/service-logs');}
  const port=docker('port',id,'22/tcp').split(':').at(-1);
  return {label,port,exec,put,key:'[127.0.0.1]:'+port+' '+exec('cat','/etc/ssh/ssh_host_ed25519_key.pub')};
}
async function launch(config){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});await b(page,'终端').click();
}
async function closeApp(){
  if(!app)return;
  const closing=app.close();await b(page,'停止并退出').click({timeout:2000}).catch(()=>{});await closing;app=undefined;
}
try {
  await mkdir(shots,{recursive:true});execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  const a=await host('ops-a'),target=await host('ops-b'), config=root+'/ssh_config';
  await writeFile(root+'/known_hosts',[a.key,target.key].join('\n')+'\n');
  await writeFile(config,'Host ops-a ops-b\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  await launch(config);
  if(bound)await (await import('./terminal-action-bound-host.mjs')).verifyBoundAction({app,page,hosts:[a,target],config,shots,relaunch:async()=>{await closeApp();await launch(config);return page;}});
  else if(batch)await (await import('./terminal-action-batch.mjs')).exerciseBatch({page,hosts:[a,target],config,cwd,shots});
  else if(liveLogs)await liveLogs.exercise({page,hosts:[a,target],config,cwd,shots,relaunch:async()=>{await closeApp();await launch(config);return page;}});
  else if(promptInput)await verifyPromptInput(a,target,config);
  else await verifyArguments(a,target,config);
} catch(error){if(page)console.error((await page.locator('body').innerText()).slice(-3600));throw error;}
finally {try{await closeApp();}finally{for(const id of containers)docker('stop','-t','0',id);await rm(root,{recursive:true,force:true});}}

async function verifyArguments(a,target,config){
  await openTerminalTool(page,'新增运维按钮');
  const creation=page.getByRole('dialog',{name:'新增运维按钮',exact:true});
  await creation.getByLabel('执行目标').selectOption('current');
  await creation.getByLabel('名称',{exact:true}).fill(name);const source=creation.getByLabel('命令原文');await source.fill(command);
  async function mark(literal,label,type) {
    await source.press('Meta+a');await source.press('ArrowLeft');
    for(let i=0;i<command.indexOf(literal);i++)await source.press('ArrowRight');
    for(const char of literal)await source.press('Shift+ArrowRight');
    await b(creation,'将选中文字设为参数').click();await creation.getByLabel('参数名称').last().fill(label);
    await creation.getByLabel('输入类型',{exact:true}).last().selectOption(type);
  }
  await mark('api','服务','choice');await creation.getByLabel('选项（每行一个，含默认值）').fill('api\napi worker');await mark('20','行数','number');await mark('ready','关键词','text');
  await b(creation,'保存').click();
  await closeApp();await launch(config);
  const local=page.locator('.terminal-pane[data-focused=true]:visible');
  const localEditor=local.getByRole('textbox',{name:'命令编辑器'});
  const localCwd=root+'/local';
  await mkdir(localCwd);await writeFile(localCwd+'/service-logs',script);await chmod(localCwd+'/service-logs',0o755);
  await localEditor.fill('cd '+localCwd);await localEditor.press('Enter');await local.getByRole('group',{name:'cd '+localCwd,exact:true}).getByLabel('退出 0').waitFor();
  const pin=page.locator('.terminal-action-pin').getByText(name,{exact:true});
  await pin.waitFor();await page.locator('.terminal-bar').screenshot({path:path.join(shots,'toolbar.png')});await pin.click();
  const localDialog=page.getByRole('dialog',{name,exact:true});
  await localDialog.getByText(localCwd,{exact:true}).waitFor();
  assert.match(await localDialog.innerText(),/本机 Mac/);
  const localPreview=await localDialog.getByLabel('最终命令').innerText();
  await b(localDialog,'在新窗格运行').click();
  const answer=local.getByRole('group',{name:'交互式输入'}).getByRole('listbox');await answer.press('y');await answer.press('Enter');
  await local.getByRole('group',{name:localPreview,exact:true}).getByLabel('退出 0').waitFor();
  assert.deepEqual((await readFile(localCwd+'/received','utf8')).trimEnd().split('\n'),['3','api','20','ready',localCwd]);
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  async function connect(t){
    await openTerminalTool(page,'SSH 主机');await b(page,'新增连接').click();await page.getByRole('radio',{name:'SSH 配置'}).check();
    await page.getByLabel('主机地址或 SSH 别名').fill('root@'+t.label);await page.getByLabel('端口',{exact:true}).fill(t.port);await page.getByLabel('配置文件路径',{exact:true}).fill(config);
    await b(page,'保存连接').click();await b(page,'连接 root@'+t.label+':'+t.port).click();
    const cd='cd '+cwd;await editor.fill(cd);await editor.press('Enter');await pane.getByRole('group',{name:cd,exact:true}).getByLabel('退出 0').waitFor();
    await editor.fill('echo '+t.label+'-draft');
  }
  await connect(a);await pin.click();
  const dialog=page.getByRole('dialog',{name,exact:true});assert.match(await dialog.innerText(),/root@ops-a/);await b(dialog,'取消').click();
  await connect(target);const origin=await pane.getAttribute('id');
  const keyword="台北's logs";
  async function prepare(){
    await pin.click();assert.match(await dialog.innerText(),/root@ops-b/);assert.match(await dialog.innerText(),/\/srv\/services/);
    await dialog.getByLabel('服务',{exact:true}).selectOption('api worker');await dialog.getByLabel('行数').fill('50');await dialog.getByLabel('关键词').fill(keyword);
    return await dialog.getByLabel('最终命令').innerText();
  }
  await prepare();await b(dialog,'取消').click();assert.equal(await editor.inputValue(),'echo ops-b-draft');
  for(const t of [a,target])t.exec('test','!','-e',cwd+'/runs');
  const preview=await prepare();await dialog.screenshot({path:path.join(shots,'preview.png')});
  await b(dialog,'在新窗格运行').click();
  await waitFor(()=>assert.equal(target.exec('sh','-c','cd /srv/services && if test -f received; then cat received; fi'),['3','api worker','50',keyword,cwd].join('\n')));
  await pane.getByRole('group',{name:'交互式输入'}).getByRole('listbox').waitFor();
  await pane.screenshot({path:path.join(shots,'interactive.png')});
  await pane.getByRole('group',{name:'交互式输入'}).getByRole('listbox').press('y');
  await pane.getByRole('group',{name:'交互式输入'}).getByRole('listbox').press('Enter');
  await pane.getByRole('group',{name:preview,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(target.exec('cat',cwd+'/answered'),'y');assert.equal(target.exec('cat',cwd+'/runs'),'run');
  a.exec('test','!','-e',cwd+'/runs');
  const originalEditor=page.locator('#'+origin).getByRole('textbox',{name:'命令编辑器'});await originalEditor.click();await originalEditor.press('End');await originalEditor.pressSequentially('-continued');
  assert.equal(await originalEditor.inputValue(),'echo ops-b-draft-continued');
  await page.locator('.terminal-workspace').screenshot({path:path.join(shots,'result.png')});
  console.log(JSON.stringify({target:'ops-b',directory:cwd,preview,received:['api worker','50',keyword],runs:{a:0,b:1},answer:'y',restoredPin:true,originalDraft:await originalEditor.inputValue()}));
}

async function verifyPromptInput(a,target,config){
  await openTerminalTool(page,'新增运维按钮');
  const form=page.getByRole('dialog',{name:'新增运维按钮'}), title='读取服务日志';
  await form.getByLabel('执行目标').selectOption('current');
  await form.getByLabel('名称',{exact:true}).fill(title);
  const source=form.getByLabel('命令原文');
  await source.fill('./service-logs api');await source.press('End');
  for(const _ of 'api')await source.press('Shift+ArrowLeft');
  await b(form,'将选中文字设为参数').click();
  await form.getByLabel('参数名称').fill('服务');
  await b(form,'用于回答脚本提示').click();await form.getByLabel('脚本提示原文').fill('请输入服务名：');
  await b(form,'添加交互输入').click();await form.getByLabel('默认回答').fill('20');
  const linePrompt=form.getByLabel('脚本提示原文').last();
  await linePrompt.fill('请输入服务名：');await b(form,'保存').click();
  await form.getByRole('alert').getByText('同一个脚本提示只能绑定一个回答。').waitFor();
  await linePrompt.fill('显示多少行？');await b(form,'保存').click();
  await closeApp();await launch(config);
  await page.evaluate(profiles=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(profiles)),
    [a,target].map(h=>({name:h.label,target:'root@'+h.label,port:Number(h.port),config})));
  await openTerminalTool(page,'SSH 主机');await b(page,'连接 '+target.label).click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+cwd);await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+cwd,exact:true}).getByLabel('退出 0').waitFor();
  const origin=await pane.getAttribute('id');
  await editor.fill('echo 等会继续');
  const pin=page.locator('.terminal-action-pin').getByText(title,{exact:true}),dialog=page.getByRole('dialog',{name:title});
  await pin.click();await b(dialog,'取消').click();
  target.exec('test','!','-e',cwd+'/runs');
  await pin.click();await dialog.getByLabel('服务',{exact:false}).fill('checkout-api');
  await dialog.getByLabel('显示多少行？').fill('80');
  const command=await dialog.getByLabel('最终命令').innerText();
  assert.equal(command,'./service-logs checkout-api');
  await dialog.screenshot({path:shots+'/preview.png'});
  await b(dialog,'在新窗格运行').click();
  const manual=pane.getByRole('group',{name:'交互式输入'});
  await manual.getByText('是否保存到文件？',{exact:true}).waitFor();
  assert.equal(target.exec('cat',cwd+'/received'),'1\ncheckout-api\ncheckout-api\n80');
  assert.equal(target.exec('cat',cwd+'/runs'),'run');target.exec('test','!','-e',cwd+'/answered');
  await pane.screenshot({path:shots+'/manual.png'});
  await manual.getByRole('listbox').press('n');await manual.getByRole('listbox').press('Enter');
  const repeated=manual.getByRole('textbox',{name:'请输入服务名：'});
  await repeated.waitFor();target.exec('test','!','-e',cwd+'/second-service');
  await repeated.fill('manually-reviewed');await repeated.press('Enter');
  await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(target.exec('cat',cwd+'/second-service'),'manually-reviewed');
  assert.equal(target.exec('cat',cwd+'/answered'),'n');
  assert.equal(target.exec('cat',cwd+'/runs'),'run');a.exec('test','!','-e',cwd+'/runs');
  assert.equal(await page.locator('#'+origin).getByRole('textbox',{name:'命令编辑器'}).inputValue(),'echo 等会继续');
  const later="printf '请输入服务名：'; read -r next; print -r -- \"$next\" > later-answer";
  await editor.fill(later);await editor.press('Enter');
  const input=manual.getByRole('textbox',{name:'请输入服务名：'});
  await input.waitFor();target.exec('test','!','-e',cwd+'/later-answer');
  await input.fill('manual-only');await input.press('Enter');
  await pane.getByRole('group',{name:later,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(target.exec('cat',cwd+'/later-answer'),'manual-only');
  console.log(JSON.stringify({target:target.label,command,received:['checkout-api','80'],manual:'n',launches:1}));
}
