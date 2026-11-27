import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {prepareToolHost,checkToolDrawer} from './terminal-agent-tools-scenario.mjs';
import {prepareSearchRepo,checkRemoteSearch} from './terminal-ssh-search-scenario.mjs';
import {prepareDraftRepo,checkRemoteDraft} from './terminal-ssh-draft-scenario.mjs';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:51962/v1');
assert.equal(base.hostname,'127.0.0.1');
const root=await mkdtemp('/private/tmp/rei-ssh-live-');
const cwd=path.join(root,'project'), profile=path.join(root,'profile'), config=path.join(root,'ssh_config');
const repair = process.argv.includes('--repair');
const pm2Actions=process.argv.includes('--pm2-actions');
const pm2=pm2Actions || process.argv.includes('--pm2');
const backgroundTasks=process.argv.includes('--background-tasks');
const toolbar=process.argv.includes('--toolbar');
const tunnels=process.argv.includes('--tunnels');
const projectLogChat=process.argv.includes('--compose-project-log-chat');
const projectLogs=projectLogChat || process.argv.includes('--compose-project-logs');
const composeReadiness=process.argv.includes('--compose-readiness');
const composeImpact=composeReadiness || process.argv.includes('--compose-apply-preview');
const composeProjects=composeImpact || projectLogs || process.argv.includes('--compose-projects');
const composeMultiple=process.argv.includes('--compose-multifile');
const composeMounts=process.argv.includes('--compose-mounts');
const dockerWorkspace=process.argv.includes('--container-workspace');
const ruleSources=process.argv.includes('--rule-sources');
const drafting=process.argv.includes('--draft');
const toolDrawer=process.argv.includes('--tools');
const catalog=process.argv.includes('--catalog');
const programInput=process.argv.includes('--program-input');
const historyLive=process.argv.includes('--runtime-history-live');
const hostObservation=process.argv.includes('--host-observation-live');
const developmentTools=process.argv.includes('--development-tools-live');
const liveWizard=process.argv.includes('--interactive-live');
const interactive=liveWizard || process.argv.includes('--interactive');
const liveJobs=process.argv.includes('--pane-jobs-live');
const paneJobs=liveJobs || process.argv.includes('--pane-jobs');
const paneAgent=paneJobs || process.argv.includes('--pane-agent');
const operations=process.argv.includes('--operations');
const performanceTest=process.argv.includes('--performance');
const astFallback=process.argv.includes('--ast-fallback');
const searching=toolDrawer || process.argv.includes('--search');
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/macos-terminal',composeReadiness ? 'compose-readiness' : composeImpact ? 'compose-apply-preview' : projectLogChat ? 'compose-project-log-chat' : projectLogs ? 'compose-project-logs' : composeProjects ? 'compose-projects' : composeMultiple ? 'compose-multifile' : composeMounts ? 'compose-mounts' : pm2Actions ? 'pm2-actions' : pm2 ? 'terminal-pm2' : toolbar ? 'terminal-toolbar' : backgroundTasks ? 'background-tasks' : tunnels ? 'ssh-tunnels' : dockerWorkspace ? 'container-shell-tabs' : historyLive ? 'runtime-history-live' : hostObservation ? 'host-observation-live' : developmentTools ? 'development-tools-live' : liveWizard ? path.join('ssh-interactive-live',path.basename(root)) : interactive ? 'ssh-interactive' : paneJobs ? 'pane-jobs' : paneAgent ? 'pane-agent' : operations ? 'ssh-operations' : performanceTest ? 'performance' : programInput ? 'program-input' : astFallback ? 'ast-grep-install' : catalog ? 'agent-tool-catalog' : toolDrawer ? 'agent-tools' : searching ? 'ssh-search' : drafting ? 'ssh-draft' : ruleSources ? 'ssh-rules' : repair ? 'ssh-repair' : 'ssh');
const tag=randomUUID().slice(0,8), local='LOCAL_SOURCE_'+tag, remote='REMOTE_SOURCE_'+tag;
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
let container,app,page;
const button=name=>page.getByRole('button',{name,exact:true});
async function accept() {
  await mkdir(path.join(cwd,'src'),{recursive:true}); await mkdir(shots,{recursive:true});
  await writeFile(path.join(root,'.zshrc'),"PROMPT='local %~ %# '\n");
  await writeFile(path.join(cwd,'src/app.c'),'// '+local+'\nint main(void) { return 0; }\n');
  await writeFile(path.join(cwd,'only-local.txt'),'local');
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(root,'key')]);
  container=docker('run','--rm','-d','-p','127.0.0.1::22',(pm2 || drafting || interactive || developmentTools || hostObservation) ? 'reipanel-ssh-draft-smoke:local' : 'reipanel-ssh-smoke:local',
    ...(composeMultiple || composeProjects ? ['sh','-ec','ssh-keygen -A && exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=no -o AllowTcpForwarding=remote -o PermitListen=127.0.0.1:23750'] : tunnels ? ['sh','-ec','ssh-keygen -A && exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=no -o AllowTcpForwarding=local -o PermitOpen=127.0.0.1:22'] : []));
  const port=Number(docker('port',container,'22/tcp').split(':').at(-1));
  const put=(file,contents) => execFileSync('docker',['exec','-i',container,'sh','-c','cat > "$1"','--',file],{input:contents});
  const hostKey=docker('exec',container,'sh','-ec','for i in $(seq 1 50); do test -s /etc/ssh/ssh_host_ed25519_key.pub && break; sleep 0.1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  await writeFile(path.join(root,'known_hosts'),'[127.0.0.1]:'+port+' '+hostKey+'\n');
  await writeFile(config,'Host fixture\n HostName 127.0.0.1\n User tester\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  docker('exec',container,'mkdir','-p',cwd+'/src');
  put('/home/tester/.ssh/authorized_keys',await readFile(path.join(root,'key.pub')));
  put('/home/tester/.zshrc',"autoload -Uz compinit; compinit -D\nPROMPT='ssh %~ %# '\n");
  put(cwd+'/src/app.c','// '+remote+'\nint main(void) {\n  return MISSING_SSH_PORT;\n}\n');
  put(cwd+'/AGENTS.md','SSH_RULE_'+tag); put(cwd+'/only-remote.txt','remote');
  const localGlobal=path.join(root,'personal-rules');
  if (ruleSources || drafting) {
    await mkdir(localGlobal);
    await writeFile(path.join(localGlobal,'AGENTS.md'),'MAC_PREFERENCES_'+tag);
    await writeFile(path.join(cwd,'AGENTS.md'),'LOCAL_PROJECT_'+tag);
    docker('exec',container,'mkdir','-p','/home/tester/.codex',root+'/.git');
    put('/home/tester/.codex/AGENTS.md','SSH_PREFERENCES_'+tag);
    put(root+'/AGENTS.md','SSH_REPO_'+tag);
  }
  const remoteExec=(...args)=>docker('exec',container,...args);
  if(pm2) await (await import('./terminal-pm2-scenario.mjs')).preparePm2({root,container,put,docker,remoteExec});
  if (catalog) await (await import('./terminal-tool-catalog-scenario.mjs')).prepareCatalog({cwd,put,remoteExec,docker,container});
  const toolPassword=toolDrawer && prepareToolHost({remoteExec,put});
  const searchFixture=searching && await prepareSearchRepo({cwd,put,remoteExec,local,remote});
  if (drafting) await prepareDraftRepo({cwd,put,remoteExec,local,remote});
  const build='cc -fsyntax-only -fno-diagnostics-show-caret src/app.c';
  if (repair) {
    put('/usr/local/bin/cc','#!/bin/sh\necho build >> "$HOME/compile-count"\nexec /usr/bin/cc "$@"\n');
    put(cwd+'/src/app.c','// '+remote+'; return the configured SSH_PORT.\nstatic const int SSH_PORT = 22; int main(void) {\n  return MISSING_SSH_PORT;\n}\n');
    docker('exec',container,'chmod','755','/usr/local/bin/cc');
    docker('exec',container,'chown','-R','tester:tester',cwd);
  }
  docker('exec',container,'chmod','700','/home/tester/.ssh');
  const launch=()=>_electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root,CODEX_HOME:ruleSources || drafting ? localGlobal : root,PI_CODING_AGENT_DIR:ruleSources || drafting ? localGlobal : root}});
  app=await launch();
  await permitFixtureSshFiles(app,[config]);
  page=await app.firstWindow(); page.setDefaultTimeout(18000); await page.emulateMedia({reducedMotion:'reduce'});
  await app.evaluate(({net})=>{
    const fetch=net.fetch.bind(net); globalThis.sshRequests=[];
    net.fetch=(url,init)=>{
      if (String(url).endsWith('/chat/completions')) globalThis.sshRequests.push(JSON.parse(init.body));
      return fetch(url,init);
    };
  });
  await page.evaluate(async ({url,cwd})=>{
    await window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:''});
    await window.reiPanel.ai.request({kind:'trustBlockDirectory',cwd});
  },{url:base.href,cwd});
  await button('终端').click();
  if (!(await page.getByRole('tab').count())) await button('新建终端').first().click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  const editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const run=async (command,status) => {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 '+status).waitFor();
  };
  await run('cd '+cwd,0);
  if (toolDrawer) await checkToolDrawer({page,editor,shots});
  const localTab=page.getByRole('tab',{selected:true}); const localId=await localTab.getAttribute('id');
  if (ruleSources) {
    await button('终端工具').click();
    const picker=page.getByRole('dialog',{name:'终端工具'});
    await picker.getByRole('button',{name:'固定SSH 主机',exact:true}).click();
    await page.keyboard.press('Escape');
    await page.locator('.terminal-tools').screenshot({path:path.join(shots,'toolbar.png')});
  }
  await openTerminalTool(page,'SSH 主机'); await button('新增连接').click();
  await page.getByRole('radio',{name:'SSH 配置'}).check();
  await page.getByLabel('主机地址或 SSH 别名').fill('tester@fixture'); await page.getByLabel('端口',{exact:true}).fill(String(port));
  await page.getByLabel('配置文件路径',{exact:true}).fill(config); await button('保存连接').click();
  if (!composeProjects && !composeMultiple && !composeMounts && !pm2 && !toolbar && !backgroundTasks && !tunnels && !dockerWorkspace && !repair && !ruleSources && !drafting && !searching && !catalog && !astFallback && !programInput && !performanceTest && !operations && !paneAgent && !interactive && !developmentTools && !hostObservation && !historyLive) await page.getByRole('dialog',{name:'SSH 主机'}).screenshot({path:path.join(shots,'hosts.png')});
  await button('连接 tester@fixture:'+port).click();
  if (drafting) {
    await checkRemoteDraft({page,app,pane,editor,remoteExec,tag,cwd,local,remote,shots,port});
    return;
  }
  await run('cd '+cwd,0);
  if (toolbar) {
    const {checkToolbar,checkReopenedToolbar}=await import('./terminal-toolbar-scenario.mjs');
    await checkToolbar({app,page,editor,shots,localId});
    const closing=app.close();await button('停止并退出').click();await closing;
    app=await launch();page=await app.firstWindow();await button('终端').click();
    await checkReopenedToolbar(page);
    return;
  }
  if(pm2) {
    await (await import('./terminal-pm2-scenario.mjs')).verifyPm2({page,editor,root,container,shots,localId,docker,remoteExec,put,pm2Actions});
    return;
  }
  if (backgroundTasks) {
    await (await import('./terminal-background-scenario.mjs')).checkBackground({page,editor,shots,localId,remoteExec,cwd});
    return;
  }
  if (tunnels) {
    await (await import('./terminal-tunnels-scenario.mjs')).checkTunnels({page,editor,shots});
    return;
  }
  if (composeImpact) {
    await (await import('./terminal-compose-apply-preview-scenario.mjs')).verify({composeReadiness,page,root,cwd,port,config,container,docker,put,remoteExec,shots,tag});
    return;
  }
  if (composeProjects) {
    await (await import('./terminal-compose-projects-ssh-scenario.mjs')).verify({projectLogs,projectLogChat,app,baseUrl:base.href,page,editor,run,root,port,config,tag,container,docker,put,remoteExec,shots});
    return;
  }
  if (composeMultiple) {
    await (await import('./terminal-compose-multifile-ssh-scenario.mjs')).verify({page,cwd,root,port,config,tag,container,docker,put,remoteExec,shots});
    return;
  }
  if (composeMounts) {
    await (await import('./terminal-compose-mounts-ssh-scenario.mjs')).verify({page,put,remoteExec,cwd,port,shots});
    return;
  }
  if (dockerWorkspace) {
    await (await import('./terminal-docker-ssh-scenario.mjs')).checkRemoteDocker({page,editor,put,remoteExec,shots});
    return;
  }
  if (historyLive) {
    await (await import('./terminal-runtime-history-live.mjs')).verifyHistory({app,page,pane,run,cwd,localId,shots,port});
    return;
  }
  if (hostObservation) {
    await (await import('./terminal-host-observation-live.mjs')).checkObservations({app,page,pane,run,cwd,localId,remoteExec,docker,container,shots,port});
    return;
  }
  if (developmentTools) {
    await (await import('./terminal-development-tools-live.mjs')).checkDevelopmentTools({app,page,cwd,remoteExec,put,shots,port});
    return;
  }
  if (liveWizard) {
    await (await import('./terminal-ssh-wizard-live.mjs')).checkWizardLive({app,page,cwd,remoteExec,put,shots,port,docker,container});
    return;
  }
  if (interactive) {
    await (await import('./terminal-ssh-interactive-scenario.mjs')).checkSshWizard({page,put,remoteExec,cwd,shots,port});
    return;
  }
  if (liveJobs) {
    await run('sleep 300 & echo $! > ~/job.pid',0);
    const pid=remoteExec('cat','/home/tester/job.pid');
    await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
    const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
    const model=process.env.REI_TEST_MODEL;
    if (model) {
      const input=chat.getByRole('combobox',{name:'模型',exact:true});
      await input.fill(model); await input.press('Enter');
    }
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('怎么查看这个 SSH 窗格的后台作业？先告诉我命令。');
    await chat.getByRole('button',{name:'发送'}).click();
    await page.getByRole('dialog',{name:'信任此 SSH 目录？'}).getByRole('button',{name:'信任并继续'}).click();
    const follow=chat.getByRole('textbox',{name:'追问'});
    await follow.waitFor({timeout:180000});
    assert.equal(await chat.getByRole('alert').allTextContents().then(errors=>errors.join(' ')),'');
    const first=await app.evaluate(()=>globalThis.sshRequests.length);
    await follow.fill('你直接运行查看一下'); await follow.press('Enter');
    await follow.waitFor({state:'hidden'});
    await follow.waitFor({timeout:180000});
    const answer=await chat.locator('.chat-answer').last().innerText();
    const requests=await app.evaluate(start=>globalThis.sshRequests.slice(start),first);
    const last=requests.at(-1);
    const tools=last.messages.flatMap(m=>(m.tool_calls ?? []).map(c=>c.function.name));
    assert.ok(tools.includes('list_pane_jobs'),JSON.stringify({tools,answer}));
    const output=last.messages.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
    assert.ok(output.includes(pid) && output.includes('sleep 300') && answer.includes(pid),answer);
    console.log(JSON.stringify({model:last.model,tools,pid,answer}));
    await chat.getByText('原窗格 · jobs -l',{exact:true}).last().click();
    const entry=chat.locator('.chat-command-result[open] pre').last();
    assert.ok((await entry.innerText()).includes(pid));
    await entry.scrollIntoViewIfNeeded();
    await chat.screenshot({path:path.join(shots,'ssh-jobs-live.png')});
    return;
  }
  if (paneAgent) {
    await (await import('./terminal-pane-agent-scenario.mjs')).checkPaneAgent({page,app,pane,editor,cwd,localId,remoteExec,shots,port,paneJobs});
    return;
  }
  if (operations) {
    await (await import('./terminal-ssh-operations-scenario.mjs')).checkOperations({page,app,button,pane,editor,run,container,docker,remoteExec,root,cwd,shots,localId});
    return;
  }
  if (performanceTest) {
    const target='tester@fixture:'+port;
    const section=page.getByRole('region',{name:'系统性能'});
    const remoteId=await pane.getAttribute('id');
    await editor.fill('git diff --');
    await openTerminalTool(page,'系统性能');await section.getByText(target,{exact:true}).waitFor();
    await section.getByLabel('性能刷新间隔').selectOption('2');
    await section.getByText(/KiB\/s|MiB\/s|\bB\/s/).first().waitFor();
    const sample=await page.evaluate(p=>window.reiPanel.terminal.performanceSample(2,p),remoteId.slice(5));
    assert.ok(sample.cpu!==null && sample.cpu>=0 && sample.cpu<=100);
    assert.ok(sample.network && sample.network.up>=0 && sample.network.down>=0);
    assert.equal(sample.memory.total,Number(remoteExec('awk','/^MemTotal:/ {print $2}','/proc/meminfo'))*1024);
    assert.equal(sample.disk.total,Number(remoteExec('df','-kP','/').split('\n').at(-1).split(/\s+/)[1])*1024);
    await page.screenshot({path:path.join(shots,'ssh.png')});
    await page.locator('[id="'+localId+'"]').click();
    await section.getByText('本机 Mac',{exact:true}).waitFor();
    await section.getByText(/GiB/).first().waitFor();
    const mac=await page.evaluate(()=>window.reiPanel.terminal.performanceSample(2));
    assert.notEqual(sample.disk.total,mac.disk.total);
    await page.getByRole('tab',{name:new RegExp('fixture')}).click();
    assert.equal(await editor.inputValue(),'git diff --');
    await section.getByText(target,{exact:true}).waitFor();
    await openTerminalTool(page,'系统性能');
    await openTerminalTool(page,'SSH 主机');await button('连接 '+target).click();
    await run('pwd',0);
    const secondId=(await pane.getAttribute('id')).slice(5);
    assert.notEqual(secondId,remoteId.slice(5));
    await app.evaluate(()=>{
      const proto=process.getBuiltinModule('child_process').ChildProcess.prototype,spawn=proto.spawn;
      globalThis.remoteProbeCount=0;
      proto.spawn=function(options) {
        if (options.file==='/usr/bin/ssh' && options.args.some(arg=>arg.includes('/proc/net/dev'))) globalThis.remoteProbeCount++;
        return spawn.call(this,options);
      };
    });
    // Expire the last visible sample, then read from both live SSH sessions concurrently.
    await new Promise(resolve=>setTimeout(resolve,2100));
    const pair=await page.evaluate(ids=>Promise.all(ids.map(id=>window.reiPanel.terminal.performanceSample(2,id))),[remoteId.slice(5),secondId]);
    assert.deepEqual(pair[0],pair[1]);
    assert.equal(await app.evaluate(()=>globalThis.remoteProbeCount),1);
    console.log(JSON.stringify({remote:sample,macDiskTotal:mac.disk.total,sourceSwitched:true,draftPreserved:true,twoSshSessionsProbeCount:1}));
    return;
  }
  if (programInput) {
    put(cwd+'/select.sh', "printf '1) Web\\n2) Admin\\n请选择应用：'; read -r app\nprintf '继续？ [y/N] '; read -r agree\nprintf '项目名称：'; read -r name\nprintf '%s\\n' \"$app\" \"$agree\" \"$name\" > /home/tester/answers\n");
    await editor.fill('sh select.sh');await editor.press('Enter');
    const panel=pane.getByRole('group',{name:'交互式输入',exact:true});
    await panel.getByRole('option',{name:'Admin'}).click();
    await panel.getByRole('option',{name:'是',exact:true}).click();
    const name=panel.getByRole('textbox',{name:'项目名称：'});
    await name.fill('远端应用');
    await page.screenshot({path:path.join(shots,'ssh.png')});
    await name.press('Enter');await editor.waitFor();
    assert.equal(remoteExec('cat','/home/tester/answers'),'2\ny\n远端应用');
    assert.equal(await app.evaluate(()=>globalThis.sshRequests.length),0);
    console.log('SSH foreground script received the mouse selection, yes and edited name; zero model requests.');
    return;
  }
  if (astFallback) {
    await (await import('./terminal-tool-catalog-scenario.mjs')).checkAstFallback({page,pane,cwd,shots,docker,container});
    return;
  }
  if (catalog) {
    await (await import('./terminal-tool-catalog-scenario.mjs')).checkCatalog({page,app,pane,cwd,shots,localId,container,docker,base});
    return;
  }
  if (searching) {
    if (toolDrawer) {
      await checkToolDrawer({page,editor,shots,host:'tester@fixture:'+port,password:toolPassword});
      assert.equal(remoteExec('sh','-c','command -v rg && ! command -v git'),'/usr/bin/rg');
    }
    await checkRemoteSearch({page,app,pane,editor,run,remoteExec,cwd,local,remote,shots,port,fixture:searchFixture});
    return;
  }
  await editor.fill('cat only-'); await editor.press('Tab');
  await page.waitForFunction(()=>document.querySelector('.terminal-pane[data-focused=true] textarea[aria-label="命令编辑器"]')?.value.trim()==='cat only-remote.txt');
  await run('print REMOTE_HISTORY_'+tag,0);
  await editor.press('Control+r');
  await pane.getByRole('textbox',{name:'搜索命令历史'}).fill('REMOTE_HISTORY_'+tag);
  await pane.getByRole('option',{name:new RegExp('REMOTE_HISTORY_'+tag)}).waitFor();
  if (!backgroundTasks && !tunnels && !dockerWorkspace && !repair && !ruleSources) await page.screenshot({path:path.join(shots,'remote-history.png'),animations:'disabled'});
  await page.keyboard.press('Escape');
  await run(build,1); await run('cd /tmp',0);
  const remoteTab=page.getByRole('tab',{selected:true}), remoteId=await remoteTab.getAttribute('id');
  await page.locator('#'+localId).click();
  const draft='printf LOCAL_DRAFT_'+tag; await editor.fill(draft); await editor.press('ArrowLeft');
  await page.locator('#'+remoteId).click();
  await editor.press('Meta+ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
  await page.getByRole('menuitem',{name:'问这个命令块'}).click();
  const dialog=page.getByRole('dialog',{name:'问这个命令块'}), trust=page.getByRole('dialog',{name:'信任此 SSH 目录？'});
  const selector=dialog.getByRole('group',{name:'全局规则来源'});
  if (ruleSources) {
    assert.ok(await selector.getByLabel('SSH 主机').isChecked());
    await selector.getByLabel('我的 Mac').check();
    await dialog.screenshot({path:path.join(shots,'chat.png'),animations:'disabled'});
  }
  await dialog.getByRole('textbox',{name:'问题'}).fill('为什么失败');
  await dialog.getByRole('button',{name:'发送',exact:true}).click();
  await trust.waitFor(); assert.ok((await trust.innerText()).includes('tester@fixture:'+port+' · '+cwd));
  assert.equal(await app.evaluate(()=>globalThis.sshRequests.length),0);
  await trust.locator('summary').click();
  if (!backgroundTasks && !tunnels && !dockerWorkspace && !repair && !ruleSources) await page.screenshot({path:path.join(shots,'trust.png'),animations:'disabled'});
  if (ruleSources) {
    const shown=await trust.innerText();
    assert.ok(shown.includes('我的 Mac · '+localGlobal+'/AGENTS.md') && shown.includes('远端 · '+cwd+'/AGENTS.md'));
    assert.ok(!shown.includes('/home/tester/.codex/AGENTS.md'));
    await trust.screenshot({path:path.join(shots,'trust.png'),animations:'disabled'});
  }
  await trust.getByRole('button',{name:'信任并继续'}).click();
  const follow = dialog.getByRole('textbox',{name:/^(追问|你的回答)$/});
  await follow.waitFor({timeout:180000});
  const answer=await dialog.locator('.block-ai-response').innerText();
  const requests=await app.evaluate(()=>globalThis.sshRequests);
  const messages=requests.at(-1).messages;
  const read=messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]).some(c=>c.function.name==='read_file' && JSON.parse(c.function.arguments).path.includes('src/app.c'));
  assert.ok(read); assert.ok(messages.some(m=>m.role==='tool' && JSON.stringify(m).includes(remote)));
  assert.ok(JSON.stringify(messages).includes('SSH_RULE_'+tag));
  assert.ok(!JSON.stringify(requests).includes(local) && !JSON.stringify(requests).includes(draft));
  assert.match(answer,/src\/app\.c/); assert.match(answer,/MISSING_SSH_PORT/); assert.match(answer,/[:：]3|第\s*3\s*行/); assert.match(answer,/未[被曾]?声明|未定义|没有.*声明|未.*定义|undeclared/i);
  if (!backgroundTasks && !tunnels && !dockerWorkspace && !repair && !ruleSources) await dialog.locator('.block-ai-response').evaluate(el=>{ el.scrollTop=0; });
  if (!backgroundTasks && !tunnels && !dockerWorkspace && !repair && !ruleSources) await page.screenshot({path:path.join(shots,'answer.png'),animations:'disabled'});
  let ruleEvidence;
  if (ruleSources) {
    function markers(body) {
      const system=body.messages.filter(m=>m.role==='system').map(m=>m.content).join(' ');
      return ['MAC_PREFERENCES','SSH_PREFERENCES','LOCAL_PROJECT','SSH_REPO','SSH_RULE'].filter(name=>system.includes(name+'_'+tag));
    }
    const mac=['MAC_PREFERENCES','SSH_REPO','SSH_RULE'], ssh=['SSH_PREFERENCES','SSH_REPO','SSH_RULE'];
    for (const body of requests) assert.deepEqual(markers(body),mac);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await editor.press('Meta+ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    await page.getByRole('menuitem',{name:'问这个命令块'}).click();
    await dialog.locator('.block-ai-settings summary').click();
    assert.ok(await selector.getByLabel('我的 Mac').isChecked());
    await selector.getByLabel('SSH 主机').check();
    await follow.fill('请用一句话概括刚才的编译错误。'); await follow.press('Enter');
    await page.waitForFunction(()=>!document.querySelector('textarea[aria-label="追问"]'));
    await follow.waitFor({timeout:180000});
    const next=await app.evaluate(()=>globalThis.sshRequests);
    assert.ok(next.length>requests.length);
    for (const body of next.slice(requests.length)) assert.deepEqual(markers(body),ssh);
    ruleEvidence={
      mac:{requests:requests.length,systemRuleMarkers:markers(requests[0])},
      remote:{requests:next.length-requests.length,systemRuleMarkers:markers(next.at(-1))},
      requestsBeforeTrust:0,retainedOnReopen:true
    };
  }
  let repairEvidence;
  if (repair) {
    const state = async () => {
      const source = cwd+'/src/app.c';
      const sha = content => createHash('sha256').update(content).digest('hex');
      return {local:sha(await readFile(source)),remote:docker('exec',container,'sha256sum',source).split(' ')[0],
        builds:Number(docker('exec',container,'sh','-c','wc -l < /home/tester/compile-count','--').trim() || '0')};
    };
    // Count the actual compiler entry point invoked as the SSH user.
    const before = await state();
    assert.notEqual(before.remote,before.local);
    assert.equal(before.builds,1);
    const send = async text => { await follow.fill(text); await follow.press('Enter'); };
    const card = dialog.getByRole('region',{name:'修复授权'});
    const checkLocation = async () => {
      assert.equal(await card.locator('.repair-location').innerText(),'SSH tester@fixture:'+port+' · '+cwd);
    };
    const patch = card.getByRole('button',{name:'应用补丁'});
    await send('修一下');
    await patch.waitFor({timeout:180000});
    await checkLocation();
    assert.equal(await card.locator('.repair-patch strong').innerText(),'src/app.c');
    assert.deepEqual(await state(),before);
    await card.getByRole('button',{name:'拒绝',exact:true}).click();
    await follow.waitFor({timeout:180000});
    const rejectionText=(await dialog.locator('.chat-answer').last().innerText()).trim();
    assert.equal(rejectionText,'已拒绝补丁，文件未修改。');
    const rejected=await state();
    assert.deepEqual(rejected,before);
    await send('现在可以修了，按刚才的方案继续。');
    await patch.waitFor({timeout:180000});
    await checkLocation();
    const diff=await card.getByLabel('补丁差异').innerText();
    assert.equal(await card.locator('.repair-patch strong').innerText(),'src/app.c');
    assert.match(diff,/^[-+].+/m);
    assert.deepEqual(await state(),before);
    await page.screenshot({path:path.join(shots,'patch.png'),animations:'disabled'});
    await patch.click();
    const runCommand = card.getByRole('button',{name:'运行命令',exact:true});
    await runCommand.waitFor({timeout:180000});
    await checkLocation();
    assert.equal(await card.locator('code').innerText(),build);
    const patched=await state();
    assert.equal(patched.local,before.local); assert.notEqual(patched.remote,before.remote); assert.equal(patched.builds,1);
    await page.screenshot({path:path.join(shots,'rerun.png'),animations:'disabled'});
    await runCommand.click();
    await follow.waitFor({timeout:180000});
    const verified=await state();
    assert.deepEqual(verified,{...patched,builds:2});
    const all=await app.evaluate(()=>globalThis.sshRequests);
    const tools=all.at(-1).messages.filter(m=>m.role==='tool');
    assert.ok(tools.some(m=>JSON.stringify(m).includes(build+' · 退出 0')));
    assert.ok(!JSON.stringify(all).includes(local) && !JSON.stringify(all).includes(draft));
    const finalAnswer=dialog.locator('.chat-answer').last();
    const result=await finalAnswer.innerText();
    await finalAnswer.scrollIntoViewIfNeeded();
    await dialog.locator('.block-ai-response').evaluate(el=>{ el.scrollTop=el.scrollHeight; });
    await page.screenshot({path:path.join(shots,'verified.png'),animations:'disabled'});
    repairEvidence={before,rejected,patched,verified,diff,rejectionText,result,remoteHost:'tester@fixture:'+port,
      modelTools:all.flatMap(r=>r.messages.filter(m=>m.tool_calls).flatMap(m=>m.tool_calls)).filter((v,i,arr)=>arr.findIndex(t=>t.id===v.id)===i).map(c=>c.function),
      toolResults:tools.map(m=>m.content),requests:all.length};
  }
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('#'+localId).click();
  assert.equal(await editor.inputValue(),draft);
  assert.equal(await editor.evaluate(el=>el.selectionStart),draft.length-1);
  await writeFile(path.join(shots,'observations.json'),JSON.stringify({model:path.basename(requests[0].model),toolCalls:messages.flatMap(m=>(m.tool_calls??[]).map(c=>c.function)),host:'tester@fixture',cwd,build,status:1,sourceToolRead:remote,completion:'cat only-remote.txt',history:'print REMOTE_HISTORY_'+tag,requests:requests.length,answer,localDraftPreserved:true,localCaret:draft.length-1,repair:repairEvidence,ruleSources:ruleEvidence},null,2)+'\n');
  console.log('Packaged SSH acceptance passed',requests[0].model);
}
try {
  await accept();
} catch(e) {
  if(page) console.error((await page.locator('body').innerText()).slice(-2200));
  throw e;
} finally {
  try {
    if(app) {
      const closing=app.close();
      await page?.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:4000}).catch(()=>{});
      await closing;
    }
  } finally {
    if(container) docker('stop','-t','1',container);
    await rm(root,{recursive:true,force:true});
  }
}
