// Exercise actual package scripts and tsc. The isolated model fixture cites only the tool output it receives.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-citations-');
const repo = path.join(root,'repo'), profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests/log-citations');
for (const dir of [path.join(repo,'src'),profile,output]) await mkdir(dir,{recursive:true});
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
await writeFile(path.join(repo,'.npmrc'),'loglevel=silent\n');
await writeFile(path.join(repo,'package.json'),JSON.stringify({private:true,scripts:{build:'node build.cjs'}}));
for (const name of ['parser','formatter']) {
  await writeFile(path.join(repo,'src',name+'.ts'),'// fixture\n'.repeat(6)+'export const count: number = "unknown";\n');
}
await writeFile(path.join(repo,'build.cjs'),[
  "const fs = require('node:fs');",
  "fs.appendFileSync('attempts','build\\n');",
  "const count = fs.readFileSync('attempts','utf8').trim().split('\\n').length;",
  "const name = count === 1 ? 'parser' : 'formatter';",
  "const file = 'src/' + name + '.ts';",
  "const cc = require('node:child_process').spawnSync(process.execPath,[" + JSON.stringify(path.resolve('node_modules/typescript/bin/tsc')) + ",'--pretty','false','--noEmit','--skipLibCheck',file],{encoding:'utf8'});",
  "if (!cc.stdout.includes('TS2322') || !cc.status) throw Error('Unexpected compiler result');",
  "for (let i=1;i<=30;i++) console.log(i===15 ? cc.stdout.trim() : i===30 ? 'Build failed' : name + ' build step ' + i);",
  "process.exitCode = cc.status;",
].join('\n'));
let requests = 0, generations = 0;
const observed = [];
const server = createServer(async (req,res) => {
  try {
    requests++;
    if (req.url === '/v1/models') { res.end(JSON.stringify({data:[{id:'citation-fixture',reasoning:false}]})); return; }
    assert.equal(req.url,'/v1/chat/completions'); generations++;
    let body=''; for await (const part of req) body+=part;
    const messages = JSON.parse(body).messages;
    const tools = messages.filter(m=>m.role==='tool');
    let delta;
    const call = (name,args) => ({tool_calls:[{index:0,id:'call_'+generations,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
    if (!tools.length) delta = call('run_command',{command:'npm run build'});
    else {
      const id = Number(/run_id=(\d+)/.exec(tools[0].content)[1]);
      if (tools.length===1) {
        assert.match(tools[0].content,/省略第 9–22 行/);
        delta = call('search_command_output',{run_id:id,query:'TS2322'});
      } else {
        const [,line,file,row,column] = /^(\d+): (src\/[a-z]+\.ts)\((\d+),(\d+)\): error TS2322/m.exec(tools[1].content);
        observed.push({id,line:Number(line),file,row,column});
        delta = {content:'`'+file+'` 第 '+row+' 行的 `count` 声明为 number，却被赋了字符串。'+
          (observed.length === 1 ? ' [日志原文](#run-'+id+'-L'+line+')' : '')};
      }
    }
    const event = (d,reason) => 'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason:reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null)+event({},delta.content?'stop':'tool_calls')+'data: [DONE]\n\n');
  } catch(e) { console.error(e); res.writeHead(500).end(); }
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app,page;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile}});
  page = await app.firstWindow(); page.setDefaultTimeout(30000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(async baseUrl=>{
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'test-only'});
    window.approvals=0;
    window.reiPanel.ai.onText(d=>{if(d.approval) window.approvals++;});
  },'http://127.0.0.1:'+server.address().port+'/v1');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'), editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo); await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const chat=page.getByRole('dialog',{name:'终端 Agent'});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('运行构建并解释为什么失败');
  await chat.getByRole('button',{name:'发送'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  const approve=chat.getByRole('button',{name:'运行命令',exact:true});
  await approve.click();
  const first=chat.locator('.chat-turn').nth(0), second=chat.locator('.chat-turn').nth(1);
  const ref=turn=>turn.getByRole('button',{name:'日志第 15 行',exact:true});
  await ref(first).waitFor();
  assert.equal(await first.locator('.chat-answer p').getByRole('button').count(),1);
  const follow=chat.getByRole('textbox',{name:'追问'});
  await follow.fill('再运行一次构建，解释这次的错误'); await follow.press('Enter');
  await approve.click(); await ref(second).waitFor();
  assert.equal(await second.locator('.chat-answer p').getByRole('button').count(),1);
  assert.deepEqual(observed.map(o=>[o.file,o.line,o.row,o.column]),[['src/parser.ts',15,'7','14'],['src/formatter.ts',15,'7','14']]);
  assert.notEqual(observed[0].id,observed[1].id);
  const counts = async()=>({builds:(await readFile(path.join(repo,'attempts'),'utf8')).trim().split('\n').length,
    approvals:await page.evaluate(()=>window.approvals),requests,generations});
  for (const turn of [first,second]) await turn.locator('summary').filter({hasText:'操作记录'}).click();
  await first.locator('.chat-answer').evaluate(el=>el.scrollIntoView({block:'start'}));
  await chat.screenshot({path:path.join(output,'two-build-answers.png')});
  const before=await counts();
  assert.equal(before.builds,2); assert.equal(before.approvals,2);
  for (const [index,turn] of [second,first].entries()) {
    await ref(turn).click();
    const region=turn.getByRole('region',{name:'日志原文'}), hit=region.locator('[aria-current=location]');
    const expected=observed[index===0?1:0];
    await hit.waitFor();
    const name=path.parse(expected.file).name;
    assert.match(await region.innerText(),new RegExp('运行 #'+expected.id));
    assert.ok((await region.locator('.chat-log-source').innerText()).includes(expected.file+' · 第 7 行，第 14 列'));
    assert.equal(await hit.locator('.chat-log-number').textContent(),'15');
    assert.ok((await hit.innerText()).includes(expected.file+'(7,14): error TS2322'));
    assert.equal(await region.locator('.chat-log-row').count(),5);
    assert.ok((await region.innerText()).includes(name+' build step 13'));
    assert.ok((await region.innerText()).includes(name+' build step 17'));
    assert.ok(!(await region.innerText()).includes(index===0?'parser':'formatter'));
    if (index===0) await ref(turn).click();
  }
  await first.getByRole('region',{name:'日志原文'}).scrollIntoViewIfNeeded();
  await chat.screenshot({path:path.join(output,'first-run-citation.png')});
  const after=await counts(); assert.deepEqual(after,before);
  assert.equal(await approve.count(),0);
  console.log(JSON.stringify({observed,before,after,output}));
} finally {
  if(app) {
    const closing=app.close();
    if(page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections();server.close();
}
