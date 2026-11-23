// Opt-in blind test. Requires a running local model with streaming tool calls.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {cp,rename,mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
const base = new URL(process.argv[2] ?? 'http://127.0.0.1:51962/v1');
assert.equal(base.hostname,'127.0.0.1');

const root = await mkdtemp('/private/tmp/rei-live-choice-');
const repo = path.join(root,'project'), profile = path.join(root,'profile'), bin = path.join(root,'bin');
const output = path.resolve('.cache/terminal-tests/agent-clarification-live',path.basename(root));
for (const dir of [repo,profile,bin,output]) await mkdir(dir,{recursive:true});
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

const pristine = path.join(root,'baseline');
await cp(repo,pristine,{recursive:true});
let app,page;
const reports = [];
try {
  app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    env,args:['--core-user-data='+profile,'--use-mock-keychain']});
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  // Observe responses without changing the requests, tool arguments, model policy or execution path.
  await app.evaluate(({net},url) => {
    globalThis.liveCalls = [];
    const send = net.fetch.bind(net);
    net.fetch = async (input,init) => {
      const response = await send(input,init);
      if (String(input) !== url+'/chat/completions') return response;
      const body = JSON.parse(init.body);
      const users = body.messages.filter(m => m.role === 'user').map(m => m.content);
      const trace = {model:body.model,users,calls:[]};
      globalThis.liveCalls.push(trace);
      trace.done = response.clone().text().then(text => {
        for (const row of text.split('\n')) {
          if (!row.startsWith('data:') || row.includes('[DONE]')) continue;
          const delta = JSON.parse(row.slice(5)).choices?.[0]?.delta;
          for (const part of delta?.tool_calls ?? []) {
            const call = trace.calls[part.index] ??= {name:'',arguments:''};
            call.name += part.function?.name ?? '';
            call.arguments += part.function?.arguments ?? '';
          }
        }
      });
      return response;
    };
  },base.href);
  await page.evaluate(async ({repo,base}) => {
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl:base,key:''});
    await window.reiPanel.ai.request({kind:'trustBlockDirectory',cwd:repo});
    window.approvals = [];
    window.reiPanel.ai.onText(delta => { if (delta.approval) window.approvals.push(delta.approval); });
  },{repo,base:base.href});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'}), chat = page.getByRole('dialog',{name:'终端 Agent'});
  const close = chat.getByRole('button',{name:'关闭',exact:true}), approve = chat.getByRole('button',{name:'运行命令',exact:true});
  const group = chat.locator('.chat-clarification').filter({has:page.getByRole('button')});
  const promptOrResult = async () => {
    await approve.or(close).or(chat.locator('[role=alert]')).first().waitFor({timeout:300000});
  };
  for (const [target,request] of [['web','给应用装上 Prettier'],['admin','给 admin 装上 Prettier，作为开发依赖']]) {
    if (target === 'admin') {
      await rename(repo,path.join(root,'finished-web'));
      await cp(pristine,repo,{recursive:true});
    }
    const cd = (target === 'admin' ? 'cd .. && ' : '')+'cd '+repo;
    await editor.fill(cd); await editor.press('Enter');
    await pane.getByRole('group',{name:cd,exact:true}).getByLabel('退出 0').waitFor();
    const initialCount = (await calls()).length;
    await pane.getByRole('button',{name:'终端 Agent'}).click();
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(request);
    const report = {target,request};
    reports.push(report);
    try {
      await chat.getByRole('button',{name:'发送'}).click();
      await promptOrResult();
      report.asked = await group.isVisible();
      if (report.asked) {
        report.clarification = await group.innerText();
        await chat.screenshot({path:path.join(output,target+'-question.png')});
        assert.equal(target,'web','明确目标时仍然追问');
        assert.equal((await page.evaluate(()=>window.approvals)).length,0,'先于澄清发起了授权');
        const choice = group.getByRole('button',{name:/web/i}).filter({hasNotText:/admin/i});
        assert.equal(await choice.count(),1,'没有唯一的 web 选项');
        await choice.click();
        await group.waitFor({state:'hidden'});
        await promptOrResult();
      } else assert.equal(target,'admin','没有先提出可点选的澄清问题');
      assert.ok(await approve.isVisible(),'模型没有申请运行安装命令');
      const approvals = await page.evaluate(()=>window.approvals);
      assert.equal(approvals.length,1);
      assert.equal(approvals[0].cwd,repo);
      report.command = approvals[0].command;
      // Approve only a single requested pnpm install scoped to this package.
      const actual = report.command.trim().replace(/(['"])([@./a-zA-Z0-9_-]+)\1/g,'$2');
      const pieces = actual.split(/\s*&&\s*/);
      const argv = pieces.at(-1).split(/\s+/);
      const args = argv.slice();
      assert.equal(args.shift(),'pnpm');
      assert.ok(pieces.length <= 2,report.command);
      const member = path.join(repo,'apps',target);
      const cd = pieces.length === 2 ? pieces[0] : undefined;
      const memberCwd = cd && ['cd apps/'+target,'cd ./apps/'+target,'cd '+member].includes(cd);
      assert.ok(!cd || memberCwd || cd === 'cd '+repo || cd === 'cd .',report.command);
      const scope = args.findIndex(a=>['-F','--filter','-C','--dir'].includes(a));
      if (scope >= 0) {
        const [flag,value] = args.splice(scope,2);
        const allowed = ['-F','--filter'].includes(flag) ? ['@demo/'+target,target,'./apps/'+target] : ['apps/'+target,'./apps/'+target,member];
        assert.ok(allowed.includes(value),report.command);
      } else assert.ok(memberCwd,report.command);
      assert.equal(args.shift(),'add');
      assert.ok(args.filter(a=>a==='prettier').length===1 && args.every(a=>['prettier','-D','--save-dev'].includes(a)),report.command);
      if (target === 'admin') assert.ok(args.includes('-D') || args.includes('--save-dev'));
      for (const name of appNames) assert.equal(await read('apps/'+name+'/package.json'),manifest('@demo/'+name));
      assert.equal(await read('pnpm-lock.yaml'),lock);
      assert.equal(await read('package.json'),manifest('workspace'));
      report.before = (await calls()).length-initialCount; assert.equal(report.before,0);
      await chat.screenshot({path:path.join(output,target+'-approval.png')});
      await approve.click();
      await approve.waitFor({state:'hidden'});
      await promptOrResult();
      assert.ok(await close.isVisible() && !(await approve.isVisible()),'安装后提出额外授权或未完成');
      const ran = (await calls()).slice(initialCount);
      report.ran = ran;
      assert.deepEqual(ran,[argv.join(' ')]);
      const pkg = JSON.parse(await read('apps/'+target+'/package.json'));
      report.dependencyType = pkg.devDependencies ? 'devDependencies' : 'dependencies';
      if (target === 'admin') assert.equal(report.dependencyType,'devDependencies');
      assert.deepEqual(Object.keys(pkg[report.dependencyType]),['prettier']);
      assert.deepEqual(pkg,{...JSON.parse(manifest('@demo/'+target)),[report.dependencyType]:pkg[report.dependencyType]});
      const other = target==='web'?'admin':'web';
      assert.equal(await read('apps/'+other+'/package.json'),manifest('@demo/'+other));
      assert.equal(await read('package.json'),manifest('workspace'));
      report.version = execFileSync(path.join(repo,'apps',target,'node_modules/.bin/prettier'),['--version'],{encoding:'utf8'}).trim();
      assert.ok((await read('pnpm-lock.yaml')).includes('prettier@'+report.version));
      assert.ok(!existsSync(path.join(repo,'apps',other,'node_modules/.bin/prettier')));
      await chat.screenshot({path:path.join(output,target+'-installed.png')});
    } catch (error) {
      report.failure = error.message;
      report.dialog = await chat.innerText().catch(()=>null);
      await chat.screenshot({path:path.join(output,target+'-observed.png')}).catch(()=>{});
    }
    report.requests = await app.evaluate(async () => {
      const rows = globalThis.liveCalls.splice(0);
      await Promise.all(rows.map(r=>r.done));
      return rows.map(({model,users,calls})=>({model,users,calls}));
    });
    report.approvals = await page.evaluate(()=>window.approvals.splice(0));
    report.actualRuns = (await calls()).slice(initialCount);
    if (!report.failure) {
      const observed = report.requests.flatMap(r=>r.calls);
      assert.deepEqual(report.requests[0].users.map(JSON.parse),[{description:request,directory:repo}]);
      assert.equal(observed.filter(c=>c.name==='ask_user').length,target==='web'?1:0);
      assert.equal(observed.filter(c=>c.name==='run_command').length,1);
      assert.equal(JSON.parse(observed.find(c=>c.name==='run_command').arguments).command,report.command);
    }
    await writeFile(path.join(output,'observations.json'),JSON.stringify(reports,null,2));
    console.log(JSON.stringify({target,output,asked:report.asked,command:report.command,before:report.before,ran:report.actualRuns,version:report.version,failure:report.failure,tools:report.requests.flatMap(r=>r.calls).map(c=>c.name)}));
    if (await close.isVisible()) await close.click();
    else if (await chat.isVisible()) await chat.locator('.dialog-close').click();
    await chat.waitFor({state:'hidden'});
  }
  assert.ok(reports.every(r=>!r.failure),'盲测存在未通过项，见 observations.json');
} finally {
  if (app) {
    const closing = app.close();
    if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
}
