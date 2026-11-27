import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import {createLogAction,logScript} from './terminal-action-live-logs.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});

export async function exerciseBatch({page,hosts,config,cwd,shots}){
  const [a,b]=hosts;
  const title=await createLogAction(page);
  const service='订单 worker', minutes='7', command="./service-logs '订单 worker' 7";
  const bDir='/srv/qa logs';
  const endpoint=h=>'root@'+h.label+':'+h.port;
  const hostLabel=h=>h.label+' · '+endpoint(h);
  function append(h,dir,tag){
    h.exec('sh','-c','echo "$(date +%s) $2" >> "$1"','log',dir+'/'+service+'.log',h.label+':'+tag);
  }
  b.exec('mkdir','-p',bDir);
  b.exec('test','!','-e',bDir+'/service-logs');
  append(a,cwd,'ready');append(b,bDir,'ready');
  await page.evaluate(records=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(records)),
    hosts.map(h=>({name:h.label,target:'root@'+h.label,port:Number(h.port),config})));

  // Start with only A connected. Select B from saved hosts in the same form.
  await openTerminalTool(page,'SSH 主机');await button(page,'连接 '+a.label).click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  const editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+cwd);await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+cwd,exact:true}).getByLabel('退出 0').waitFor();
  await openTerminalTool(page,title);
  const dialog=page.getByRole('dialog',{name:title,exact:true});
  await dialog.getByLabel('服务名',{exact:true}).fill(service);
  await dialog.getByLabel('最近几分钟',{exact:true}).fill(minutes);
  await button(dialog,'选择多台主机').click();
  assert.ok(await dialog.getByRole('checkbox',{name:hostLabel(a),exact:true}).isChecked());
  await dialog.getByRole('checkbox',{name:hostLabel(b),exact:true}).check();
  await page.waitForFunction(label=>document.querySelector('input[aria-label="'+label+'"]')?.value==='/root',hostLabel(b)+' 工作目录');
  await dialog.screenshot({path:shots+'/host-directories.png'});
  await dialog.getByLabel(hostLabel(b)+' 工作目录').fill(bDir);
  for(const [host,dir] of [[a,cwd],[b,bDir]]){
    assert.equal(await dialog.getByLabel(hostLabel(host)+' 工作目录').inputValue(),dir);
    assert.equal(await dialog.getByLabel(hostLabel(host)+' 实际命令').innerText(),command);
    host.exec('test','!','-e',dir+'/runs');
  }
  const launch=button(dialog,'运行所选主机（2）');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(el=>el.textContent==='运行所选主机（2）' && !el.disabled));
  await dialog.screenshot({path:shots+'/preview.png'});
  await launch.click();
  const row=h=>dialog.locator('.background-list button').filter({hasText:endpoint(h)});
  const output=dialog.locator('.background-detail pre');
  await row(b).filter({hasText:'失败'}).click();
  await output.filter({hasText:'service-logs'}).waitFor();
  const failure=await output.innerText();
  assert.match(failure,/not found|no such file/i);
  await dialog.getByText('退出码 127').waitFor();
  await dialog.screenshot({path:shots+'/failed.png'});
  await row(a).filter({hasText:'运行中'}).click();
  append(a,cwd,'after-b-failed');
  await output.filter({hasText:'ops-a:after-b-failed'}).waitFor();
  assert.equal(await button(dialog,'重试此主机').count(),0);
  const pid=a.exec('cat',cwd+'/runs');assert.match(pid,/^\d+$/);
  b.exec('test','!','-f',bDir+'/runs');
  b.put(bDir+'/service-logs',logScript);b.exec('chmod','755',bDir+'/service-logs');
  await row(b).click();await button(dialog,'重试此主机').click();
  await row(b).filter({hasText:'第 2 次运行'}).filter({hasText:'运行中'}).waitFor();
  append(b,bDir,'retried');await output.filter({hasText:'ops-b:retried'}).waitFor();
  assert.ok(!(await output.innerText()).includes('ops-a:'));
  const bPid=b.exec('cat',bDir+'/runs');assert.match(bPid,/^\d+$/);
  await row(a).click();append(a,cwd,'after-b-retried');
  await output.filter({hasText:'ops-a:after-b-retried'}).waitFor();
  assert.ok(!(await output.innerText()).includes('ops-b:'));
  assert.equal(a.exec('cat',cwd+'/runs'),pid);
  a.exec('test','-d','/proc/'+pid);
  await row(a).filter({hasText:'第 1 次运行'}).waitFor();
  for(const [host,dir] of [[a,cwd],[b,bDir]]){
    assert.deepEqual(host.exec('cat',dir+'/received').split('\n'),[service,minutes,dir]);
  }
  const finalA=await output.innerText();
  await dialog.screenshot({path:shots+'/retried.png'});
  await writeFile(shots+'/verification.json',JSON.stringify({command,targets:[hostLabel(a),hostLabel(b)],directories:[cwd,bDir],
    failure,exitCode:127,attempts:[1,2],successfulScriptStarts:[1,1],healthyPidBefore:pid,healthyPidAfter:a.exec('cat',cwd+'/runs'),retriedPid:bPid,finalA},null,2)+'\n');
  for(const host of hosts){
    await row(host).click();await button(dialog,'停止任务').click();
    await row(host).filter({hasText:'已停止'}).waitFor();
  }
  await button(dialog,'关闭').click();
  const delayed='ops-a（等待目录）';
  await page.evaluate(({delayed,endpoint,port,config})=>{
    const records=JSON.parse(localStorage.getItem('reipanel.ssh.hosts'));
    records.push({id:crypto.randomUUID(),name:delayed,target:endpoint,port,config});
    localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(records));
  },{delayed,endpoint:'root@'+a.label,port:Number(a.port),config});
  a.put('/root/.zshrc','while [ ! -f /tmp/report-cwd ]; do sleep 1; done\n');
  await openTerminalTool(page,'SSH 主机');await button(page,'连接 '+delayed).click();
  await page.waitForFunction(()=>document.querySelector('.terminal-pane[data-focused=true] .xterm'));
  await openTerminalTool(page,title);
  await dialog.getByPlaceholder('远端绝对路径').waitFor();
  await button(dialog,'选择多台主机').click();
  const origin=dialog.getByRole('checkbox',{name:delayed+' · '+endpoint(a),exact:true});
  assert.ok(await origin.isChecked());
  assert.equal(await dialog.getByRole('checkbox',{name:hostLabel(a),exact:true}).count(),1);
  await origin.uncheck();
  await dialog.getByRole('checkbox',{name:hostLabel(b),exact:true}).check();
  assert.ok(await button(dialog,'运行所选主机（1）').isEnabled());
  await dialog.getByLabel(hostLabel(b)+' 工作目录').fill(bDir);
  await dialog.getByLabel('服务名',{exact:true}).fill(service);
  await dialog.screenshot({path:shots+'/selected-ready.png'});
  await button(dialog,'运行所选主机（1）').click();
  await row(b).filter({hasText:'运行中'}).click();
  append(b,bDir,'only-b-ready');
  await output.filter({hasText:'ops-b:only-b-ready'}).waitFor();
  assert.equal(a.exec('cat',cwd+'/runs'),pid);
  assert.equal(b.exec('cat',bDir+'/runs').split('\n').length,2);
  a.exec('touch','/tmp/report-cwd');
  await button(dialog,'停止任务').click();await row(b).filter({hasText:'已停止'}).waitFor();
  console.log('PASS: two SSH targets, shared parameters, per-host preview, isolated failure and retry, unchanged healthy PID.');
}
