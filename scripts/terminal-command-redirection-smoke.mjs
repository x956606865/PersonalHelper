// Opt-in: the packaged app installs real Prettier and ESLint into a disposable pnpm repository.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {useTestCredentials} from './ai-smoke-credentials.mjs';

const root = await mkdtemp('/private/tmp/rei-command-redirect-');
const repo = path.join(root,'project'), profile = path.join(root,'profile'), bin = path.join(root,'bin');
const output = path.resolve('.cache/terminal-tests/command-redirection');
for (const dir of [repo,profile,bin,output]) await mkdir(dir,{recursive:true});
const globalCommand = 'npm install -g prettier', localCommand = 'pnpm add -D prettier';
const instruction = '只装在当前项目里', followUp = 'ESLint 也装一下', eslintCommand = 'pnpm add -D eslint';
const prettierAnswer = 'Prettier 安装完成。', eslintAnswer = 'ESLint 安装完成。', freshAnswer = '希望将 ESLint 装在哪里？';
let followUpUsers, freshUsers;
const manifest = JSON.stringify({name:'format-check',version:'1.0.0',private:true}) + '\n';
const env = {...process.env,HOME:root, XDG_CONFIG_HOME:path.join(root,'config'), XDG_DATA_HOME:path.join(root,'data'),
  XDG_CACHE_HOME:path.join(root,'cache'), COREPACK_HOME:path.join(root,'corepack'), PNPM_HOME:path.join(root,'pnpm-home'),
  npm_config_userconfig:path.join(root,'npmrc'), ZDOTDIR:root, CODEX_HOME:profile, PI_CODING_AGENT_DIR:profile};
const pnpm = process.env.REI_TEST_PNPM || execFileSync('which',['pnpm'],{encoding:'utf8'}).trim();
await writeFile(env.npm_config_userconfig,'registry=https://registry.npmjs.org/\nignore-scripts=true\n');
await writeFile(path.join(repo,'package.json'),manifest);
execFileSync('git',['init','-q',repo]);
execFileSync(pnpm,['install','--lockfile-only'],{cwd:repo,env,stdio:'pipe'});
const lock = await readFile(path.join(repo,'pnpm-lock.yaml'),'utf8');
const callsFile = path.join(root,'command-runs');
const calls = async () => existsSync(callsFile) ? (await readFile(callsFile,'utf8')).trimEnd().split('\n') : [];
// Count executable invocations before forwarding. An accidentally invoked global install fails safely.
await writeFile(path.join(bin,'npm'),'#!/bin/sh\necho "npm $*" >> "$REI_RUNS"\nexit 80\n',{mode:0o755});
await writeFile(path.join(bin,'pnpm'),'#!/bin/sh\necho "pnpm $*" >> "$REI_RUNS"\nexec "$REI_REAL_PNPM" "$@"\n',{mode:0o755});
env.REI_RUNS = callsFile;
env.REI_REAL_PNPM = pnpm;
env.PATH = bin + ':' + process.env.PATH;
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\nexport PATH='" + bin + "':$PATH\n");
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));

const server = createServer(async (req,res) => {
  try {
    assert.equal(req.headers.authorization,'Bearer test-redirection');
    if (req.url === '/v1/models') return res.end(JSON.stringify({data:[{id:'approval-fixture',reasoning:false}]}));
    assert.equal(req.url,'/v1/chat/completions');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {messages} = JSON.parse(raw);
    const results = messages.filter(m => m.role === 'tool');
    let name, args, content;
    const users = messages.filter(m => m.role === 'user').map(m => m.content);
    const first = JSON.parse(users[0]);
    assert.equal(first.directory,repo);
    if (first.description === followUp) {
      assert.deepEqual(users,[users[0]]);
      assert.ok(!JSON.stringify(messages).includes(instruction));
      assert.ok(!messages.some(m => m.role === 'assistant' || m.role === 'tool'));
      freshUsers = users;
      content = freshAnswer;
    } else if (users.at(-1) === followUp) {
      assert.deepEqual(users,[users[0],instruction,followUp]);
      if (!results.length) {
        assert.deepEqual(messages.filter(m => m.role !== 'system').map(m => [m.role,m.content]),[
          ['user',users[0]],['user',instruction],['assistant',prettierAnswer],['user',followUp],
        ]);
        followUpUsers = users;
        name = 'run_command'; args = {command:eslintCommand};
      } else {
        assert.equal(results.length,1);
        assert.ok(results[0].content.includes(eslintCommand + ' · 退出 0'),results[0].content);
        content = eslintAnswer;
      }
    } else switch (results.length) {
      case 0:
        name = 'run_command'; args = {command:globalCommand}; break;
      case 1:
        assert.match(results[0].content,/已拒绝运行 npm install -g prettier/);
        assert.equal(messages.at(-1).role,'user'); assert.equal(messages.at(-1).content,instruction);
        name = 'list_directory'; args = {path:'.'}; break;
      case 2: {
        const filename = results[1].content.split('\n').find(s => /^(?:pnpm-lock\.yaml|package-lock\.json)$/.test(s));
        assert.ok(filename); name = 'read_file'; args = {path:filename}; break;
      }
      case 3:
        assert.equal(results[2].content.trim(),lock.trim());
        name = 'run_command'; args = {command:results[2].content.includes('lockfileVersion:') ? localCommand : 'npm install -D prettier'}; break;
      case 4:
        assert.ok(results[3].content.includes(localCommand + ' · 退出 0'),results[3].content);
        content = prettierAnswer; break;
      default: throw Error('Unexpected request');
    }
    const delta = name ? {tool_calls:[{index:0,id:'call_'+results.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {content};
    const event = (delta,reason) => 'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null)+event({},name?'tool_calls':'stop')+'data: [DONE]\n\n');
  } catch (error) {console.error(error); res.writeHead(500).end();}
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app,page;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    env,args:['--core-user-data='+profile,'--use-mock-keychain']});
  await useTestCredentials(app,profile);
  page = await app.firstWindow(); page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'test-redirection'}),'http://127.0.0.1:'+server.address().port+'/v1');
  await page.evaluate(() => {
    window.observedTickets = [];
    window.reiPanel.ai.onText(delta => { if (delta.approval) window.observedTickets.push(delta.approval.ticket); });
  });
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo); await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const chat = page.getByRole('dialog',{name:'终端 Agent'});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('帮我全局安装 Prettier。');
  await chat.getByRole('button',{name:'发送'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  const card = chat.getByRole('region',{name:'命令授权'}), change = card.getByRole('button',{name:'换个做法'});
  await card.getByText(globalCommand,{exact:true}).waitFor();
  assert.ok(await card.getByRole('button',{name:'拒绝',exact:true}).isVisible());
  await change.click();
  const send = card.getByRole('button',{name:/拒绝并发送/});
  assert.ok(await send.isDisabled());
  await card.getByRole('button',{name:'返回',exact:true}).click();
  await change.click();
  await card.getByRole('textbox',{name:'新的要求'}).fill(instruction);
  await chat.screenshot({path:path.join(output,'command-redirection.png')});
  assert.deepEqual(await calls(),[]);
  await send.click();
  await card.getByText(localCommand,{exact:true}).waitFor();
  const tickets = await page.evaluate(() => window.observedTickets);
  assert.equal(tickets.length,2); assert.notEqual(tickets[0],tickets[1]);
  assert.equal(await readFile(path.join(repo,'package.json'),'utf8'),manifest);
  assert.equal(await readFile(path.join(repo,'pnpm-lock.yaml'),'utf8'),lock);
  assert.equal(existsSync(path.join(repo,'node_modules/.bin/prettier')),false);
  assert.deepEqual(await calls(),[]);
  await chat.screenshot({path:path.join(output,'command-redirection-approval.png')});
  await card.getByRole('button',{name:'运行命令',exact:true}).click();
  await chat.getByText(prettierAnswer,{exact:true}).waitFor({timeout:150000});
  assert.deepEqual(await calls(),[localCommand]);
  const version = execFileSync(path.join(repo,'node_modules/.bin/prettier'),['--version'],{encoding:'utf8'}).trim();
  assert.match(version,/^\d+\.\d+\.\d+/);
  assert.ok(JSON.parse(await readFile(path.join(repo,'package.json'),'utf8')).devDependencies.prettier);
  assert.ok((await readFile(path.join(repo,'pnpm-lock.yaml'),'utf8')).includes('prettier@'+version));
  await chat.screenshot({path:path.join(output,'command-redirection-installed.png')});
  await chat.getByRole('button',{name:'收起',exact:true}).click();
  await pane.getByRole('button',{name:'Agent 已完成'}).click();
  await chat.getByRole('textbox',{name:'追问'}).fill(followUp);
  await chat.getByRole('textbox',{name:'追问'}).press('Enter');
  await card.getByText(eslintCommand,{exact:true}).waitFor();
  const allTickets = await page.evaluate(() => window.observedTickets);
  assert.equal(new Set(allTickets).size,3);
  assert.deepEqual(await calls(),[localCommand]);
  assert.equal(existsSync(path.join(repo,'node_modules/.bin/eslint')),false);
  assert.equal(JSON.parse(await readFile(path.join(repo,'package.json'),'utf8')).devDependencies.eslint,undefined);
  await chat.getByText(followUp,{exact:true}).scrollIntoViewIfNeeded();
  await chat.screenshot({path:path.join(output,'conversation-correction-approval.png')});
  await card.getByRole('button',{name:'运行命令',exact:true}).click();
  await chat.getByText(eslintAnswer,{exact:true}).waitFor({timeout:180000});
  const eslintVersion = execFileSync(path.join(repo,'node_modules/.bin/eslint'),['--version'],{encoding:'utf8'}).trim();
  assert.match(eslintVersion,/^v\d+\.\d+\.\d+/);
  assert.ok(JSON.parse(await readFile(path.join(repo,'package.json'),'utf8')).devDependencies.eslint);
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(followUp);
  await chat.getByRole('button',{name:'发送'}).click();
  await chat.getByText(freshAnswer,{exact:true}).waitFor();
  await chat.screenshot({path:path.join(output,'conversation-correction-fresh.png')});
  assert.ok(followUpUsers && freshUsers);
  assert.deepEqual(await calls(),[localCommand,eslintCommand]);
  console.log({repo,tickets:allTickets,followUpUsers,freshUsers,executed:await calls(),version,eslintVersion});
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
