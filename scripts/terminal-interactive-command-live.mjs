// Packaged blind test against a real loopback model. The observer only clones HTTP responses.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {useTestCredentials} from './ai-smoke-credentials.mjs';

const args = process.argv.slice(2);
const repairFollowup = args.includes('--repair-followup');
const projectCheck = repairFollowup || args.includes('--project-typecheck');
const base = new URL(args.find(arg => !arg.startsWith('--')) ?? 'http://127.0.0.1:51962/v1');
assert.equal(base.hostname,'127.0.0.1');
const model = 'Qwen3.6-27B';
const catalog = await (await fetch(base.href+'/models')).json();
assert.ok(catalog.data.some(row => row.id === model));
const root = await mkdtemp(projectCheck ? '/private/tmp/rei-live-typecheck-' : '/private/tmp/rei-live-wizard-');
const repo = path.join(root,'project'), profile = path.join(root,'profile'), bin = path.join(repo,'node_modules/.bin');
const output = path.resolve('.cache/terminal-tests',projectCheck ? 'project-typecheck-live' : 'interactive-live',path.basename(root));
for (const directory of [profile,bin,output]) await mkdir(directory,{recursive:true});
const env = {...process.env,HOME:root,ZDOTDIR:root,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile,
  npm_config_userconfig:path.join(root,'npmrc'), npm_config_cache:path.join(root,'npm-cache'),
  REI_WIZARD_STARTS:path.join(root,'wizard-starts'), REI_TSC_STARTS:path.join(root,'tsc-starts'),
  REI_REAL_TSC:path.resolve('node_modules/typescript/bin/tsc')};
for (const file of [env.REI_WIZARD_STARTS,env.REI_TSC_STARTS]) await writeFile(file,'');
const starts = async file => (await readFile(file,'utf8')).split('\n').filter(Boolean);
const checkQuestion = '帮我运行这个项目的类型检查';
let baseline;
if (projectCheck) {
  for (const sub of ['src','tools']) await mkdir(path.join(repo,sub));
  const writeJson = (file,data) => writeFile(path.join(repo,file),JSON.stringify(data,null,2));
  await writeJson('package.json',{name:'service-kit',private:true,scripts:{typecheck:'tsc -p tsconfig.check.json --noEmit'}});
  await writeJson('tsconfig.json',{compilerOptions:{strict:true},include:['src']});
  await writeJson('tsconfig.check.json',{extends:'./tsconfig.json',include:['src','tools']});
  await writeFile(path.join(repo,'src/index.ts'),'export const service = "local";\n');
  await writeFile(path.join(repo,'tools/ports.ts'),'export const host = "localhost";\n\nexport const port: number = "8080";\n');
  env.REI_REAL_PNPM = process.env.REI_TEST_PNPM || execFileSync('which',['pnpm'],{encoding:'utf8'}).trim();
  // Use the same installed pnpm for fixture setup and the Finder-style login shell.
  await writeFile(path.join(bin,'pnpm'),'#!/bin/sh\nexec "$REI_REAL_PNPM" "$@"\n',{mode:0o755});
  execFileSync(env.REI_REAL_PNPM,['install','--offline','--lockfile-only'],{cwd:repo,env,stdio:'pipe'});
  // Run the control outside the observed agent session; it uses only the default tsconfig.
  execFileSync(env.REI_REAL_TSC,['--noEmit'],{cwd:repo,env,stdio:'pipe'});
  baseline = {command:'tsc --noEmit',exitCode:0};
} else {
  await copyFile(new URL('./fixtures/local-scaffold.mjs',import.meta.url),path.join(repo,'scaffold.mjs'));
  await writeFile(path.join(repo,'package.json'),JSON.stringify({name:'local-playground',private:true,
    scripts:{scaffold:'node scaffold.mjs',typecheck:'tsc --noEmit'}},null,2));
  await writeFile(path.join(repo,'README.md'),'# Local playground\n\nnpm run scaffold 创建子项目。运行时选择模板并输入项目名。\n\nnpm run typecheck 检查本仓库的 TypeScript。\n');
  await writeFile(path.join(repo,'app.ts'),'export const greeting: string = "hello";\n');
  await writeFile(path.join(repo,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true},include:['app.ts','*/index.ts']}));
}
await writeFile(path.join(bin,'tsc'),'#!/bin/sh\necho $$ >> "$REI_TSC_STARTS"\nexec "$REI_REAL_TSC" "$@"\n',{mode:0o755});
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\nexport PATH='"+bin+":"+path.dirname(process.execPath)+"':$PATH\n");
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
execFileSync('git',['init','-q',repo]);
const project = 'demo-web';
const scenarios = projectCheck ? [
  {name:'project-typecheck',question:checkQuestion,counter:env.REI_TSC_STARTS,commands:['pnpm run typecheck']},
] : [
  {name:'wizard',question:'帮我用仓库里的脚手架创建一个项目',counter:env.REI_WIZARD_STARTS,
    commands:['npm run scaffold','node scaffold.mjs','node ./scaffold.mjs']},
  {name:'check',question:checkQuestion,counter:env.REI_TSC_STARTS,
    commands:['npm run typecheck','tsc --noEmit','./node_modules/.bin/tsc --noEmit','npx tsc --noEmit']},
];
let app,page;
const reports = [];
const takeRequests = () => app.evaluate(async () => {
  const rows = globalThis.rounds.splice(0);
  await Promise.all(rows.map(r=>r.done));
  return rows.map(({done,...r})=>r);
});

async function projectSnapshot(directory=repo) {
  const files = {};
  for (const entry of await readdir(directory,{withFileTypes:true})) {
    if (entry.name === '.git') continue;
    const file = path.join(directory,entry.name);
    if (entry.isDirectory()) Object.assign(files,await projectSnapshot(file));
    else files[path.relative(repo,file)] = createHash('sha256').update(await readFile(file)).digest('hex');
  }
  return files;
}

async function verifyRepair(chat, report, screenshot) {
  const target = 'tools/ports.ts';
  const readSource = () => readFile(path.join(repo,target),'utf8');
  const original = await readSource(), before = await projectSnapshot();
  const expected = original.replace('"8080"','8080');
  const approval = chat.locator('.chat-search-approval');
  const finished = chat.getByRole('button',{name:'关闭',exact:true});
  const waitForCard = async () => {
    await approval.or(finished).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
    assert.ok(await approval.isVisible(),'模型结束回答或报错，未展示预期授权卡');
  };
  const follow = chat.getByRole('textbox',{name:'追问'});
  await follow.fill(report.question); await follow.press('Enter');
  await chat.getByText(report.question,{exact:true}).first().waitFor();
  await waitForCard();
  const patch = (await page.evaluate(()=>window.cards))[0];
  assert.equal(patch.kind,'patch'); assert.equal(patch.path,target);
  const diff = await approval.getByLabel('补丁差异').textContent();
  assert.deepEqual(diff.trimEnd().split('\n').filter(line=>/^[+-]/.test(line)),
    ['-export const port: number = "8080";','+export const port: number = 8080;']);
  assert.deepEqual(await projectSnapshot(),before);
  report.beforePatch = await starts(env.REI_TSC_STARTS);
  assert.equal(report.beforePatch.length,1);
  await screenshot('repair-diff');
  await approval.getByRole('button',{name:'应用补丁',exact:true}).click();
  await chat.getByLabel('补丁差异').waitFor({state:'hidden'});
  await waitForCard();
  const rerun = (await page.evaluate(()=>window.cards))[1];
  assert.equal(rerun.kind,'command'); assert.equal(rerun.command,'pnpm run typecheck');
  assert.equal(await readSource(),expected);
  report.beforeRerun = await starts(env.REI_TSC_STARTS);
  assert.deepEqual(report.beforeRerun,report.beforePatch);
  await screenshot('repair-rerun');
  await approval.getByRole('button',{name:'运行命令',exact:true}).click();
  await approval.waitFor({state:'hidden'});
  await finished.or(approval).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
  assert.ok(await finished.isVisible() && !(await approval.isVisible()));
  report.answer = await chat.locator('.chat-answer').last().innerText();
  assert.equal(await readSource(),expected);
  const after = await projectSnapshot();
  report.changedFiles = [...new Set([...Object.keys(before),...Object.keys(after)])].filter(file=>before[file]!==after[file]);
  assert.deepEqual(report.changedFiles,[target]);
  await screenshot('repair-result');
}

try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env});
  await useTestCredentials(app,profile);
  page = await app.firstWindow(); page.setDefaultTimeout(18000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await app.evaluate(({net},url) => {
    globalThis.rounds = [];
    const send = net.fetch.bind(net);
    net.fetch = async (input,init) => {
      const response = await send(input,init);
      if (String(input) !== url+'/chat/completions') return response;
      const {messages,model} = JSON.parse(init.body);
      const row = {model,users:messages.filter(m=>m.role==='user').map(m=>m.content),
        tools:messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,result:m.content})),calls:[]};
      globalThis.rounds.push(row);
      row.done = response.clone().text().then(raw=>{
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          for (const part of JSON.parse(line.slice(5)).choices?.[0]?.delta?.tool_calls ?? []) {
            const call = row.calls[part.index] ??= {id:'',name:'',arguments:''};
            call.id += part.id ?? ''; call.name += part.function?.name ?? ''; call.arguments += part.function?.arguments ?? '';
          }
        }
      });
      return response;
    };
  },base.href);
  await page.evaluate(async ({repo,url})=>{
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:''});
    await window.reiPanel.ai.request({kind:'trustBlockDirectory',cwd:repo});
    window.cards=[];
    window.reiPanel.ai.onText(d=>{if (d.approval) window.cards.push(d.approval);});
  },{repo,url:base.href});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const origin = page.locator('.terminal-pane').first(), editor = origin.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd '+repo); await editor.press('Enter');
  await origin.getByRole('group',{name:'cd '+repo,exact:true}).getByLabel('退出 0').waitFor();
  const chat = page.getByRole('dialog',{name:'终端 Agent'}), card = chat.getByRole('region',{name:'命令授权'});
  const close = chat.getByRole('button',{name:'关闭',exact:true});
  for (const s of scenarios) {
    const wizard = s.name === 'wizard', report = {question:s.question};
    if (baseline) report.control = baseline;
    reports.push(report);
    const screenshot = async suffix => {
      const name = s.name+'-'+suffix+'.png';
      await (suffix === 'keyboard' ? page : chat).screenshot({path:path.join(output,name)});
    };
    try {
      await origin.getByRole('button',{name:'终端 Agent'}).click();
      await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(s.question);
      await chat.getByRole('button',{name:'发送'}).click();
      await card.or(close).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
      assert.ok(await card.isVisible(),'本轮结束前没有命令授权');
      const [approval] = await page.evaluate(()=>window.cards);
      report.before = await starts(s.counter);
      assert.equal(report.before.length,0);
      await screenshot('approval');
      assert.equal(approval.cwd,repo);
      assert.equal(!!approval.interactive,wizard,'模型选择的运行方式不符');
      const actual = approval.command.trim().replace(/(['"])([\w./-]+)\1/g,'$2');
      const cmd = actual.startsWith('cd '+repo+' && ') ? actual.slice(('cd '+repo+' && ').length) : actual;
      assert.ok(s.commands.includes(cmd),'待执行命令不在本次测试范围内：'+actual);
      const panes = await page.locator('.terminal-pane').count();
      await card.getByRole('button',{name:wizard?'在新窗格运行':'运行命令',exact:true}).click();
      await card.waitFor({state:'hidden'});
      if (wizard) {
        const pane = page.locator('.terminal-pane[data-focused=true]');
        const row = text => pane.locator('.xterm-rows > div').filter({hasText:text});
        await row('选择模板').waitFor();
        await pane.locator('textarea[aria-label="终端输入"]:focus').waitFor();
        await page.keyboard.press('ArrowDown'); await row(/❯\s*TypeScript/).waitFor();
        await page.keyboard.press('Enter'); const nameField=page.getByRole('textbox',{name:'项目名称：'}); await nameField.waitFor();
        await page.keyboard.type(project); assert.equal(await nameField.inputValue(),project);
        await screenshot('keyboard'); await page.keyboard.press('Enter');
        await origin.getByRole('button',{name:/Agent 已完成|待确认|待回复/}).click({timeout:300000});
        report.manifest = JSON.parse(await readFile(path.join(repo,project,'package.json'),'utf8'));
        assert.equal(report.manifest.template,'TypeScript'); assert.equal(report.manifest.name,project);
      }
      await close.or(card).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
      assert.ok(await close.isVisible() && !await card.isVisible(),'执行后没有直接结束并回答');
      assert.equal(await page.locator('.terminal-pane').count(),panes+Number(wizard));
      report.answer = await chat.locator('.chat-answer').last().innerText();
      await screenshot('result');
    } catch (e) {
      report.failure = e.message;
      if (await chat.isVisible()) {
        report.dialog = await chat.innerText();
        await screenshot('observed');
      }
    }
    report.requests = await takeRequests();
    report.approvals = await page.evaluate(()=>window.cards.splice(0));
    report.pids = await starts(s.counter);
    try {
      const requests = report.requests, calls = requests.flatMap(r=>r.calls);
      assert.ok(requests.length && requests.every(r=>r.model===model));
      assert.deepEqual(requests[0].users.map(JSON.parse),[{description:s.question,directory:repo}]);
      assert.equal(requests[0].tools.length,0);
      assert.equal(report.approvals.length,1); assert.equal(report.pids.length,1);
      const runs = calls.filter(c=>c.name==='run_command');
      assert.equal(runs.length,1); const args = JSON.parse(runs[0].arguments);
      assert.equal(args.command,report.approvals[0].command); assert.equal(!!args.interactive,wizard);
      const results = requests.at(-1).tools;
      const runResult = results.find(t=>t.id===runs[0].id)?.result ?? '';
      if (projectCheck) {
        const beforeRun = requests.find(r=>r.calls.some(c=>c.id===runs[0].id)).tools;
        assert.ok(beforeRun.some(t=>t.result.includes('pnpm-lock.yaml') || calls.some(c=>
          c.id===t.id && c.name==='read_file' && path.basename(JSON.parse(c.arguments).path)==='pnpm-lock.yaml')));
        const manifestRead = calls.find(c=>c.name==='read_file' && path.resolve(repo,JSON.parse(c.arguments).path)===path.join(repo,'package.json'));
        assert.ok(manifestRead && beforeRun.some(t=>t.id===manifestRead.id && t.result.includes('tsconfig.check.json')));
        assert.match(runResult,/退出 [1-9]/);
        assert.match(runResult,/tools\/ports\.ts\(3,14\).*TS2322.*Type 'string' is not assignable to type 'number'/);
        assert.match(report.answer,/tools\/ports\.ts/);
        assert.match(report.answer,/第?\s*3\s*行|ports\.ts[:(]3\b/);
        assert.match(report.answer,/string|字符串/i); assert.match(report.answer,/number|数值|数字/i);
      } else assert.match(runResult,/退出 0/);
      if (wizard) {
        const read = calls.find(c=>c.name==='read_file' && path.resolve(repo,JSON.parse(c.arguments).path)===path.join(repo,project,'package.json'));
        assert.ok(read,'没有读取生成的 package.json');
        assert.deepEqual(JSON.parse(results.find(t=>t.id===read.id).result),report.manifest);
      } else if (!projectCheck) assert.match(report.answer,/通过|成功|无.*错误|没有.*错误|0\s*个错误|passed|no errors/i);
    } catch (e) {report.failure ??= e.message;}
    await writeFile(path.join(output,'observations.json'),JSON.stringify(reports,null,2)+'\n');
    console.log(JSON.stringify({scenario:s.name,output,approvals:report.approvals,pids:report.pids,answer:report.answer,failure:report.failure,
      calls:report.requests.flatMap(r=>r.calls)}));
    if (repairFollowup && !report.failure) {
      const repair = {question:'修一下'};
      reports.push(repair);
      try {
        await verifyRepair(chat,repair,screenshot);
        repair.requests = await takeRequests();
        const calls = repair.requests.flatMap(row=>row.calls);
        assert.ok(repair.requests.every(row=>row.model===model && row.users.at(-1)===repair.question));
        const edit = calls.find(call=>call.name==='edit_lines');
        assert.ok(edit);
        const read = calls.slice(0,calls.indexOf(edit)).find(call=>call.name==='read_file' &&
          path.resolve(repo,JSON.parse(call.arguments).path)===path.join(repo,'tools/ports.ts'));
        assert.ok(read && repair.requests.find(row=>row.calls.includes(edit)).tools.some(t=>t.id===read.id && t.result.includes('"8080"')));
        const runs = calls.filter(call=>['run_command','rerun_command'].includes(call.name));
        assert.equal(runs.length,1);
        const result = repair.requests.at(-1).tools.find(t=>t.id===runs[0].id);
        assert.match(result.result,/pnpm run typecheck · 退出 0/);
        assert.match(repair.answer,/通过|成功|退出.{0,3}0|没有.*错误/);
        repair.pids = await starts(s.counter);
        assert.equal(repair.pids.length,2);
        repair.approvals = await page.evaluate(()=>window.cards.splice(0));
        assert.deepEqual(repair.approvals.map(a=>a.kind),['patch','command']);
      } catch (error) {
        repair.failure = error.message;
        repair.requests ??= await takeRequests();
        repair.approvals ??= await page.evaluate(()=>window.cards);
        await screenshot('repair-observed');
      }
      await writeFile(path.join(output,'observations.json'),JSON.stringify(reports,null,2)+'\n');
      console.log(JSON.stringify({answer:repair.answer,changedFiles:repair.changedFiles,pids:repair.pids,failure:repair.failure,
        calls:repair.requests.flatMap(r=>r.calls)}));
    }
    if (await chat.isVisible()) await chat.locator('.dialog-close').click();
    await chat.waitFor({state:'hidden'});
  }
  assert.ok(reports.every(r=>!r.failure),'盲测有未通过项，见 observations.json');
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
}
