import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-ops-check-'),shots=path.resolve('docs/plans/assets/review-2026-11-27/ops');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const systemd=process.argv.includes('--systemd');
const results={};
let id,app,page;
try{
  await mkdir(shots,{recursive:true});execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  id=systemd?docker('run','--rm','-d','--cgroupns','private','--cap-add','SYS_ADMIN','--tmpfs','/run','--tmpfs','/tmp','-e','container=docker','-p','127.0.0.1::22','reipanel-firewall-full:local','sh','-ec','mount -o remount,rw /sys/fs/cgroup; exec /sbin/init --unit=multi-user.target'):
    docker('run','--rm','-d','--cap-add','NET_ADMIN','-p','127.0.0.1::22','reipanel-ssh-draft-smoke:local','sh','-ec','mkdir -p /root/.ssh; cp /usr/share/zoneinfo/Asia/Taipei /tmp/localtime; mv -f /tmp/localtime /etc/localtime; rm -f /etc/timezone; ssh-keygen -A; passwd -d root >/dev/null; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=prohibit-password -o AllowTcpForwarding=local -o "PermitOpen=127.0.0.53:5380 [fe80::53%lo]:8080"');
  const host=(...args)=>docker('exec',id,...args);
  const put=(file,body)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:body});
  for(let i=0;i<80;i++){
    const ready=host('sh','-c',systemd?'systemctl is-active ssh || :':'test -s /etc/ssh/ssh_host_ed25519_key.pub && echo active || :');
    if(ready==='active')break;
    await sleep(250);
  }
  host('mkdir','-p','/root/.ssh');host('chmod','700','/root/.ssh');host('passwd','-d','root');
  put('/root/.ssh/authorized_keys',await readFile(root+'/key.pub'));host('chmod','600','/root/.ssh/authorized_keys');
  const port=Number(docker('port',id,'22/tcp').split(':').at(-1));
  await writeFile(root+'/hosts','[127.0.0.1]:'+port+' '+host('cat','/etc/ssh/ssh_host_ed25519_key.pub')+'\n');
  const config=root+'/config';await writeFile(config,'Host review-ops\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/hosts\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  await page.evaluate(profile=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([profile])),{name:'运维 QA',target:'root@review-ops',config,port});
  await openTerminalTool(page,'SSH 主机');await button(page,'连接 运维 QA').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('pwd');await editor.press('Enter');await pane.getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
  const shot=(panel,name)=>panel.screenshot({path:shots+'/'+name+'.png',animations:'disabled'});
  if(systemd){
    const unit='review-retry.service';
    put('/run/systemd/system/'+unit,'[Service]\nExecStart=/bin/false\nRestart=always\nRestartSec=30\n');
    host('systemctl','daemon-reload');host('systemctl','start',unit);
    await openTerminalTool(page,'系统服务');
    const panel=page.getByRole('dialog',{name:'系统服务',exact:true});
    await panel.getByRole('searchbox').fill(unit);
    await panel.getByRole('button',{name:new RegExp(unit+'.*auto-restart')}).click();
    assert.ok(await button(panel,'停止').isEnabled());await shot(panel,'systemd-restart');
    await button(panel,'停止').click();await button(page,'确认停止').click();await panel.getByText('已停止',{exact:true}).waitFor();
    assert.equal(host('systemctl','show','-p','ActiveState','--value',unit),'inactive');results.systemd='auto-restart → inactive';
  }else{
    // Align the space after Ready with the final column of the actual PTY.
    const promptCommand="sh -c 'set -- $(stty size); printf \"%*sReady \" \"$(($2-6))\" \"\"; printf \"to continue? [y/N] \"; read answer'";
    await editor.fill(promptCommand);await editor.press('Enter');
    const confirm=pane.getByRole('group',{name:'交互式输入'});
    await confirm.getByText('Ready to continue?',{exact:true}).waitFor();
    await shot(confirm,'wrapped-prompt');await confirm.getByRole('option',{name:'否'}).click();
    await pane.getByRole('group',{name:promptCommand,exact:true}).getByLabel('退出 0').waitFor();
    results.prompt='Ready to continue?';
    const wideCommand="sh -c 'set -- $(stty size); printf \"%*s确认? [y/N] \" \"$(($2-1))\" A; read answer'";
    await editor.fill(wideCommand);await editor.press('Enter');
    await confirm.getByText('A确认?',{exact:true}).waitFor();
    await confirm.getByRole('option',{name:'否'}).click();
    await pane.getByRole('group',{name:wideCommand,exact:true}).getByLabel('退出 0').waitFor();
    results.widePrompt='A确认?';
    await openTerminalTool(page,'定时任务');const panel=page.getByRole('dialog');
    await button(panel,'新增任务').click();await panel.getByLabel('命令',{exact:true}).fill('echo review-ops');
    const schedule=panel.getByLabel('执行计划');await schedule.fill('90 2 * * *');assert.ok(await button(panel,'保存任务').isDisabled());
    await schedule.fill('  3 2 * * *  ');await panel.getByText('无法识别服务器时区，无法预览执行时间。').waitFor();
    assert.ok(await button(panel,'保存任务').isEnabled());await shot(panel,'cron-unknown-zone');
    await button(panel,'保存任务').click();await panel.getByText('echo review-ops',{exact:true}).waitFor();
    assert.match(host('crontab','-l'),/^3 2 \* \* \* echo review-ops$/m);results.cron=host('crontab','-l');
    await button(panel,'关闭').click();
    // Return a genuine partial df listing (one valid mount plus a missing path).
    put('/usr/local/bin/df','#!/bin/sh\nexec /bin/df -Pk / /does-not-exist-for-this-check\n');host('chmod','755','/usr/local/bin/df');
    await openTerminalTool(page,'系统性能');await button(page,'查看磁盘空间').click();
    await panel.getByText('部分挂载点无法读取。').waitFor();assert.ok(await button(panel,'/').isVisible());await shot(panel,'disk-partial');
    results.disk=await panel.getByRole('row').last().innerText();await button(panel,'关闭').click();
    // A deterministic ss fixture supplies the uncommon interface-qualified spelling.
    docker('exec','-d',id,'node','-e',"require('node:http').createServer((req,res)=>{res.setHeader('Connection','close');res.end('remote-scope-check')}).listen(5380,'127.0.0.53')");
    assert.equal(host('sh','-c','for i in $(seq 1 50); do wget -qO- http://127.0.0.53:5380 2>/dev/null && exit 0; sleep .1; done; exit 1'),'remote-scope-check');
    host('ip','-6','addr','add','fe80::53/128','dev','lo');
    docker('exec','-d',id,'node','-e',"require('node:http').createServer((req,res)=>res.end('ipv6-scope-check')).listen(8080,'fe80::53%lo')");
    put('/usr/local/bin/ss',"#!/bin/sh\nprintf 'LISTEN 0 128 127.0.0.53%%lo:5380 0.0.0.0:*\\nLISTEN 0 16 [fe80::53%%lo]:8080 [::]:*\\n'\n");host('chmod','755','/usr/local/bin/ss');
    await openTerminalTool(page,'监听端口');
    await button(panel.getByRole('row').filter({hasText:'127.0.0.53'}),'转发到本机').click();
    const tunnels=page.getByRole('dialog',{name:'SSH 隧道',exact:true}),listeners=page.getByRole('dialog',{name:'监听端口',exact:true});
    assert.equal(await tunnels.getByLabel('远端目标地址').inputValue(),'127.0.0.53');results.ipv4='127.0.0.53';
    const portProbe=createServer();
    await new Promise(resolve=>portProbe.listen(0,'127.0.0.1',resolve));const localPort=portProbe.address().port;
    await new Promise((resolve,reject)=>portProbe.close(err=>err?reject(err):resolve()));
    await tunnels.getByLabel('本机端口').fill(String(localPort));await button(tunnels,'开启转发').click();
    await tunnels.getByText('监听中',{exact:true}).waitFor();
    assert.equal(await (await fetch('http://127.0.0.1:'+localPort)).text(),'remote-scope-check');results.forwarded='remote-scope-check';
    await button(tunnels,'停止').click();await tunnels.getByText('已停止',{exact:true}).waitFor();
    await button(tunnels,'关闭').click();
    if(!await listeners.isVisible())await openTerminalTool(page,'监听端口');
    await button(panel.getByRole('row').filter({hasText:'fe80::53%lo'}),'转发到本机').click();
    assert.equal(await panel.getByLabel('远端目标地址').inputValue(),'fe80::53%lo');results.ipv6='fe80::53%lo';
    await tunnels.getByLabel('本机端口').fill(String(localPort));await button(tunnels,'开启转发').click();
    await tunnels.getByText('监听中',{exact:true}).waitFor();
    assert.equal(await (await fetch('http://127.0.0.1:'+localPort)).text(),'ipv6-scope-check');results.forwardedIpv6='ipv6-scope-check';
    await shot(tunnels,'tunnel-ipv6');await button(tunnels,'停止').click();
    await button(tunnels,'关闭').click();if(await listeners.isVisible())await button(listeners,'关闭').click();

  }
  await writeFile(shots+'/'+(systemd?'systemd':'ssh')+'.json',JSON.stringify(results,null,2)+'\n');
  console.log(results);
}catch(e){if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-1800));throw e;}
finally{
  try{if(app){const closing=app.close();await button(page,'停止并退出').click({timeout:1800}).catch(()=>{});await closing;}}
  finally{if(id)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}
