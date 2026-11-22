// Keep the model deterministic. Build, elapsed time, process IDs and verification are real.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-agent-collapse-');
const repo = path.join(root,'project'), profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests/agent-collapse');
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
  await page.evaluate(async url=>{
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:'test-only'});
    window.approvals=[];
    window.reiPanel.ai.onText(delta=>{if(delta.approval)window.approvals.push({command:delta.approval.command,time:Date.now()});});
  },'http://127.0.0.1:'+server.address().port+'/v1');
  const nav=page.getByRole('navigation',{name:'主导航'});
  const visit=name=>nav.getByRole('button',{name,exact:true}).click();
  await visit('终端');
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'), editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo);await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  await pane.getByRole('button',{name:'起草命令'}).click();
  const chat=page.getByRole('dialog',{name:'起草命令'}), approve=chat.getByRole('button',{name:'运行命令',exact:true});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(prompt);
  await chat.getByRole('button',{name:'生成草稿'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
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
  await collapse.click();await visit('待办');
  await page.waitForFunction(()=>window.approvals.length===2,null,{timeout:45000});
  assert.equal(requests,2);
  await visit('终端');
  const pending=pane.getByRole('button',{name:'待确认',exact:true});
  await pending.waitFor();assert.equal(await editor.inputValue(),draft);
  assert.equal(await chat.count(),0);
  await capturePane('collapsed-pending.png');
  await pending.click();
  const approval=chat.getByRole('region',{name:'命令授权'});
  assert.equal(await approval.locator('code').textContent(),verify);
  assert.equal(await chat.getByText(prompt,{exact:true}).count(),1);
  await chat.screenshot({path:path.join(output,'resumed-approval.png')});
  await assert.rejects(read('verified'),{code:'ENOENT'});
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
  console.log(JSON.stringify({pid,elapsed,pids,starts:1,approvals,approvedAt,verified,requests,draft,output}));
} finally {
  if(app){
    const closing=app.close();
    if(page)await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections();server.close();
}
