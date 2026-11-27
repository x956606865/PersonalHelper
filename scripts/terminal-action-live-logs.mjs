import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {openTerminalTool} from './terminal-tool-picker.mjs';

// The executable is installed on each disposable SSH host before the button is created.
export const logScript=`#!/bin/sh
set -eu
[ "$#" = 2 ]
echo "$$" >> runs
printf '%s\\n' "$1" "$2" "$PWD" > received
cutoff=$(( $(date +%s) - $2 * 60 ))
tail -n +1 -f "./$1.log" | while read -r stamp message; do
  if [ "$stamp" -ge "$cutoff" ]; then printf '%s\\n' "$message"; fi
done
`;
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
export async function createLogAction(page){
  const title='查服务日志',command='./service-logs api 15';
  const project=await page.evaluate(async()=>{
    const id=crypto.randomUUID();
    const result=await window.reiPanel.projects.create({id,name:'订单运维',category:'software'});
    if(!result.ok)throw Error(result.error.message);
    return id;
  });
  await openTerminalTool(page,'新增运维按钮');
  const form=page.getByRole('dialog',{name:'新增运维按钮',exact:true});
  await form.getByLabel('执行目标').selectOption('current');
  await form.getByLabel('名称',{exact:true}).fill(title);
  assert.equal(await form.getByLabel('项目（可选）').inputValue(),'');
  assert.equal(await form.getByLabel('环境（可选）').inputValue(),'');
  await form.getByLabel('项目（可选）').selectOption(project);
  await form.getByLabel('环境（可选）').fill('QA');
  const source=form.getByLabel('命令原文');await source.fill(command);
  for(const [sample,name,type] of [['api','服务名','text'],['15','最近几分钟','number']]){
    await source.press('Meta+a');await source.press('ArrowLeft');
    for(let i=0;i<command.indexOf(sample);i++)await source.press('ArrowRight');
    for(const _ of sample)await source.press('Shift+ArrowRight');
    await button(form,'将选中文字设为参数').click();
    await form.getByLabel('参数名称').last().fill(name);
    await form.getByLabel('输入类型',{exact:true}).last().selectOption(type);
  }
  await button(form,'保存').click();
  return title;
}
export async function exercise({page,hosts,config,cwd,shots,relaunch}){
  const title=await createLogAction(page);
  page=await relaunch();
  await page.evaluate(records=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(records)),
    hosts.map(h=>({name:h.label,target:'root@'+h.label,port:Number(h.port),config})));
  const report={hosts:[]};
  function append(host,service,age,tag){
    host.exec('sh','-c','echo "$(( $(date +%s) - $2 )) $3" >> "$1"', 'log',cwd+'/'+service+'.log',String(age),host.label+':'+tag);
  }
  const panel=page.getByRole('dialog',{name:'后台任务中心',exact:true});
  const log=panel.locator('.background-detail pre');
  const waitText=async text=>log.filter({hasText:text}).waitFor();
  for(const [i,h] of hosts.entries()){
    const service=i?'订单 worker':'orders-api',minutes=i?'12':'3';
    append(h,service,3600,'outside-window');append(h,service,60,'recent');
    await openTerminalTool(page,'SSH 主机');await button(page,'连接 '+h.label).click();
    const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
    await editor.fill('cd '+cwd);await editor.press('Enter');
    await pane.getByRole('group',{name:'cd '+cwd,exact:true}).getByLabel('退出 0').waitFor();
    const preview=page.getByRole('dialog',{name:title,exact:true});
    await openTerminalTool(page,title);
    await preview.getByText('按钮归属 · 订单运维 · QA').waitFor();
    await preview.getByText('root@'+h.label+':'+h.port,{exact:true}).waitFor();
    await preview.getByLabel('服务名',{exact:true}).fill(service);
    await preview.getByLabel('最近几分钟',{exact:true}).fill(minutes);
    const rendered=await preview.getByLabel('最终命令').innerText();
    assert.equal(rendered,"./service-logs "+(i?"'订单 worker'":service)+" "+minutes);
    h.exec('test','!','-f',cwd+'/runs');
    if(i)await preview.screenshot({path:shots+'/preview.png'});
    await button(preview,'在后台运行').click();
    await waitText(h.label+':recent');assert.ok(!(await log.innerText()).includes('outside-window'));
    append(h,service,0,'live');await waitText(h.label+':live');
    const args=h.exec('cat',cwd+'/received').split('\n');
    assert.deepEqual(args,[service,minutes,cwd]);
    const pid=h.exec('cat',cwd+'/runs');assert.match(pid,/^\d+$/);
    report.hosts.push({host:h.label,service,minutes,command:rendered,pid});
    if(!i)await button(panel,'关闭').click();
  }
  const [a,b]=hosts,[ar,br]=report.hosts;
  const taskRow=h=>panel.locator('.background-list button').filter({hasText:h.label});
  assert.ok(!(await log.innerText()).includes(a.label+':'));
  await taskRow(a).click();await waitText('ops-a:live');
  assert.ok(!(await log.innerText()).includes(b.label+':'));
  await button(panel,'停止任务').click();
  await taskRow(a).filter({hasText:'已停止'}).waitFor();
  a.exec('test','!','-e','/proc/'+ar.pid);
  const stoppedLog=await log.innerText();
  await taskRow(b).click();
  append(a,ar.service,0,'after-stop');append(b,br.service,0,'still-running');
  await waitText('ops-b:still-running');await taskRow(b).filter({hasText:'运行中'}).waitFor();
  assert.ok(!(await log.innerText()).includes('ops-a:'));b.exec('test','-d','/proc/'+br.pid);
  for(const [i,h] of hosts.entries())assert.equal(h.exec('cat',cwd+'/runs'),report.hosts[i].pid);
  report.runningLog=await log.innerText();
  await panel.screenshot({path:shots+'/isolated.png'});
  await taskRow(a).click();await waitText('ops-a:live');assert.equal(await log.innerText(),stoppedLog);report.stoppedLog=stoppedLog;
  await taskRow(b).click();await waitText('ops-b:still-running');await button(panel,'停止任务').click();
  await taskRow(b).filter({hasText:'已停止'}).waitFor();
  await button(panel,'关闭').click();
  await writeFile(shots+'/verification.json',JSON.stringify(report,null,2)+'\n');
  console.log('PASS: saved script preview, two SSH log tails, separate live output and independent stop.');
}
