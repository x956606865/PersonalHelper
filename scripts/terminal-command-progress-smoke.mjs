import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-progress-'), profile = path.join(root,'profile'), repo = path.join(root,'checks');
const output = path.resolve('.cache/terminal-tests/command-progress');
for (const dir of [repo,profile,output]) await mkdir(dir,{recursive:true});
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
const marker = randomUUID().slice(0,8), command = 'sh check.sh';
await writeFile(path.join(repo,'check.sh'),[
  'echo $$ > shell.pid',
  '(',
  '  for n in $(seq 1 30); do',
  '    echo "检查 $n/30" | tee -a progress',
  '    sleep 1',
  '  done',
  '  echo "完成标记 ' + marker + '" >&2',
  ') &',
  'echo $! > worker.pid','wait $!',
].join('\n'));
const stopped = '收到用户停止命令，检查尚未完成。', completed = '收到退出 0，最后一行是完成标记 ' + marker + '。';
const returned = [];
const followQuestion = '核对上次停止和这次成功各自的输出。';
const followAnswer = '已分别查阅停止和成功两次运行。';
const outsideQuestion = '列出这段新对话能查到的旧运行。';
const outsideAnswer = '这段新对话没有旧运行。';
const server = createServer(async (req,res) => {
  try {
    if (req.url === '/v1/models') { res.end(JSON.stringify({data:[{id:'command-progress-fixture',reasoning:false}]})); return; }
    assert.equal(req.url,'/v1/chat/completions');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {messages,tools} = JSON.parse(raw);
    const tool = messages.find(m => m.role === 'tool');
    let delta;
    const question = messages.filter(m => m.role === 'user').at(-1).content;
    const call = (name,args) => ({tool_calls:[{index:0,id:'evidence_' + messages.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
    if (question.includes(outsideQuestion)) {
      assert.ok(!tools.some(t => t.function.name === 'list_command_outputs'));
      assert.ok(!raw.includes(marker));
      delta = {content:outsideAnswer};
    } else if (question === followQuestion) {
      const results = messages.filter(m => m.role === 'tool');
      if (!results.length) delta = call('list_command_outputs',{});
      else {
        const [success,stop,...rest] = JSON.parse(results[0].content);
        assert.equal(rest.length,0); assert.equal(success.status,'退出 0'); assert.equal(stop.status,'用户已停止');
        assert.notEqual(success.run_id,stop.run_id);
        if (results.length === 1) delta = call('search_command_output',{run_id:stop.run_id,query:'检查 3/30'});
        if (results.length === 2) {
          assert.match(results[1].content,/^3: 检查 3\/30\n/);
          delta = call('read_command_lines',{run_id:stop.run_id,start_line:2,end_line:3});
        }
        if (results.length === 3) {
          assert.equal(results[2].content,'2: 检查 2/30\n3: 检查 3/30');
          delta = call('search_command_output',{run_id:success.run_id,query:marker});
        }
        if (results.length === 4) {
          assert.ok(results[3].content.startsWith('31: 完成标记 ' + marker + '\n'));
          delta = call('read_command_lines',{run_id:success.run_id,start_line:30,end_line:31});
        }
        if (results.length === 5) {
          assert.equal(results[4].content,'30: 检查 30/30\n31: 完成标记 ' + marker);
          delta = {content:followAnswer};
        }
      }
    } else if (tool) {
      returned.push(tool.content);
      if (tool.content.includes('用户已停止')) {
        assert.match(tool.content,/检查 3\/30/); assert.ok(!tool.content.includes(marker));
        delta = {content:stopped};
      } else {
        assert.match(tool.content,/退出 0/); assert.ok(tool.content.trimEnd().endsWith('完成标记 ' + marker));
        delta = {content:completed};
      }
    } else {
      delta = {tool_calls:[{index:0,id:'call_check',type:'function',function:{name:'run_command',arguments:JSON.stringify({command})}}]};
    }
    const event = (delta,reason) => 'data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null) + event({},delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  } catch (e) {console.error(e);res.writeHead(500).end();}
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app,page;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],env:{...process.env,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile}});
  page = await app.firstWindow(); page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'test-only'}),'http://127.0.0.1:' + server.address().port + '/v1');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'}), cd = 'cd ' + repo;
  await editor.fill(cd); await editor.press('Enter');
  await pane.getByRole('group',{name:cd,exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill('printf draft');
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const chat = page.getByRole('dialog',{name:'终端 Agent'});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('运行项目检查。');
  await chat.getByRole('button',{name:'发送'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  const approve = chat.getByRole('button',{name:'运行命令'}), live = chat.getByRole('region',{name:'正在运行的命令'});
  await approve.click();
  assert.equal(await live.locator('code').textContent(),command);
  await live.getByLabel('命令输出').filter({hasText:'检查 3/30'}).waitFor();
  await live.locator('header span').filter({hasText:/0:0[2-9]|0:[1-5][0-9]/}).waitFor();
  await chat.screenshot({path:path.join(output,'command-running.png')});
  await live.getByRole('button',{name:'停止命令'}).click();
  await chat.getByText(stopped,{exact:true}).waitFor();
  for (const file of ['shell.pid','worker.pid']) {
    const pid = Number(await readFile(path.join(repo,file),'utf8'));
    assert.throws(() => process.kill(pid,0),{code:'ESRCH'});
  }
  const progress = () => readFile(path.join(repo,'progress'),'utf8');
  const before = await progress();
  const result = chat.getByText(command + ' · 用户已停止',{exact:true});
  await result.click();
  await chat.screenshot({path:path.join(output,'command-stopped.png')});
  await new Promise(resolve => setTimeout(resolve,1200)); assert.equal(await progress(),before);
  const follow = chat.getByRole('textbox',{name:'追问'});
  await follow.fill('再运行一次，让检查完成。'); await follow.press('Enter'); await approve.click();
  await chat.getByText(completed,{exact:true}).waitFor({timeout:60000});
  await chat.getByText(command + ' · 退出 0',{exact:true}).click();
  const finalOutput = chat.locator('.chat-command-result').last().locator('pre');
  await finalOutput.scrollIntoViewIfNeeded();
  await finalOutput.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await chat.screenshot({path:path.join(output,'command-completed.png')});
  await follow.fill(followQuestion); await follow.press('Enter');
  await chat.getByText(followAnswer,{exact:true}).waitFor();
  assert.equal(returned.length,2);
  await chat.getByRole('button',{name:'关闭',exact:true}).click(); assert.equal(await editor.inputValue(),'printf draft');
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(outsideQuestion);
  await chat.getByRole('button',{name:'发送'}).click();
  await chat.getByText(outsideAnswer,{exact:true}).waitFor();
  console.log('Passed: streamed progress, stopped process group, preserved partial output, both tool results prompted automatic replies, 30s completion with final stderr marker.');
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
