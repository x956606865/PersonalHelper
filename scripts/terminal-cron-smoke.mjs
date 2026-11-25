import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';

const root=await mkdtemp('/private/tmp/rei-cron-');
const config=root+'/ssh_config';
const shots=path.resolve('docs/plans/assets/macos-terminal/ssh-cron');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const containers=[];
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const base='# keep this comment and spacing\nSHELL=/bin/sh\n\n';
const qaCmd="echo 'QA tick' >> /tmp/heartbeat.log",prodCmd="echo 'PROD tick' >> /tmp/heartbeat.log";
let app,page;
async function setup(name,zone,initial){
  const id=docker('run','-d','--rm','--hostname',name,'-p','127.0.0.1::22','reipanel-ssh-draft-smoke:local','sh','-ec',
    'ln -sf "/usr/share/zoneinfo/$1" /etc/localtime; ssh-keygen -A; passwd -d root >/dev/null; mkdir -p -m 700 /root/.ssh; crond -b; exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no','--',zone);
  containers.push(id);
  const run=(...args)=>docker('exec',id,...args);
  const put=(content,...args)=>execFileSync('docker',['exec','-i',id,...args],{input:content});
  await until('SSH 主机启动',()=>run('sh','-c','[ -d /root/.ssh ] && [ -s /etc/ssh/ssh_host_ed25519_key.pub ] && echo ready || :')==='ready');
  put(await readFile(root+'/key.pub'),'sh','-c','cat >/root/.ssh/authorized_keys; chmod 600 /root/.ssh/authorized_keys');
  if(initial)put(initial,'crontab','-');else run('crontab','-r');
  const table=()=>execFileSync('docker',['exec',id,'crontab','-l'],{encoding:'utf8'});
  const ticks=()=>run('sh','-c','cat /tmp/heartbeat.log 2>/dev/null || :').split('\n').filter(Boolean);
  const port=docker('port',id,'22/tcp').split(':').at(-1);
  return {name,port,run,table,ticks,put,key:'[127.0.0.1]:'+port+' '+run('cat','/etc/ssh/ssh_host_ed25519_key.pub')};
}
async function until(description,check){
  const end=Date.now()+85000;
  while(Date.now()<end){if(check())return;await delay(700);}
  throw Error('等待超时 '+description);
}
try {
  await mkdir(shots,{recursive:true});execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  const qa=await setup('qa-node','Asia/Taipei',base),prod=await setup('prod-node','Etc/UTC','');
  await writeFile(root+'/known_hosts',qa.key+'\n'+prod.key+'\n');
  await writeFile(config,'Host qa-node prod-node\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  await page.evaluate(hosts=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(hosts)),[qa,prod].map(h=>({target:'root@'+h.name,port:Number(h.port),name:h.name,config})));
  const panel=page.getByRole('dialog'),heading=name=>panel.getByRole('heading',{name,exact:true});
  async function connect(h){
    await openTerminalTool(page,'SSH 主机');await button(panel,'连接 '+h.name).click();
    const pane=page.locator('.terminal-pane[data-focused=true]:visible');
    const editor=pane.getByRole('textbox',{name:'命令编辑器'});
    await editor.fill('pwd');await editor.press('Enter');await pane.getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
    await editor.fill('echo 草稿');await openTerminalTool(page,'定时任务');await button(panel,'新增任务').waitFor();
  }
  await connect(prod);await panel.locator('.cron-host').getByText('Etc/UTC',{exact:true}).waitFor();
  await button(panel,'新增任务').click();await panel.getByLabel('执行计划').fill('* * * * *');await panel.getByLabel('命令',{exact:true}).fill(prodCmd);
  await button(panel,'保存任务').click();await heading('定时任务').waitFor();assert.equal(prod.table(),'* * * * * '+prodCmd+'\n');
  await button(panel,'关闭').click();await connect(qa);await panel.locator('.cron-host').getByText('Asia/Taipei',{exact:true}).waitFor();
  await button(panel,'新增任务').click();await panel.getByLabel('命令',{exact:true}).fill(qaCmd);
  await panel.getByLabel('执行计划').fill('0 25 * * *');assert.equal(await button(panel,'保存任务').isDisabled(),true);
  await panel.getByLabel('执行计划').fill('0 2 * * *');
  const times=await panel.locator('.cron-preview li').allTextContents();assert.equal(times.length,3);
  const first=qa.run('date','-d',times[0]+':00','+%s');const now=Number(qa.run('date','+%s'));
  assert.ok(Number(first)>now && Number(first)-now<=86400);
  assert.deepEqual(times,[0,1,2].map(days=>qa.run('date','-d','@'+(Number(first)+days*86400),'+%F %R')));
  assert.equal(qa.table(),base);await panel.screenshot({path:shots+'/preview.png'});
  await button(panel,'保存任务').click();await heading('定时任务').waitFor();
  await button(panel,'编辑').click();await panel.getByLabel('执行计划').fill('* * * * *');await button(panel,'保存任务').click();await heading('定时任务').waitFor();
  const original=base+'* * * * * '+qaCmd+'\n';assert.equal(qa.table(),original);
  const prodTable=prod.table();
  await until('两台主机的首次实际执行',()=>qa.ticks().length && prod.ticks().length);
  console.log('两台主机都已执行，正在停用 QA。');
  await button(panel,'停用').click();await button(panel,'恢复').waitFor();
  const qaBefore=qa.ticks().length,prodBefore=prod.ticks().length;
  await panel.screenshot({path:shots+'/paused.png'});
  await until('生产的下一个整分钟',()=>prod.ticks().length>prodBefore);await delay(1200);
  assert.equal(qa.ticks().length,qaBefore);const prodDuring=prod.ticks().length;
  await button(panel,'恢复').click();await button(panel,'停用').waitFor();assert.equal(qa.table(),original);
  console.log('QA 停用期间未执行，生产继续执行。已恢复 QA，等待下一个整分钟。');
  await until('QA 和生产下一次实际执行',()=>qa.ticks().length>qaBefore && prod.ticks().length>prodDuring);
  assert.deepEqual(qa.ticks(),Array(qaBefore+1).fill('QA tick'));assert.ok(prod.ticks().every(line=>line==='PROD tick'));assert.equal(prod.table(),prodTable);
  const changed=original+'# external edit\n';qa.put(changed,'crontab','-');
  await button(panel,'停用').click();await panel.getByRole('alert').filter({hasText:'已更改'}).waitFor();assert.equal(qa.table(),changed);
  await button(panel,'刷新').click();await panel.getByRole('alert').waitFor({state:'hidden'});await button(panel,'关闭').click();
  assert.equal(await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'}).inputValue(),'echo 草稿');
  console.log(JSON.stringify({times,qa:[qaBefore,qaBefore,qa.ticks().length],prod:[prodBefore,prodDuring,prod.ticks().length],externalEditPreserved:true}));
} catch(reason){if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2000));throw reason;}
finally{
  try{if(app){const ending=app.close();await button(page,'停止并退出').click({timeout:2500}).catch(()=>{});await ending;}}
  finally{for(const id of containers)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}
