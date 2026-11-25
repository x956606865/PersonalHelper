import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';

const root=await mkdtemp('/private/tmp/rei-disk-'), workspace=root+'/workspace';
const shots=path.resolve('docs/plans/assets/macos-terminal/disk-usage');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let container,app,page;
try {
  await mkdir(shots,{recursive:true});
  await mkdir(workspace+'/cache/objects',{recursive:true});await mkdir(workspace+'/logs');
  await writeFile(workspace+'/cache/objects/sample',Buffer.alloc(4*1024*1024,65));
  await writeFile(workspace+'/logs/sample',Buffer.alloc(1024*1024,66));
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  container=docker('run','--rm','-d','-p','127.0.0.1::22','reipanel-ssh-smoke:local');
  const run=(...args)=>docker('exec',container,...args);
  const put=(file,content)=>execFileSync('docker',['exec','-i',container,'sh','-c','cat > "$1"','--',file],{input:content});
  const key=run('sh','-ec','for n in $(seq 1 50); do [ -s /etc/ssh/ssh_host_ed25519_key.pub ] && break; sleep 0.1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  put('/home/tester/.ssh/authorized_keys',await readFile(root+'/key.pub'));run('chown','-R','tester:tester','/home/tester/.ssh');
  run('sh','-ec','mkdir -p "$1/cache" "$1/logs/archive" "$2"; dd if=/dev/zero of="$1/logs/archive/sample" bs=1M count=6 2>/dev/null; dd if=/dev/zero of="$1/cache/sample" bs=1M count=1 2>/dev/null','--',workspace,root+'/slow');
  // Pause the real du in the slow directory so even a fast host exercises cancellation during traversal.
  put('/usr/local/bin/du','#!/bin/sh\nif [ "$PWD" = "'+root+'/slow" ]; then echo $$ > /tmp/scan.pid; fi\nexec /usr/bin/du "$@"\n');
  run('chmod','755','/usr/local/bin/du');
  run('sh','-ec','cd "$1"; for d in $(seq 1 60); do mkdir "$d"; for f in $(seq 1 250); do : > "$d/$f"; done; done','--',root+'/slow');
  const port=Number(docker('port',container,'22/tcp').split(':').at(-1)),config=root+'/ssh_config';
  await writeFile(root+'/known_hosts','[127.0.0.1]:'+port+' '+key+'\n');
  await writeFile(config,'Host disk-qa\n HostName 127.0.0.1\n User tester\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  await page.evaluate(profile=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([profile])),{name:'磁盘 QA',target:'tester@disk-qa',config,port});
  const tab=page.locator('.terminal-tab[aria-selected=true]'),localTab=await tab.getAttribute('id');
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const cmd=async command=>{await editor.fill(command);await editor.press('Enter');await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();};
  await cmd('cd '+workspace);await editor.fill('echo local');
  await openTerminalTool(page,'系统性能');
  const open=()=>button(page,'查看磁盘空间').click();
  const panel=page.getByRole('dialog',{name:'磁盘空间'}),field=panel.getByLabel('扫描目录');
  const region=panel.getByRole('region',{name:'子目录占用'}),rows=region.locator('li');
  const scan=async dir=>{await field.fill(dir);await button(panel,'扫描').click();await region.getByText(dir,{exact:true}).waitFor();};
  async function check(remote) {
    await open();await panel.getByText(remote?'tester@disk-qa:'+port:'本机 Mac',{exact:true}).waitFor();
    await button(panel,'/').waitFor();await button(panel,'/').click();assert.equal(await field.inputValue(),'/');
    assert.equal(await region.count(),0);
    await scan(workspace);
    const names=remote?['logs','cache']:['cache','logs'];
    assert.deepEqual(await rows.locator('span').allTextContents(),names);
    const sizes=[];
    for(const [index,name] of names.entries()){
      const dir=workspace+'/'+name;
      const raw=remote?run('/usr/bin/du','-sk',dir):execFileSync('/usr/bin/du',['-sk',dir],{encoding:'utf8'});
      const size=Number(raw.split(/\s/)[0])*1024;sizes.push(size);
      assert.equal(await rows.nth(index).locator('strong').getAttribute('title'),size+' B');
    }
    await panel.screenshot({path:shots+(remote?'/ssh.png':'/mac.png'),animations:'disabled'});
    await rows.first().getByRole('button').click();await region.getByText(remote?'archive':'objects',{exact:true}).waitFor();
    await button(panel,'上一级').click();await region.getByText(workspace,{exact:true}).waitFor();
    return sizes;
  }
  const mac=await check(false);
  await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo local');
  await openTerminalTool(page,'SSH 主机');await button(page,'连接 磁盘 QA').click();
  await cmd('cd '+workspace+' && echo $$ > /tmp/shell.pid');
  await editor.fill('echo remote');const ssh=await check(true);
  docker('exec','-d',container,'sh','-ec','while [ ! -s /tmp/scan.pid ]; do sleep .01; done; p=$(cat /tmp/scan.pid); while [ "$(cat /proc/$p/comm)" != du ]; do test -d /proc/$p; done; kill -STOP "$p"; touch /tmp/paused');
  await field.fill(root+'/slow');await button(panel,'扫描').click();
  run('sh','-ec','for n in $(seq 1 150); do [ -e /tmp/paused ] && exit 0; sleep .02; done; exit 1');
  const pid=run('cat','/tmp/scan.pid');assert.equal(run('cat','/proc/'+pid+'/comm'),'du');
  await button(panel,'取消扫描').click();
  // Resume only after the kernel reports that SIGTERM reached the stopped remote process.
  run('sh','-ec','for n in $(seq 1 150); do grep -Eq "^ShdPnd:[[:space:]]*[[:xdigit:]]*4[[:xdigit:]]{3}$" /proc/$1/status && exit 0; sleep .02; done; exit 1','--',pid);
  run('kill','-CONT',pid);await panel.getByText('扫描已取消').waitFor();
  assert.equal(run('sh','-c','test ! -d /proc/$1 && echo stopped','--',pid),'stopped');
  await panel.screenshot({path:shots+'/cancelled.png',animations:'disabled'});
  await button(panel,'关闭').click();await panel.waitFor({state:'hidden'});assert.equal(await editor.inputValue(),'echo remote');
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
  await page.keyboard.insertText('-ok');assert.equal(await editor.inputValue(),'echo remote-ok');
  await cmd('echo $$ > /tmp/after.pid');assert.equal(run('cat','/tmp/after.pid'),run('cat','/tmp/shell.pid'));
  await page.locator('[id="'+localTab+'"]').click();assert.equal(await editor.inputValue(),'echo local');
  console.log(JSON.stringify({mac,ssh,cancelledRemoteDu:pid,originalShell:run('cat','/tmp/shell.pid')}));
} finally {
  try{if(app){const closed=app.close();await button(page,'停止并退出').click({timeout:2000}).catch(()=>{});await closed;}}
  finally{if(container)docker('stop','-t','1',container);await rm(root,{recursive:true,force:true});}
}
