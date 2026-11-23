import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-performance-');
const shots=path.resolve('docs/plans/assets/macos-terminal/performance');
await mkdir(shots,{recursive:true});
await writeFile(path.join(root,'.zshrc'),"PROMPT='%~ %# '\n");
async function launch(dir,extra=[]) {
  const profile=path.join(root,dir);
  await mkdir(profile);
  await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
  return _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain',...extra],env:{...process.env,HOME:root,ZDOTDIR:root}});
}
async function countReads(app){
  // Observe the real netstat child once per Mac sample without replacing its output.
  await app.evaluate(()=>{
    const proto=process.getBuiltinModule('child_process').ChildProcess.prototype,spawn=proto.spawn;
    globalThis.macProbeTimes=[];globalThis.processProbeCount=0;
    proto.spawn=function(options){
      if(options.file==='/bin/ps' && options.args.includes('pid=,pcpu=,rss=,ucomm=')) globalThis.processProbeCount++;
      if (options.file==='/usr/sbin/netstat') {
        const start=performance.now();
        this.once('close',()=>globalThis.macProbeTimes.push(Math.round(performance.now()-start)));
      }
      return spawn.call(this,options);
    };
  });
}
const reads=app=>app.evaluate(()=>globalThis.macProbeTimes);
const app=await launch('single');
const page=await app.firstWindow();
try {
  await countReads(app);
  const openModule=name=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click();
  await openModule('终端');
  const box=page.getByRole('region',{name:'系统性能'}), toggle=()=>openTerminalTool(page,'系统性能');
  const draft=page.getByRole('textbox',{name:'命令编辑器'}).first();
  await draft.fill('git status --');
  assert.deepEqual(await reads(app),[]);
  await toggle();
  const interval=page.getByLabel('性能刷新间隔');
  assert.equal(await interval.inputValue(),'5');
  await interval.selectOption('2');
  await box.getByText(/KiB\/s|MiB\/s|\bB\/s/).first().waitFor();
  assert.equal(await draft.inputValue(),'git status --');
  const sample=await page.evaluate(()=>window.reiPanel.terminal.performanceSample(2));
  assert.ok(sample.cpu>=0 && sample.cpu<=100 && sample.cpu!==null);
  for (const capacity of [sample.disk,sample.memory]) assert.ok(capacity.used>0 && capacity.total>=capacity.used);
  assert.ok(sample.network && sample.network.up>=0 && sample.network.down>=0);
  await page.screenshot({path:path.join(shots,'mac.png')});
  await page.waitForFunction(time=>Number(document.querySelector('.terminal-performance')?.dataset.sampledAt)>time,sample.sampledAt);
  const processReads=()=>app.evaluate(()=>globalThis.processProbeCount);
  assert.equal(await processReads(),0);
  const sortMemory=page.getByRole('button',{name:'内存进程排行'});
  await sortMemory.click();await page.getByRole('table',{name:'进程排行'}).locator('tbody tr').first().waitFor();
  assert.equal(await processReads(),1);
  await sortMemory.click();await delay(2300);assert.equal(await processReads(),1);
  await openModule('今日');await delay(200);
  const afterSwitch=await reads(app);await delay(2300);assert.deepEqual(await reads(app),afterSwitch);
  await openModule('终端');await box.waitFor();await delay(200);
  await toggle();const afterClose=await reads(app);await delay(2300);
  assert.deepEqual(await reads(app),afterClose);
  await toggle();assert.equal(await interval.inputValue(),'2');
  console.log(JSON.stringify({sample,netstatWallMs:afterClose,hiddenReads:0,closedReads:0}));
} finally {
  const closed=app.close();await page.getByRole('button',{name:'停止并退出'}).click({timeout:3000}).catch(()=>{});await closed;
}

// The existing diagnostics launch registers two independent, trusted BrowserWindows.
const dual=await launch('dual',['--task-smoke=1']);
try {
  await dual.firstWindow();
  // The diagnostics page normally quits as soon as its unrelated task checks finish.
  // Keep these two isolated windows alive until the monitor assertions complete.
  await dual.evaluate(({ipcMain})=>{
    ipcMain.removeHandler('test:report');
    ipcMain.handle('test:report',()=>{});
  });
  if (dual.windows().length<2) await dual.waitForEvent('window');
  const windows=dual.windows().slice(0,2);
  await Promise.all(windows.map(w=>w.waitForFunction(()=>!!window.reiPanel?.terminal)));
  await countReads(dual);
  const round=()=>Promise.all(windows.map(w=>w.evaluate(()=>window.reiPanel.terminal.performanceSample(2))));
  const [a,b]=await round();
  assert.deepEqual(a,b);
  assert.equal((await reads(dual)).length,1);
  await delay(1050);
  const [c,d]=await round();
  assert.deepEqual(c,d);assert.ok(c.sampledAt>a.sampledAt);
  await round();assert.equal((await reads(dual)).length,2);
  const pair=await Promise.all(windows.map(w=>w.evaluate(()=>window.reiPanel.terminal.processSample(2))));
  assert.deepEqual(pair[0],pair[1]);assert.equal(await dual.evaluate(()=>globalThis.processProbeCount),1);
  assert.ok(pair[0].cpu.length===10 && pair[0].memory.every((row,i,rows)=>i===0 || rows[i-1].memory>=row.memory));
  console.log('Two BrowserWindows, one ps collection. Closed process list did not sample.');
  console.log('Two BrowserWindows, three paired requests, two distinct sampling rounds, two netstat reads.');
} finally {
  await dual.close().catch(()=>{});
}
