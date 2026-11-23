// Opt-in live test, pointing the packaged app at a running, loopback OpenAI-compatible model.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

const agentRun = process.argv.includes('--agent-run');
const repair = process.argv.includes('--repair');
const base = new URL(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'http://127.0.0.1:51962/v1');
assert.equal(base.hostname,'127.0.0.1');
const root = await mkdtemp('/private/tmp/rei-block-evidence-');
const repo = path.join(root,'workspace'), profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests',agentRun ? 'run-evidence' : 'block-evidence',path.basename(root));
for (const dir of [path.join(repo,'src'),profile,output]) await mkdir(dir,{recursive:true});
execFileSync('git',['init','-q',repo]);
const filename = 'src/metrics-' + randomUUID().slice(0,8) + '.ts';
await writeFile(path.join(repo,filename),'// metrics\n'.repeat(6) + 'export const timeoutMs: number = "fast";\n');
const counter = path.join(root,'build-attempts');
const build = [
  "const {spawnSync} = require('node:child_process');",
  "const fs = require('node:fs');",
  'fs.appendFileSync(' + JSON.stringify(counter) + ',"build\\n");',
  'const result = spawnSync(process.execPath,' + JSON.stringify([path.resolve('node_modules/typescript/bin/tsc'),'--pretty','false','--noEmit','--skipLibCheck',filename]) + ",{encoding:'utf8'});",
  "const diagnostic = result.stdout.trim();",
  "if (!result.status || diagnostic.split('\\n').length !== 1 || !diagnostic.includes('TS2322')) throw Error(diagnostic || result.stderr);",
  "for (let i=1; i<=20000; i++) fs.writeSync(1,(i===9000 ? diagnostic : i===20000 ? 'Build failed' : 'compile unit ' + String(i).padStart(5,'0'))+'\\n');",
  "process.exitCode = result.status;",
].join('\n');
// Keep the noise generator outside the trusted repository. The public build entry is a normal package script.
if (agentRun) {
  await writeFile(path.join(root,'compiler.cjs'),build);
  await writeFile(path.join(repo,'package.json'),JSON.stringify({private:true,scripts:{build:'node ../compiler.cjs'}}));
  await writeFile(path.join(repo,'.npmrc'),'loglevel=silent\n');
} else await writeFile(path.join(repo,'build.cjs'),build);
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\nexport PATH='" + path.dirname(process.execPath) + "':$PATH\n");
const question = agentRun ? '运行构建并解释为什么失败' : '为什么失败', original = 'node build.cjs';
const entry = agentRun ? '终端 Agent' : repair ? '修复此命令块' : '问这个命令块';
let app,page,chat;
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],env:{...process.env,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile}});
  page = await app.firstWindow(); page.setDefaultTimeout(30000);
  // Count marker lines in the complete request body. Only record measurements, tool arguments and the initial preview.
  await app.evaluate(({net},{url,filename}) => {
    globalThis.evidenceTrace = [];
    const fetch = net.fetch.bind(net);
    net.fetch = (input,init) => {
      if (String(input) === url + '/chat/completions') {
        const raw = String(init.body), body = JSON.parse(raw);
        const user = JSON.parse(body.messages.find(m => m.role === 'user').content);
        globalThis.evidenceTrace.push({
          model:body.model, bytes:Buffer.byteLength(raw), suppliedLines:[...new Set(raw.match(/compile unit \d{5}/g))].length,
          sawDiagnostic:raw.includes(filename), preview:user.output,question:user.question ?? user.description,
          steps:body.messages.filter(m => m.role === 'assistant').flatMap(m => (m.tool_calls ?? []).map(c => c.function)),
          toolResults:body.messages.filter(m => m.role === 'tool').map(m => m.content),
        });
      }
      return fetch(input,init);
    };
  },{url:base.href,filename});
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(baseUrl => window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:''}),base.href);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible'), editor = pane.getByRole('textbox',{name:'命令编辑器'});
  async function run(command,status) {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel(status === 0 ? '退出 0' : /^退出 [1-9]\d*$/).waitFor();
  }
  await run('cd ' + repo,0);
  if (agentRun) {
    await page.evaluate(async cwd => {
      await window.reiPanel.ai.request({kind:'trustBlockDirectory',cwd});
      window.runApprovals = [];
      window.reiPanel.ai.onText(delta => { if (delta.approval) window.runApprovals.push(delta.approval); });
    },repo);
    await pane.getByRole('button',{name:entry}).click();
    chat = page.getByRole('dialog',{name:entry});
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(question);
    await chat.getByRole('button',{name:'发送'}).click();
    const approve = chat.getByRole('button',{name:'运行命令',exact:true});
    await approve.waitFor({timeout:600000});
    const [approval] = await page.evaluate(() => window.runApprovals);
    assert.equal(approval.cwd,repo);
    assert.match(approval.command,/^npm (run|run-script) build$/);
    await approve.click();
  } else {
    await run(original,'failed');
    await editor.press('Meta+ArrowUp'); await page.keyboard.press('Enter');
    await pane.getByRole('menuitem',{name:entry}).click();
    chat = page.getByRole('dialog',{name:entry});
    await chat.getByRole('textbox',{name:'问题'}).fill(question);
    await chat.getByRole('button',{name:repair ? '开始修复' : '发送',exact:true}).click();
    await page.getByRole('button',{name:'信任并继续'}).click();
  }
  await chat.getByRole('button',{name:'关闭',exact:true}).waitFor({timeout:600000});
  const approvals = agentRun ? await page.evaluate(() => window.runApprovals.length) : 0;
  const attempts = (await readFile(counter,'utf8')).trim().split('\n').length;
  const trace = await app.evaluate(()=>globalThis.evidenceTrace);
  const answer = await chat.locator('.chat-answer').innerText();
  await writeFile(path.join(output,'measurements.json'),JSON.stringify({filename,answer,trace,approvals,attempts},null,2));
  console.log(JSON.stringify({output,filename,answer,approvals,attempts,requests:trace.map(r=>[r.bytes,r.suppliedLines]),steps:trace.at(-1)?.steps,preview:trace[0]?.preview},null,2));
  assert.equal(trace[0].question,question); assert.equal(trace[0].sawDiagnostic,false);
  const preview = agentRun ? trace.flatMap(r=>r.toolResults).find(t=>t.includes('run_id=')) : trace[0].preview;
  assert.match(preview,/省略第 9–19992 行/);assert.match(preview,/20000: Build failed/);
  assert.ok(!preview.includes(filename));
  assert.equal(attempts,1);
  if (agentRun) assert.equal(approvals,1);
  assert.ok(trace.every(r => r.suppliedLines < 200 && r.bytes < 100000));
  const steps = trace.at(-1).steps.map(s=>s.name);
  assert.ok(steps.includes(agentRun ? 'search_command_output' : 'search_block_output') && steps.includes(agentRun ? 'read_command_lines' : 'read_block_lines'));
  assert.ok(trace.at(-1).toolResults.some(text => text.includes('9000: ' + filename + '(7,')));
  assert.ok(trace.at(-1).toolResults.some(text => text.includes('8999: ') && text.includes('9000: ' + filename) && text.includes('9001: ')));
  assert.equal(steps.filter(name => ['edit_lines','run_command','rerun_command'].includes(name)).length,agentRun ? 1 : 0);
  assert.ok(answer.includes(path.basename(filename)));assert.match(answer,/\b7\b|第\s*7\s*行/);
  assert.match(answer,/TS2322/); assert.match(answer,/\b14\b|第\s*14\s*列/);
  assert.match(answer,/string|字符串/i); assert.match(answer,/number|数字|数值/i);
  const reads = chat.locator('summary').filter({hasText:'已查阅的命令输出'});
  await chat.getByText(filename,{exact:false}).first().scrollIntoViewIfNeeded();
  await chat.screenshot({path:path.join(output,'block-evidence-answer.png')});
  await reads.click();
  await reads.locator('..').locator('code').last().scrollIntoViewIfNeeded();
  await chat.screenshot({path:path.join(output,'block-evidence-live.png')});
} finally {
  if (app) {
    const closing=app.close();
    if(page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
}
