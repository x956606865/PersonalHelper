import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-repair-');
const repo = path.join(root,'caption-service'), profile = path.join(root,'profile'), other = path.join(root,'other');
const output = path.resolve('.cache/terminal-tests/repair');
for (const dir of [profile,other,path.join(repo,'src'),output]) await mkdir(dir,{recursive:true});
execFileSync('git',['init','-q',repo]);
const file = path.join(repo,'src/caption.ts'), generated = path.join(repo,'dist/caption.js');
const expected = randomInt(2000,9000);
const original = `export function sampleRate(): number {\n  return "${expected}";\n}\n`;
await writeFile(file,original);
await writeFile(path.join(repo,'Makefile'),'build:\n\t@echo build >> attempts\n\t@"' + process.execPath + '" "' +
  path.resolve('node_modules/typescript/bin/tsc') + '" --pretty false --skipLibCheck --noEmitOnError --module commonjs --outDir dist src/caption.ts\n');
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
const runs = async () => (await readFile(path.join(repo,'attempts'),'utf8')).trim().split('\n').length;
let modelFailure;
const server = createServer(async (req,res) => {
  try {
    assert.equal(req.headers.authorization,'Bearer repair-test-only');
    if (req.url === '/v1/models') { res.end(JSON.stringify({data:[{id:'repair-fixture',reasoning:false}]})); return; }
    assert.equal(req.url,'/v1/chat/completions');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {messages,tools} = JSON.parse(raw);
    assert.ok(tools.some(t => t.function.name === 'edit_lines'));
    const first = JSON.parse(messages.find(m => m.role === 'user').content);
    assert.equal(first.directory,repo);
    assert.equal(first.command,'make build');
    assert.equal(first.exitCode,2);
    assert.match(first.output,/TS2322/);
    const lastQuestion = messages.filter(m => m.role === 'user').at(-1).content;
    const result = messages.filter(m => m.role === 'tool').at(-1);
    let name, args = {}, content;
    if (!result) {
      if (lastQuestion === '重新验证构建') name = 'rerun_command';
      else { name = 'search_block_output'; args = {query:'TS2322'}; }
    } else if (result.content.includes('error TS2322')) {
      const diagnostic = result.content.match(/^(\d+): (src\/[\w/-]+\.ts)\(\d+,\d+\): error TS2322/m);
      assert.ok(diagnostic);
      if (!messages.some(m => m.tool_calls?.some(c => c.function.name === 'read_block_lines'))) {
        name = 'read_block_lines';
        args = {start_line:Number(diagnostic[1]),end_line:Number(diagnostic[1])};
      } else { name = 'read_file'; args = {path:diagnostic[2]}; }
    } else if (result.content.includes('export function sampleRate')) {
      const match = result.content.match(/^  return "(\d+)";$/m);
      assert.ok(match);
      name = 'edit_lines';
      args = {path:'src/caption.ts',oldLines:[match[0]],newLines:['  return ' + match[1] + ';']};
    } else if (result.content.includes('已修改 src/caption.ts')) name = 'rerun_command';
    else if (result.content.includes('退出 0')) content = '构建通过，返回值现在符合 number 类型。';
    else if (result.content.includes('已拒绝补丁')) content = '补丁已拒绝，文件仍是原文。';
    else if (result.content.includes('文件已变化')) content = '文件已变化，需要重新审阅。';
    else if (result.content.includes('已拒绝运行')) content = '补丁已应用，构建尚未验证。';
    else throw new Error('Unexpected tool result: ' + result.content);
    const delta = name ? {tool_calls:[{index:0,id:'call_' + messages.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {content};
    const event = (delta,reason) => 'data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null) + event({},name ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  } catch (e) { modelFailure = e; console.error(e); res.writeHead(500).end(); }
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
let app;
try {
  app = await _electron.launch({executablePath:path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],env:{...process.env,ZDOTDIR:root,PI_CODING_AGENT_DIR:profile,CODEX_HOME:profile}});
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'repair-test-only'}),'http://127.0.0.1:' + server.address().port + '/v1');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  async function run(command,status) {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 ' + status).waitFor();
  }
  await run('cd ' + repo,0);
  await run('make build',2);
  await run('cd ' + other,0);
  await editor.fill('printf DRAFT');
  await editor.press('Meta+ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
  await pane.getByRole('menuitem',{name:'修复此命令块'}).click();
  const chat = page.getByRole('dialog',{name:'修复此命令块'});
  await chat.getByRole('button',{name:'开始修复'}).click();
  const trust = page.getByRole('dialog',{name:'信任此目录？'});
  assert.equal(await trust.locator('.block-ai-command').innerText(),repo);
  await trust.getByRole('button',{name:'信任并继续'}).click();
  const card = chat.getByRole('region',{name:'修复授权'});
  const diff = card.getByLabel('补丁差异');
  await diff.waitFor();
  assert.equal(await card.locator('.repair-location').innerText(),repo);
  assert.ok((await diff.innerText()).includes('-  return "' + expected + '";\n+  return ' + expected + ';'));
  assert.equal(await readFile(file,'utf8'),original);
  await chat.screenshot({path:path.join(output,'repair-patch.png')});
  await card.getByRole('button',{name:'拒绝'}).click();
  await chat.getByText('补丁已拒绝，文件仍是原文。',{exact:true}).waitFor();
  assert.equal(await readFile(file,'utf8'),original);
  assert.equal(await runs(),1);
  const follow = async question => {
    const input = chat.getByRole('textbox',{name:'追问'});
    await input.fill(question); await input.press('Enter');
  };
  await follow('按当前文件准备修复');
  await diff.waitFor();
  await writeFile(file,original + '// external edit\n');
  await card.getByRole('button',{name:'应用补丁'}).click();
  await chat.getByText('文件已变化，需要重新审阅。',{exact:true}).waitFor();
  assert.equal(await readFile(file,'utf8'),original + '// external edit\n');
  assert.equal(await runs(),1);
  await follow('再次准备修复');
  await card.getByRole('button',{name:'应用补丁'}).click();
  await card.getByRole('button',{name:'运行命令'}).waitFor();
  assert.equal(await readFile(file,'utf8'),original.replace('"' + expected + '"',String(expected)) + '// external edit\n');
  assert.equal(await runs(),1);
  assert.equal(await card.locator('code').innerText(),'make build');
  await chat.screenshot({path:path.join(output,'repair-command.png')});
  await card.getByRole('button',{name:'拒绝'}).click();
  await chat.getByText('补丁已应用，构建尚未验证。',{exact:true}).waitFor();
  assert.equal(await runs(),1);
  await assert.rejects(stat(generated),{code:'ENOENT'});
  await follow('重新验证构建');
  await card.getByRole('button',{name:'运行命令'}).click();
  await chat.getByText('make build · 退出 0',{exact:true}).waitFor();
  assert.equal(await runs(),2);
  assert.equal(execFileSync(process.execPath,['-p','require(process.argv[1]).sampleRate()',generated],{encoding:'utf8'}).trim(),String(expected));
  await chat.getByRole('button',{name:'关闭',exact:true}).waitFor();
  await chat.getByText('make build · 退出 0',{exact:true}).scrollIntoViewIfNeeded();
  await chat.screenshot({path:path.join(output,'repair-success.png')});
  await chat.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),'printf DRAFT');
  if (modelFailure) throw modelFailure;
  console.log('Packaged repair passed: actual TS2322, scoped cwd, diff/command rejection, approved fix and verified build artifact, draft preserved.');
} finally {
  if (app) {
    const page = app.windows().find(page => !page.isClosed());
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  server.closeAllConnections(); server.close();
}
