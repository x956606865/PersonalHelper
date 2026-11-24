// Opt-in packaged test. Real pnpm workspace, model requests captured by a local fixture.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {useTestCredentials} from './ai-smoke-credentials.mjs';

const root = await mkdtemp('/private/tmp/rei-ask-user-');
const repo = path.join(root,'project'), profile = path.join(root,'profile'), bin = path.join(root,'bin');
const output = path.resolve('.cache/terminal-tests/agent-clarification');
for (const dir of [repo,profile,bin,output]) await mkdir(dir,{recursive:true});
const request = '给应用装上 Prettier', question = '装到哪个应用？';
const custom = '先不安装，只列出两个应用名。', target = '@demo/web';
const command = 'pnpm --filter @demo/web add -D prettier';
const manifest = name => JSON.stringify({name,private:true,version:'1.0.0'}) + '\n';
const appNames = ['web','admin'];
const read = file => readFile(path.join(repo,file),'utf8');
const env = {...process.env,HOME:root, XDG_CONFIG_HOME:path.join(root,'config'), XDG_DATA_HOME:path.join(root,'data'),
  XDG_CACHE_HOME:path.join(root,'cache'), COREPACK_HOME:path.join(root,'corepack'), PNPM_HOME:path.join(root,'pnpm-home'),
  npm_config_userconfig:path.join(root,'npmrc'), ZDOTDIR:root, CODEX_HOME:profile, PI_CODING_AGENT_DIR:profile};
const pnpm = process.env.REI_TEST_PNPM || execFileSync('which',['pnpm'],{encoding:'utf8'}).trim();
await writeFile(env.npm_config_userconfig,'registry=https://registry.npmjs.org/\nignore-scripts=true\n');
await writeFile(path.join(repo,'package.json'),manifest('workspace'));
await writeFile(path.join(repo,'pnpm-workspace.yaml'),"packages:\n  - 'apps/*'\n");
for (const appName of appNames) {
  const dir = path.join(repo,'apps',appName);
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'package.json'),manifest('@demo/'+appName));
}
execFileSync('git',['init','-q',repo]);
execFileSync(pnpm,['install','--lockfile-only'],{cwd:repo,env,stdio:'pipe'});
const lock = await readFile(path.join(repo,'pnpm-lock.yaml'),'utf8');
const callsFile = path.join(root,'command-runs');
const calls = async () => existsSync(callsFile) ? (await readFile(callsFile,'utf8')).trimEnd().split('\n') : [];
await writeFile(path.join(bin,'pnpm'),'#!/bin/sh\necho "pnpm $*" >> "$REI_RUNS"\nexec "$REI_REAL_PNPM" "$@"\n',{mode:0o755});
env.REI_RUNS = callsFile;
env.REI_REAL_PNPM = pnpm;
env.PATH = bin + ':' + process.env.PATH;
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\nexport PATH='" + bin + "':$PATH\n");
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));

const server = createServer(async (req,res) => {
  try {
    assert.equal(req.headers.authorization,'Bearer test-clarification');
    if (req.url === '/v1/models') return res.end(JSON.stringify({data:[{id:'workspace-fixture',reasoning:false}]}));
    assert.equal(req.url,'/v1/chat/completions');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {messages,tools} = JSON.parse(raw);
    assert.ok(tools.some(t => t.function.name === 'ask_user'));
    const results = messages.filter(m => m.role === 'tool').map(m => m.content);
    const users = messages.filter(m => m.role === 'user').map(m => m.content);
    assert.deepEqual(JSON.parse(users[0]),{description:request,directory:repo});
    let name, args, content;
    if (users.length === 1) {
      switch (results.length) {
        case 0: name = 'read_file'; args = {path:'pnpm-workspace.yaml'}; break;
        case 1:
          assert.match(results[0],/apps\/\*/);
          name = 'list_directory'; args = {path:'apps'}; break;
        case 2:
        case 3: {
          const directory = results[1].trim().split('\n')[results.length-2];
          name = 'read_file'; args = {path:'apps/'+directory+'package.json'}; break;
        }
        case 4: {
          const options = results.slice(2).map(text => JSON.parse(text).name);
          assert.deepEqual(options.sort(),['@demo/admin',target]);
          name = 'ask_user'; args = {question,options}; break;
        }
        case 6:
          assert.ok(results.slice(4).every(text => text.includes('单独调用 ask_user')));
          name='ask_user'; args={question,options:[target,'@demo/admin']}; break;
        default: throw Error('Unexpected tool call after clarification');
      }
    } else {
      assert.equal(users.length,2);
      const previous = messages.find(m => m.role === 'assistant' && m.content?.includes(question));
      assert.ok(previous?.content.includes(target) && previous.content.includes('@demo/admin'));
      if (users[1] === custom) content = '两个应用是 @demo/web 和 @demo/admin。';
      else {
        assert.equal(users[1],target);
        if (!results.length) {
          name = 'run_command'; args = {command:'pnpm --filter '+users[1]+' add -D prettier'};
        } else {
          assert.equal(results.length,1); assert.ok(results[0].includes(command+' · 退出 0'),results[0]);
          content = 'Prettier 已装到 web。';
        }
      }
    }
    const delta = name ? {tool_calls:[{index:0,id:'call_'+results.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {content};
    if(users.length===1 && results.length===4) delta.tool_calls.push({index:1,id:'other',type:'function',function:{name:'run_command',arguments:JSON.stringify({command:'echo unexpected'})}});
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
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'test-clarification'}),'http://127.0.0.1:'+server.address().port+'/v1');
  await page.evaluate(() => {
    window.observedTickets = [];
    window.reiPanel.ai.onText(delta => { if (delta.approval) window.observedTickets.push(delta.approval.ticket); });
  });
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo); await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  const draft = pane.getByRole('button',{name:'终端 Agent'});
  const chat = page.getByRole('dialog',{name:'终端 Agent'});
  async function ask(trust) {
    await draft.click();
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(request);
    await chat.getByRole('button',{name:'发送'}).click();
    if (trust) await page.getByRole('button',{name:'信任并继续'}).click();
    const group = chat.getByRole('group',{name:question,exact:true});
    await group.getByRole('button',{name:target,exact:true}).waitFor();
    assert.ok(await group.getByRole('button',{name:'@demo/admin',exact:true}).isVisible());
    return group;
  }
  async function assertUntouched() {
    for (const appName of appNames)
      assert.equal(await read('apps/'+appName+'/package.json'),manifest('@demo/'+appName));
    assert.equal(await read('pnpm-lock.yaml'),lock);
    assert.equal(await read('package.json'),manifest('workspace'));
    assert.deepEqual(await calls(),[]);
  }
  await ask(true);
  const freeform = chat.getByRole('textbox',{name:'你的回答'});
  await freeform.fill(custom);
  await freeform.press('Enter');
  await chat.getByText('两个应用是 @demo/web 和 @demo/admin。',{exact:true}).waitFor();
  await assertUntouched();
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  const group = await ask(false);
  await assertUntouched();
  assert.deepEqual(await page.evaluate(() => window.observedTickets),[]);
  await chat.screenshot({path:path.join(output,'agent-clarification-options.png')});
  await group.getByRole('button',{name:target,exact:true}).click();
  const approval = chat.getByRole('region',{name:'命令授权'});
  await approval.getByText(command,{exact:true}).waitFor();
  await assertUntouched();
  const tickets = await page.evaluate(() => window.observedTickets);
  assert.equal(tickets.length,1);
  await chat.screenshot({path:path.join(output,'agent-clarification-approval.png')});
  await approval.getByRole('button',{name:'运行命令',exact:true}).click();
  await chat.getByText('Prettier 已装到 web。',{exact:true}).waitFor({timeout:150000});
  assert.deepEqual(await calls(),[command]);
  assert.equal(await read('apps/admin/package.json'),manifest('@demo/admin'));
  assert.equal(await read('package.json'),manifest('workspace'));
  const web = JSON.parse(await read('apps/web/package.json'));
  assert.deepEqual(Object.keys(web.devDependencies),['prettier']);
  const version = execFileSync(path.join(repo,'apps/web/node_modules/.bin/prettier'),['--version'],{encoding:'utf8'}).trim();
  assert.match(version,/^\d+\.\d+\.\d+/);
  assert.equal(existsSync(path.join(repo,'apps/admin/node_modules/.bin/prettier')),false);
  console.log({repo,custom,target,command,approvals:tickets.length,executions:await calls(),version});
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
