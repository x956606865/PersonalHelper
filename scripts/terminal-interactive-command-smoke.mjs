import assert from 'node:assert/strict';
import {once} from 'node:events';
import {copyFile, mkdir, mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {useTestCredentials} from './ai-smoke-credentials.mjs';

const root = await mkdtemp('/private/tmp/rei-wizard-');
const repo = path.join(root,'workspace'), profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests/agent-wizard');
for (const dir of [repo, profile, output]) await mkdir(dir,{recursive:true});
const startsFile = path.join(root,'starts');
await writeFile(startsFile,'');
const starts = async () => (await readFile(startsFile,'utf8')).split('\n').filter(Boolean);
await copyFile(new URL('./fixtures/local-scaffold.mjs',import.meta.url), path.join(repo,'scaffold.mjs'));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nexport PATH=" + JSON.stringify(path.dirname(process.execPath)) + ":$PATH\n");
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
const name = 'demo-web', command = 'node scaffold.mjs';
const success = '已读取 demo-web/package.json，模板是 TypeScript。';
const cancelled = '向导已被 Ctrl+C 中断，本次没有创建项目。';
const outcomes = [];
const server = createServer(async (req,res) => {
  try {
    if (req.url === '/v1/models') { res.end(JSON.stringify({data:[{id:'test-agent',reasoning:false}]})); return; }
    assert.equal(req.headers.authorization,'Bearer test-wizard');
    assert.equal(req.url,'/v1/chat/completions');
    let raw = ''; for await (const data of req) raw += data;
    const {messages} = JSON.parse(raw);
    const results = messages.filter(m => m.role === 'tool').map(m => m.content);
    const call = (name,args) => ({tool_calls:[{index:0,id:'call_'+results.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
    let delta;
    if (!results.length) delta = call('run_command',{command,interactive:true});
    else if (results[0].includes('中断')) {
      assert.match(results[0],/退出 130/);
      assert.equal(results.length,1);
      outcomes.push('interrupted');
      delta = {content:cancelled};
    } else {
      assert.match(results[0],/退出 0/);
      if (results.length === 1) delta = call('list_directory',{path:'.'});
      else if (results.length === 2) {
        assert.ok(results[1].includes(name+'/'));
        delta = call('read_file',{path:name+'/package.json'});
      } else {
        assert.equal(results.length,3);
        const actual = JSON.parse(await readFile(path.join(repo,name,'package.json'),'utf8'));
        assert.equal(actual.template,'TypeScript');
        assert.equal(actual.name,name); assert.match(actual.buildId,/^[a-f0-9-]{36}$/);
        assert.deepEqual(JSON.parse(results[2]),actual);
        outcomes.push(actual.buildId);
        delta = {content:success};
      }
    }
    const event = (delta,reason) => 'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null)+event({},delta.tool_calls?'tool_calls':'stop')+'data: [DONE]\n\n');
  } catch (error) { console.error(error); res.writeHead(500).end(); }
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app, page;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile,REI_WIZARD_STARTS:startsFile}});
  await useTestCredentials(app,profile);
  page = await app.firstWindow(); page.setDefaultTimeout(15000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'test-wizard'}),'http://127.0.0.1:'+server.address().port+'/v1');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const origin = page.locator('.terminal-pane').first(), editor = origin.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo); await editor.press('Enter');
  await origin.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  const draft = 'printf draft';
  await editor.fill(draft); await editor.press('ArrowLeft');
  const caret = await editor.evaluate(el => el.selectionStart);
  const chat = page.getByRole('dialog',{name:'终端 Agent'});
  await origin.getByRole('button',{name:'终端 Agent'}).click();
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('运行本地脚手架，我来选模板和项目名。');
  await chat.getByRole('button',{name:'发送'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]');
  const row = text => pane.locator('.xterm-rows > div').filter({hasText:text});
  async function operate(index) {
    const card = chat.getByRole('region',{name:'命令授权'});
    await card.getByText(command,{exact:true}).waitFor();
    assert.equal((await starts()).length,index);
    if (!index) await chat.screenshot({path:path.join(output,'approval.png')});
    await card.getByRole('button',{name:'在新窗格运行'}).click();
    await row('选择模板').waitFor();
    await pane.locator('textarea[aria-label="终端输入"]:focus').waitFor();
    assert.equal((await starts()).length,index+1);
    assert.equal(await editor.inputValue(),draft);
    assert.equal(await editor.evaluate(el => el.selectionStart),caret);
    await page.keyboard.press('ArrowDown');
    await row(/❯\s*TypeScript/).waitFor();
    await page.keyboard.press('Enter');
    const nameField=pane.getByRole('textbox',{name:'项目名称：'});
    await nameField.waitFor();
    await page.keyboard.type(index ? 'aborted-app' : name);
    assert.equal(await nameField.inputValue(),index ? 'aborted-app' : name);
    if (!index) await page.screenshot({path:path.join(output,'wizard.png')});
    assert.equal(outcomes.length,index);
    await page.keyboard.press(index ? 'Control+c' : 'Enter');
    await origin.getByRole('button',{name:'Agent 已完成'}).click();
    await chat.getByText(index ? cancelled : success,{exact:true}).waitFor();
    assert.equal((await starts()).length,index+1);
    await chat.screenshot({path:path.join(output,index?'interrupted.png':'completed.png')});
  }
  await operate(0);
  const manifestBefore = await readFile(path.join(repo,name,'package.json'),'utf8');
  const follow = chat.getByRole('textbox',{name:'追问'});
  await follow.fill('再运行一次向导。'); await follow.press('Enter');
  await operate(1);
  assert.equal(outcomes.length,2); assert.equal(outcomes[1],'interrupted');
  assert.deepEqual((await readdir(repo)).sort(),[name,'scaffold.mjs']);
  assert.equal(await readFile(path.join(repo,name,'package.json'),'utf8'),manifestBefore);
  assert.equal(new Set(await starts()).size,2);
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),draft);
  await editor.focus(); await page.keyboard.type('X');
  assert.equal(await editor.inputValue(),'printf drafXt');
  console.log({pids:await starts(),outcomes,originalDraft:draft,caret});
} catch (error) {
  if (page) {
    console.error(await page.locator('.terminal-pane').evaluateAll(panes => panes.map(p => ({focused:p.dataset.focused,active:p.contains(document.activeElement),text:p.innerText.slice(0,500)}))));
    await page.screenshot({path:path.join(output,'failure.png')});
  }
  throw error;
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
