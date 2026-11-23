import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {appendFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function preparePm2({root,container,put,docker,remoteExec}) {
  const npm=path.dirname(path.dirname(await realpath(execFileSync('which',['npm'],{encoding:'utf8'}).trim())));
  docker('cp',npm,container+':/opt/npm');
  remoteExec('ln','-s','/opt/npm/bin/npm-cli.js','/usr/local/bin/npm');
  const registry=execFileSync('npm',['config','get','registry'],{encoding:'utf8'}).trim();
  const config='audit=false\nfund=false\nregistry='+registry+'\n';
  const cache=process.env.REI_PM2_NPM_CACHE;
  if(cache) {
    docker('cp',cache,container+':/home/tester/.npm');
    remoteExec('chown','-R','tester:tester','/home/tester/.npm');
  }
  put('/home/tester/.npmrc',config+(cache?'offline=true\n':''));
  await writeFile(path.join(root,'.npmrc'),config+(cache?'offline=true\ncache='+cache+'\n':''));
  await appendFile(path.join(root,'.zshrc'),'\nexport PM2_HOME="$HOME/mac-pm2"\n');
  put('/home/tester/.zshrc','export PM2_HOME="$HOME/ssh-pm2"\n');
}

export async function verifyPm2({page,editor,root,container,shots,localId,docker,remoteExec,put,pm2Actions}) {
  const app='payments-api',sshHome='/home/tester/ssh-pm2',macHome=path.join(root,'mac-pm2');
  const macBin=path.join(root,'.local/bin/pm2');
  const mac=(...args)=>execFileSync(macBin,args,{env:{...process.env,HOME:root,PM2_HOME:macHome},encoding:'utf8',timeout:25000});
  const ssh=(...args)=>docker('exec','-u','tester','-e','HOME=/home/tester','-e','PM2_HOME='+sshHome,container,'/home/tester/.local/bin/pm2',...args);
  const panel=page.getByRole('region',{name:'PM2 进程面板'});
  const list=page.getByRole('dialog',{name:'Agent 工具'});
  const service=panel.getByRole('row').filter({has:page.getByRole('button',{name:'查看 '+app+' 日志'})});
  async function install(tool) {
    const row=list.getByRole('region',{name:tool,exact:true});
    await row.getByRole('button',{name:'安装'}).click();
    await Promise.race([row.getByText('已安装',{exact:true}).waitFor({timeout:150000}),
      list.getByRole('alert').waitFor({timeout:150000}).then(async()=>{throw Error(await list.innerText());})]);
  }
  async function software(target) {
    await panel.getByRole('button',{name:'打开软件列表'}).click();
    await list.getByText('运行环境',{exact:true}).waitFor();
    const region=list.getByRole('region',{name:'pm2',exact:true});
    await region.getByText('未安装',{exact:true}).waitFor();await install('pm2');
    if(target==='ssh'){
      for(const tool of ['nvm','uv']) {
        assert.ok(await list.getByRole('region',{name:tool,exact:true}).getByRole('button',{name:'安装'}).count());
        if(process.env.REI_PM2_INSTALL_MANAGERS) await install(tool);
      }
      await list.locator('.agent-tools-drawer').evaluate(el=>el.scrollTop=0);if(!pm2Actions) await list.screenshot({path:path.join(shots,'software.png')});
    }
    await list.getByRole('button',{name:'关闭',exact:true}).click();
    await panel.getByRole('button',{name:'刷新 PM2'}).click();
    await panel.getByText('PM2 守护进程未运行。').waitFor();
  }
  const sshTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  try {
    await openTerminalTool(page,'PM2 进程');await software('ssh');
    assert.equal(remoteExec('sh','-c','test ! -e "$1/pm2.pid" && echo absent','--',sshHome),'absent');
    await page.locator('[id="'+localId+'"]').click();await software('mac');
    assert.ok(!existsSync(path.join(macHome,'pm2.pid')));
    if(pm2Actions) return await (await import('./terminal-pm2-actions-scenario.mjs')).verifyActions({page,panel,root,macHome,sshHome,mac,ssh,put,remoteExec,service,sshTab,app,shots});
    const localService=path.join(root,'service.cjs');
    await writeFile(localService,'console.log("MAC service ready"); console.error("MAC diagnostic"); setInterval(()=>{},1000);');
    put('/tmp/service.cjs','console.log("SSH service ready"); console.error("SSH diagnostic"); setInterval(()=>{},1000);');
    mac('start',localService,'--name',app);mac('restart',app);
    ssh('start','/tmp/service.cjs','--name',app);
    const macInfo=JSON.parse(mac('jlist'))[0];assert.equal(macInfo.pm2_env.restart_time,1);
    // Wait for a marker emitted by the service itself before stopping it.
    await panel.getByRole('button',{name:'刷新 PM2'}).click();
    await service.getByRole('cell',{name:'运行中'}).waitFor();
    await service.getByRole('button').click();
    await panel.getByLabel('进程日志').filter({hasText:'MAC diagnostic'}).waitFor();
    mac('stop',app);
    await panel.getByRole('button',{name:'返回进程列表'}).click();
    await service.getByRole('cell',{name:'已停止'}).waitFor();
    assert.equal(await service.getByRole('cell').nth(2).innerText(),'1');
    assert.equal(await service.getByRole('cell').nth(4).innerText(),'0 MiB');
    await panel.screenshot({path:path.join(shots,'mac.png')});
    await service.getByRole('button').click();
    assert.ok(!(await panel.getByLabel('进程日志').innerText()).includes('SSH diagnostic'));
    await page.locator('[id="'+sshTab+'"]').click();
    await service.getByRole('cell',{name:'运行中'}).waitFor();
    assert.equal(await service.getByRole('cell').nth(2).innerText(),'0');
    assert.match(await service.getByRole('cell').nth(3).innerText(),/^[0-9.]+%$/);
    assert.ok(parseFloat(await service.getByRole('cell').nth(4).innerText())>0);
    await panel.screenshot({path:path.join(shots,'ssh.png')});
    await service.getByRole('button').click();
    const log=panel.getByLabel('进程日志');await log.filter({hasText:'SSH diagnostic'}).waitFor();
    assert.match(await log.innerText(),/SSH service ready/);assert.doesNotMatch(await log.innerText(),/MAC diagnostic/);
    await panel.screenshot({path:path.join(shots,'logs.png')});
    await page.locator('[id="'+localId+'"]').click();
    await service.getByRole('cell',{name:'已停止'}).waitFor();await service.getByRole('button').click();
    await log.filter({hasText:'MAC diagnostic'}).waitFor();assert.doesNotMatch(await log.innerText(),/SSH service ready/);
    const switchHome='export PM2_HOME="$HOME/other-pm2"';
    await editor.fill(switchHome);await editor.press('Enter');
    await page.getByRole('group',{name:switchHome,exact:true}).getByLabel('退出 0').waitFor();
    await panel.getByText('PM2 守护进程未运行。').waitFor();
    assert.ok(!existsSync(path.join(root,'other-pm2','pm2.pid')));
    await panel.getByRole('button',{name:'关闭 PM2 面板'}).click();await editor.fill('echo draft');
    console.log('PASS: real PM2 UI installs, inactive daemon, same name and ID, isolated Mac/SSH states, metrics and both log streams.');
  } finally {
    if(existsSync(path.join(macHome,'pm2.pid'))) mac('kill');
  }
}
