import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { useTestCredentials } from './ai-smoke-credentials.mjs';

// Opt-in packaged test: download one pinned dev dependency into a temporary project.
const root = await mkdtemp('/private/tmp/rei-install-');
const repo = path.join(root,'cli-lab'), profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests/approved-install');
const original = './node_modules/.bin/prettier --check example.json';
const install = 'npm install --save-dev --save-exact prettier@3.6.2';
const copy = 'cp -R examples/csv-preview .pi/skills/';
const source = 'examples/csv-preview/SKILL.md', target = '.pi/skills/csv-preview/SKILL.md';
const manifest = JSON.stringify({name:'cli-lab',private:true}) + '\n';
for (const dir of [path.dirname(source),'.pi/skills']) await mkdir(path.join(repo,dir),{recursive:true});
for (const dir of [profile,output]) await mkdir(dir,{recursive:true});
execFileSync('git',['init','-q',repo]);
await writeFile(path.join(repo,'package.json'),manifest);
await writeFile(path.join(repo,'example.json'),'true\n');
await writeFile(path.join(repo,source),'---\nname: csv-preview\ndescription: Preview a CSV header.\n---\nRead the first row.\n');
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\nexport PATH='" + path.dirname(process.execPath) + "':$PATH\n");
await writeFile(path.join(root,'npmrc'),'registry=https://registry.npmjs.org/\ncache=' + path.join(root,'npm-cache') + '\naudit=false\nfund=false\nignore-scripts=true\n');

const server = createServer(async (req,res) => {
  try {
    assert.equal(req.headers.authorization,'Bearer install-test-only');
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({data:[{id:'install-fixture',reasoning:false}]}));
      return;
    }
    assert.equal(req.url,'/v1/chat/completions');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const {messages,tools} = JSON.parse(raw);
    const first = JSON.parse(messages.find(m => m.role === 'user').content);
    const repair = first.command === original;
    assert.equal(first.directory,repo);
    assert.ok(tools.some(t => t.function.name === 'run_command'));
    assert.equal(tools.some(t => t.function.name === 'rerun_command'),repair);
    if (repair) { assert.equal(first.exitCode,127); assert.match(first.output,/prettier/); }
    const result = messages.filter(m => m.role === 'tool').at(-1);
    let name, args = {}, content;
    if (!result) {
      name = 'read_file'; args = {path:repair ? 'package.json' : source};
    } else if (result.content.includes('已拒绝运行')) {
      content = '已取消安装。';
    } else if (result.content.includes('cli-lab') || result.content.includes('Preview a CSV header')) {
      name = 'run_command'; args = {command:repair ? install : copy};
    } else if (result.content.includes(install + ' · 退出 0')) {
      assert.match(result.content,/added 1 package/);
      name = 'rerun_command';
    } else if (result.content.includes(original + ' · 退出 0')) {
      assert.match(result.content,/All matched files use Prettier code style/);
      content = 'Prettier 已安装，example.json 格式检查通过。';
    } else if (result.content.includes(copy + ' · 退出 0')) {
      content = '已复制 csv-preview 到当前项目。';
    } else throw Error('意外的工具结果 ' + result.content);
    const delta = name ? {tool_calls:[{index:0,id:'call_' + messages.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {content};
    const event = (delta,reason) => 'data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null) + event({},name ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  } catch (error) { console.error(error); res.writeHead(500).end(); }
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app, page;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],
    env:{...process.env,ZDOTDIR:root,PI_CODING_AGENT_DIR:profile,CODEX_HOME:profile,npm_config_userconfig:path.join(root,'npmrc')}});
  await useTestCredentials(app,profile);
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'install-test-only'}),'http://127.0.0.1:' + server.address().port + '/v1');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible'), editor = pane.getByRole('textbox',{name:'命令编辑器'});
  async function run(command,status) {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 ' + status).waitFor();
  }
  await run('cd ' + repo,0); await run(original,127);
  await editor.fill('printf draft');
  await editor.press('Meta+ArrowUp'); await page.keyboard.press('Enter');
  await pane.getByRole('menuitem',{name:'修复此命令块'}).click();
  const chat = page.getByRole('dialog',{name:'修复此命令块'});
  await chat.getByRole('textbox',{name:'问题'}).fill('安装缺少的项目依赖，再运行格式检查。');
  await chat.getByRole('button',{name:'开始修复'}).click();
  await page.getByRole('button',{name:'信任并继续'}).click();
  async function review(dialog,command,label = '命令授权') {
    const card = dialog.getByRole('region',{name:label});
    await card.waitFor({timeout:90000});
    assert.equal(await card.locator('code').textContent(),command);
    assert.equal(await card.locator('.repair-location').innerText(),repo);
    assert.ok(await card.getByRole('button',{name:'拒绝'}).evaluate(el => el === document.activeElement));
    return card;
  }
  const card = await review(chat,install);
  await chat.screenshot({path:path.join(output,'install-approval.png')});
  await card.getByRole('button',{name:'拒绝'}).click();
  await chat.getByText('已取消安装。',{exact:true}).waitFor();
  assert.equal(await readFile(path.join(repo,'package.json'),'utf8'),manifest);
  for (const name of ['package-lock.json','node_modules']) assert.equal(existsSync(path.join(repo,name)),false);
  const follow = chat.getByRole('textbox',{name:'追问'});
  await follow.fill('现在安装并验证。'); await follow.press('Enter');
  await (await review(chat,install)).getByRole('button',{name:'运行命令'}).click();
  const verify = await review(chat,original,'修复授权');
  assert.equal(JSON.parse(await readFile(path.join(repo,'package.json'))).devDependencies.prettier,'3.6.2');
  assert.equal(execFileSync(path.join(repo,'node_modules/.bin/prettier'),['--version'],{encoding:'utf8'}).trim(),'3.6.2');
  await verify.getByRole('button',{name:'运行命令'}).click();
  await chat.getByText('Prettier 已安装，example.json 格式检查通过。',{exact:true}).waitFor();
  await chat.screenshot({path:path.join(output,'install-verified.png')});
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),'printf draft');

  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const draft = page.getByRole('dialog',{name:'终端 Agent'});
  await draft.getByRole('textbox',{name:'描述你想做什么'}).fill('把仓库里的 csv-preview 安装为当前项目的 Pi skill。');
  await draft.getByRole('button',{name:'发送'}).click();
  const skillCard = await review(draft,copy);
  assert.equal(existsSync(path.join(repo,target)),false);
  await skillCard.getByRole('button',{name:'运行命令'}).click();
  await draft.getByText('已复制 csv-preview 到当前项目。',{exact:true}).waitFor();
  assert.deepEqual(await readFile(path.join(repo,target)),await readFile(path.join(repo,source)));
  await draft.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),'printf draft');
  console.log('Verified rejected install, approved npm install, separately approved check, skill copy, preserved draft.');
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
