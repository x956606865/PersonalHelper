// Keep the model deterministic. Build, elapsed time, process IDs and verification are real.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-agent-collapse-');
const repo = path.join(root,'project'), profile = path.join(root,'profile');
const mode = process.argv[2];
assert.ok(!mode || ['todo','tab','native'].includes(mode));
const output = path.resolve('.cache/terminal-tests/agent-collapse',mode ?? '.');
const exec = promisify(execFile);
for (const dir of [repo,profile,output]) await mkdir(dir,{recursive:true});
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','todo','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
await writeFile(path.join(repo,'.npmrc'),'loglevel=silent\n');
await writeFile(path.join(repo,'package.json'),JSON.stringify({private:true,scripts:{build:'node build.cjs'}}));
await writeFile(path.join(repo,'main.ts'),'export const answer: number = 42;\n');
await writeFile(path.join(repo,'build.cjs'),[
  "const fs = require('node:fs');",
  "const start=Date.now(); fs.appendFileSync('starts',process.pid+' '+start+'\\n');",
  "function tick(){ const row=process.pid+' '+Date.now(); fs.appendFileSync('ticks',row+'\\n'); console.log('构建中 PID '+row.split(' ')[0]+' · '+Math.floor((Date.now()-start)/1000)+' 秒'); }",
  "tick(); const timer=setInterval(tick,1000);",
  "setTimeout(()=>{clearInterval(timer);",
  "const result=require('node:child_process').spawnSync(process.execPath,["+JSON.stringify(path.resolve('node_modules/typescript/bin/tsc'))+",'--skipLibCheck','--outDir','dist','main.ts'],{stdio:'inherit'});",
  "fs.writeFileSync('finished',String(Date.now())); console.log('编译退出 '+result.status); process.exitCode=result.status ?? 1;},30000);",
].join('\n'));
await writeFile(path.join(repo,'verify.cjs'),"const fs=require('node:fs'); if(!fs.existsSync('dist/main.js')) process.exit(1); fs.appendFileSync('verified',Date.now()+'\\n'); console.log('已验证产物');");
const build='npm run build', verify='node verify.cjs', prompt='运行构建，然后验证产物。', answer='构建完成，已验证产物。';
const commands=[];
let requests=0;
const server=createServer(async(req,res)=>{
  try {
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'agent-task-fixture',reasoning:false}]}));return;}
    assert.equal(req.url,'/v1/chat/completions');
    requests++;
    let raw=''; for await(const chunk of req) raw+=chunk;
    const messages=JSON.parse(raw).messages;
    const results=messages.filter(m=>m.role==='tool');
    let delta;
    if(results.length<2){
      const command=results.length?verify:build;
      if(results.length) assert.match(results[0].content,/编译退出 0/);
      commands.push(command);
      delta={tool_calls:[{index:0,id:'call_'+requests,type:'function',function:{name:'run_command',arguments:JSON.stringify({command})}}]};
    } else {
      assert.match(results[1].content,/已验证产物/);delta={content:answer};
    }
    const event=(d,r)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason:r}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null)+event({},delta.content?'stop':'tool_calls')+'data: [DONE]\n\n');
  } catch(error){console.error(error);res.writeHead(500).end();}
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
const read = file=>readFile(path.join(repo,file),'utf8');
let app,page;
try {
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile}});
  page=await app.firstWindow();page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  if (mode) {
    await app.evaluate(({app,Notification,BrowserWindow})=>{
      app.focus({steal:true});BrowserWindow.getAllWindows().find(w=>w.isVisible())?.focus();
      globalThis.approvalNotices=[];
      const show=Notification.prototype.show;
      Notification.prototype.show=function(){
        const record={title:this.title,body:this.body,actions:this.actions,opened:[]};
        globalThis.approvalNotices.push(record);
        this.on('action',(_event,index)=>record.opened.push('action:'+index));
        this.on('click',()=>record.opened.push('click'));
        return show.call(this);
      };
    });
    await page.evaluate(()=>{
      window.reminderCount=0;
      new MutationObserver(records=>{
        for(const r of records)for(const el of r.addedNodes){
          if(el.nodeType===1 && el.matches('.toast') && el.textContent.includes('查看请求'))window.reminderCount++;
        }
      }).observe(document.querySelector('.toasts'),{childList:true});
    });
  }
  await page.evaluate(async url=>{
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:'test-only'});
    window.approvals=[];
    window.reiPanel.ai.onText(delta=>{if(delta.approval)window.approvals.push({command:delta.approval.command,time:Date.now()});});
  },'http://127.0.0.1:'+server.address().port+'/v1');
  const nav=page.getByRole('navigation',{name:'主导航'});
  const visit=name=>nav.getByRole('button',{name,exact:true}).click();
  await visit('终端');
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'), editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const title = mode==='native' ? '构建 ' + path.basename(root).slice(-6) : '前端构建';
  const paneId=await pane.getAttribute('data-session-id');
  await editor.fill('cd '+repo);await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  if(mode) {
    await page.getByRole('tab',{selected:true}).dblclick();
    const field=page.getByRole('textbox',{name:'标签名称'});
    await field.fill(title);await field.press('Enter');
  }
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const chat=page.getByRole('dialog',{name:'终端 Agent'}), approve=chat.getByRole('button',{name:'运行命令',exact:true});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(prompt);
  await chat.getByRole('button',{name:'发送'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  await approve.waitFor();
  if(mode){
    assert.equal(await page.evaluate(()=>window.reminderCount),0);
    assert.deepEqual(await app.evaluate(()=>globalThis.approvalNotices),[]);
  }
  await approve.click();
  const consoleOutput=chat.getByLabel('命令输出');
  await consoleOutput.filter({hasText:'构建中 PID'}).waitFor();
  const [pid,start]=(await read('starts')).trim().split(' ').map(Number);
  const collapse=chat.getByRole('button',{name:'收起',exact:true});
  const draft='printf half', resume=pane.getByRole('button',{name:'Agent 运行中',exact:true});
  const capturePane=async file=>{
    const b=await pane.boundingBox();
    await page.screenshot({path:path.join(output,file),clip:{x:b.x,y:b.y+b.height-133,width:b.width,height:133}});
  };
  await collapse.click();await resume.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
  await page.keyboard.type(draft);
  assert.equal(await editor.inputValue(),draft);
  await capturePane('collapsed-running.png');
  await visit('待办');
  const priorTicks=await read('ticks');
  while((await read('ticks'))===priorTicks){
    assert.ok(Date.now()-start<20000,'waiting for heartbeat while viewing tasks');
    await new Promise(r=>setTimeout(r,200));
  }
  await visit('终端');
  process.kill(pid,0);
  assert.equal(await editor.inputValue(),draft);
  await resume.click();
  await consoleOutput.filter({hasText:'构建中 PID '+pid}).waitFor();
  assert.equal(await chat.getByText(prompt,{exact:true}).count(),1);
  await collapse.click();
  if(mode) {
    await page.keyboard.press('Meta+t');
    await page.waitForFunction(id=>document.querySelector('.terminal-pane[data-focused=true]')?.dataset.sessionId!==id,paneId);
  }
  if(mode!=='tab') await visit('待办');
  if(mode==='todo' || mode==='tab'){
    await app.evaluate(({app,BrowserWindow})=>{
      app.focus({steal:true});BrowserWindow.getAllWindows().find(w=>w.isVisible())?.focus();
    });
    assert.ok(await app.evaluate(({app})=>app.isActive()));
  }
  if(mode==='native'){
    await exec('/usr/bin/open',['-a','Finder',repo]);
    for(let i=0;i<50 && await app.evaluate(({app})=>app.isActive());i++) await new Promise(r=>setTimeout(r,100));
    assert.equal(await app.evaluate(({app})=>app.isActive()),false);
  }
  await page.waitForFunction(()=>window.approvals.length===2,null,{timeout:50000});
  assert.equal(requests,2);
  await assert.rejects(read('verified'),{code:'ENOENT'});
  if(!mode) {
    await visit('终端');
    const pending=pane.getByRole('button',{name:'待确认',exact:true});
    await pending.waitFor();assert.equal(await editor.inputValue(),draft);
    assert.equal(await chat.count(),0);
    await capturePane('collapsed-pending.png');
    await pending.click();
  } else if(mode==='native') {
    const result=await exec('/usr/bin/swift',['scripts/terminal-notification-click.swift',title+' · Agent 待确认',path.join(output,'native.png'),'查看请求'],{timeout:150000});
    console.log(result.stdout.trim());
  } else {
    const reminder=page.locator('.toast').filter({hasText:title+' · Agent 请求运行命令'});
    await reminder.waitFor();
    if(mode==='todo'){
      await visit('终端');await visit('待办');
      assert.equal(await page.evaluate(()=>window.reminderCount),1);
    }
    await page.screenshot({animations:'disabled',path:path.join(output,'workbench.png')});
    await reminder.getByRole('button',{name:'查看请求'}).click();
  }
  const approval=chat.getByRole('region',{name:'命令授权'});
  await approval.waitFor();
  assert.equal(await pane.getAttribute('data-session-id'),paneId);
  assert.equal(await editor.inputValue(),draft);
  if(mode) assert.equal(await page.getByRole('tab',{selected:true}).innerText(),title);
  assert.equal(await approval.locator('code').textContent(),verify);
  assert.equal(await chat.getByText(prompt,{exact:true}).count(),1);
  await chat.screenshot({path:path.join(output,'resumed-approval.png')});
  await assert.rejects(read('verified'),{code:'ENOENT'});
  if(mode==='todo'){
    // Hide the same pending card again. Returning through the pane entry must still require approval.
    await collapse.click(); await visit('待办'); await visit('终端');
    await pane.getByRole('button',{name:'待确认',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.reminderCount),1);
    await assert.rejects(read('verified'),{code:'ENOENT'});
  }
  const approvedAt=Date.now();
  await approve.click();
  await chat.getByText(answer,{exact:true}).waitFor();
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),draft);
  await editor.press('End');await page.keyboard.type('-continued');
  assert.equal(await editor.inputValue(),draft+'-continued');
  const approvals=await page.evaluate(()=>window.approvals);
  assert.deepEqual(approvals.map(a=>a.command),[build,verify]);assert.deepEqual(commands,[build,verify]);assert.equal(requests,3);
  assert.equal((await read('starts')).trim().split('\n').length,1);
  const pids=[...new Set((await read('ticks')).trim().split('\n').map(row=>Number(row.split(' ')[0])))];
  assert.deepEqual(pids,[pid]);
  const elapsed=Number(await read('finished'))-start;
  assert.ok(elapsed>=30000);
  const verified=(await read('verified')).trim().split('\n').map(Number);
  assert.equal(verified.length,1);assert.ok(verified[0]>=approvedAt);
  if(mode){
    const workbench=await page.evaluate(()=>window.reminderCount);
    const native=await app.evaluate(()=>globalThis.approvalNotices);
    console.log(JSON.stringify({mode,title,workbench,native}));
    assert.equal(workbench,mode==='native'?0:1);
    assert.equal(native.length,mode==='native'?1:0);
    if(mode==='native'){
      assert.equal(native[0].title,title+' · Agent 待确认');
      assert.ok(native[0].actions.some(a=>a.text==='查看请求'));
      assert.ok(native[0].opened.length>0);
    }
  }
  console.log(JSON.stringify({pid,elapsed,pids,starts:1,approvals,approvedAt,verified,requests,draft,output}));
} catch(error){
  if(mode && app && page){
    console.error('Reminder audit',await app.evaluate(({app})=>({active:app.isActive(),native:globalThis.approvalNotices})),
      await page.evaluate(()=>({approvals:window.approvals,workbench:window.reminderCount,toasts:document.querySelector('.toasts')?.textContent,tab:document.querySelector('[role=tab][aria-selected=true]')?.textContent})));
  }
  throw error;
} finally {
  if(app){
    const closing=app.close();
    if(page)await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections();server.close();
}
