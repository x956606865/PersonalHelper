import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';

const install=process.argv.includes('--install-zsh');
const background=process.argv.includes('--container-background');
const askLogs=process.argv.includes('--ask-logs');
const logs=process.argv.includes('--follow-logs') || askLogs;
const integrated=install || background || process.argv.includes('--container-agent');
const image=integrated && !install ? 'reipanel-ssh-smoke:local' : 'debian:bookworm-slim';
const root=await mkdtemp('/private/tmp/rei-docker-ui-');
const project='reiworkspace'+randomUUID().slice(0,8), container=project+'-web';
const ref=project+':fixture', cwd=path.join(root,'compose'), shots=logs || integrated || process.argv.includes('--shell-tabs') ? path.join(root,'screenshots') : path.resolve('docs/plans/assets/macos-terminal/container-workspace');
const shellShots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/macos-terminal', integrated ? 'container-agent' : 'container-shell-tabs');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const socket=docker('context','inspect','--format','{{.Endpoints.docker.Host}}');
assert.ok(socket.startsWith('unix://'),'This fixture expects a local Docker socket');
let app;
async function run() {
  await mkdir(path.resolve('docs/plans/assets/macos-terminal/container-agent'),{recursive:true});await mkdir(shellShots,{recursive:true});await mkdir(shots,{recursive:true});await mkdir(cwd);
  await writeFile(path.join(root,'.zshrc'),"PROMPT='local %~ %# '\n");
  const config=path.join(root,'.docker');
  docker('--config',config,'context','create','workbench-test','--docker','host='+socket);
  docker('--config',config,'context','use','workbench-test');
  const composeConfig=[
    'name: '+project,'services:','  web:','    image: '+image,'    pull_policy: never','    container_name: '+container,
    '    command: ["sh", "-c", "echo workspace-ready && echo workspace-stderr >&2 && exec sleep 600"]'].join('\n');
  docker('tag',image,ref);
  const env={...process.env,HOME:root,ZDOTDIR:root};
  for(const key of ['DOCKER_CONTEXT','DOCKER_CONFIG','DOCKER_HOST']) delete env[key];
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain'],env});
  const page=await app.firstWindow();page.setDefaultTimeout(20000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=(label,scope=page)=>scope.getByRole('button',{name:label,exact:true});
  await button('终端').click();
  if(!(await page.getByRole('tab').count())) await button('新建终端').first().click();
  const editor=page.getByRole('textbox',{name:'命令编辑器'}).first();
  await editor.fill('cd '+cwd);await editor.press('Enter');
  await page.getByRole('group',{name:'cd '+cwd,exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill('echo original-draft');
  await openTerminalTool(page,'容器工作区');
  const panel=page.getByRole('dialog',{name:'容器工作区'});
  await panel.getByText('workbench-test',{exact:true}).waitFor();
  await button('Compose',panel).click();
  await panel.getByRole('status').filter({hasText:'未找到 Compose 配置'}).waitFor();
  assert.equal(await panel.getByRole('alert').count(),0);
  assert.equal(await button('启动全部',panel).count(),0);
  await panel.screenshot({path:path.join(shots,'compose-empty.png')});
  await writeFile(path.join(cwd,'compose.yaml'),'services: [');
  await button('刷新 Docker 状态',panel).click();
  const diagnostic=await panel.getByRole('alert').innerText();
  assert.match(diagnostic,/yaml|pars/i);assert.doesNotMatch(diagnostic,/invoking remote method|terminal:docker/);
  await writeFile(path.join(cwd,'compose.yaml'),composeConfig);
  await button('刷新 Docker 状态',panel).click();
  const service=panel.getByRole('article',{name:'web',exact:true});
  await service.getByText('未创建',{exact:true}).waitFor();
  await button('启动',service).click();await button('取消',panel).click();
  assert.equal(docker('ps','-aq','--filter','name=^/'+container+'$'),'');
  await button('启动',service).click();await button('确认启动',panel).click();
  await service.getByText(/Up /).waitFor();await panel.screenshot({path:path.join(shots,'compose.png')});
  await button('容器',panel).click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(container);
  const row=panel.getByRole('article',{name:container,exact:true});
  await button('日志',row).click();await panel.locator('pre').getByText(/workspace-ready/).waitFor();
  assert.match(await panel.locator('pre').innerText(),/workspace-stderr/);
  if(askLogs) {
    const {checkDockerLogChat}=await import('./terminal-docker-log-chat-scenario.mjs');
    return checkDockerLogChat({page,panel,editor,container,docker,image});
  }
  if(logs) {
    const output=panel.getByLabel('容器日志'), filter=panel.getByLabel('筛选日志');
    const write=(line,fd=1)=>docker('exec',container,'sh','-c','echo "$1" > /proc/1/fd/"$2"','sh',line,String(fd));
    write('INFO  worker started');
    write('ERROR database connection timed out',2);
    await output.filter({hasText:'connection timed out'}).waitFor();
    await filter.fill('error');
    assert.doesNotMatch(await output.innerText(),/worker started|workspace-ready/);
    await button('暂停更新',panel).click();
    const snapshot=await output.innerText();
    write('ERROR retry limit exceeded',2);
    await page.waitForTimeout(2400);
    assert.equal(await output.innerText(),snapshot);
    await button('继续更新',panel).click();
    await output.filter({hasText:'retry limit exceeded'}).waitFor();
    const evidence=await output.innerText();
    assert.equal(evidence.split('\n').length,2);
    assert.match(evidence,/connection timed out/);
    const dir=path.resolve('docs/plans/assets/macos-terminal/container-logs');
    await mkdir(dir,{recursive:true});await panel.screenshot({path:path.join(dir,'follow.png')});
    await filter.fill('absent-fixture');await output.getByText('没有匹配的日志').waitFor();
    await filter.fill('');await output.filter({hasText:'worker started'}).waitFor();
    await button('返回容器',panel).click();
    assert.equal(await panel.getByLabel('筛选列表').inputValue(),container);
    await button('关闭',panel).click();assert.equal(await editor.inputValue(),'echo original-draft');
    console.log('PASS: real Docker stdout/stderr, live updates, paused snapshot, filtered catch-up, original list and draft');
    return;
  }
  await button('返回容器').click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(container);
  const sourceTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  await button('打开 Shell 标签',row).click();
  await panel.waitFor({state:'hidden'});
  const containerTab=page.getByRole('tab',{name:container,exact:true});
  assert.equal(await containerTab.getAttribute('aria-selected'),'true');
  const pane=page.locator('.terminal-pane[data-focused=true]');
  const shellEditor=pane.getByRole('textbox',{name:'命令编辑器'});
  if(background) {
    const {checkContainerBackground}=await import('./terminal-container-background-scenario.mjs');
    return checkContainerBackground({page,editor:shellEditor,sourceTab,containerTab,container,cwd,docker});
  }
  if(install) {
    // The install fixture needs only the signed base suite, which contains zsh.
    const sources=path.join(root,'debian.sources');
    await writeFile(sources,'Types: deb\nURIs: https://deb.debian.org/debian\nSuites: bookworm\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n');
    docker('cp',sources,container+':/etc/apt/sources.list.d/debian.sources');
    docker('cp','/etc/ssl/cert.pem',container+':/tmp/fixture-ca.pem');
    docker('exec',container,'sh','-c',"echo 'Acquire::https::CaInfo \"/tmp/fixture-ca.pem\";' > /etc/apt/apt.conf.d/99fixture");
    await pane.getByLabel('安装远端 zsh').screenshot({path:path.join(shellShots,'install.png')});
    await button('安装并启用').click();
    await Promise.race([shellEditor.waitFor({timeout:180000}),pane.getByText(/zsh 未安装成功/).first().waitFor({timeout:180000}).then(()=>{throw new Error('安装失败，已回到原生 Shell');})]);
  }
  if(integrated) await (await import('./terminal-container-agent-scenario.mjs')).checkContainerAgent({page,pane,container,cwd,docker,shots:shellShots});
  else await button('使用 Bash').click();
  const term=page.locator('.terminal-pane[data-focused=true]').getByLabel('容器 shell 输入');
  const marker='/tmp/workspace-marker';
  async function recorded(file) {
    for(let attempt=0;attempt<40;attempt++) {
      const text=docker('exec',container,'sh','-c','test ! -s "$1" || cat "$1"','sh',file);
      if(text)return text;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error('Missing container marker '+file);
  }
  async function send(command) {
    if(integrated) {await shellEditor.fill(command);await shellEditor.press('Enter');}
    else {await term.pressSequentially(command);await term.press('Enter');}
  }
  if(integrated) {
    await page.getByLabel('新标签起始目录').selectOption('current');
    await send('pwd > /tmp/tab-directory; exit');
    await page.getByText('进程已退出（0）',{exact:true}).waitFor();
    assert.equal(await recorded('/tmp/tab-directory'),cwd);
    await page.keyboard.press('Meta+w');
    await page.waitForFunction(()=>document.querySelectorAll('[role=tab]').length===2);
    assert.equal(await containerTab.getAttribute('aria-selected'),'true');
  }
  await send('work=hello; echo $$ > '+marker);
  const pid=await recorded(marker);assert.match(pid,/^\d+$/);
  await button('今日').click();await button('终端').click();
  await page.locator('[id="'+sourceTab+'"]').click();assert.equal(await editor.inputValue(),'echo original-draft');
  await openTerminalTool(page,'容器工作区');await panel.getByText('workbench-test',{exact:true}).waitFor();await button('关闭',panel).click();
  await containerTab.click();await send('echo "$work $$" | tee /tmp/returned');
  assert.equal(await recorded('/tmp/returned'),'hello '+pid);
  const bounds=await page.locator('.terminal-page').boundingBox();
  if(!integrated) await page.screenshot({clip:{...bounds,height:190},path:path.resolve('docs/plans/assets/macos-terminal/container-agent/native-shell.png')});
  await button('左右分屏').click();if(!integrated) await button('使用 Bash').click();await send('echo $$ > /tmp/second-shell');
  const second=await recorded('/tmp/second-shell');assert.notEqual(second,pid);
  await send('exit');await page.getByText('进程已退出（0）',{exact:true}).waitFor();
  await button('关闭当前窗格').click();
  if(integrated) {
    const paneId=await pane.getAttribute('data-session-id');
    const containerPane=page.locator('[data-session-id="'+paneId+'"]');
    const script='echo $$ > /tmp/move-pid; i=0; while :; do i=$((i+1)); echo $i > /tmp/move-count; echo tick-$i; sleep 0.2; done';
    docker('exec',container,'sh','-c','echo "$1" > "$2/watch.sh"','sh',script,cwd);
    await send('sh watch.sh');
    const taskPid=await recorded('/tmp/move-pid');
    await recorded('/tmp/move-count');
    const hostTab=page.locator('[id="'+sourceTab+'"]');
    await containerTab.dragTo(hostTab);
    await page.waitForFunction(()=>document.querySelectorAll('[role=tab]').length===1);
    assert.equal(await page.locator('.terminal-pane:visible').count(),2);
    assert.equal(await editor.inputValue(),'echo original-draft');
    assert.equal(await recorded('/tmp/move-pid'),taskPid);
    const before=Number(await recorded('/tmp/move-count'));
    await containerPane.hover();
    assert.equal(await page.getByText(/ioctl\(2\) failed/).count(),0);
    await page.locator('.terminal-page').screenshot({path:path.join(shellShots,'merged.png')});
    await containerPane.getByRole('button',{name:/拆出窗格/}).dragTo(button('新建终端'));
    await page.waitForFunction(()=>document.querySelectorAll('[role=tab]').length===2);
    assert.equal(await pane.getAttribute('data-session-id'),paneId);
    for(let i=0;i<30 && Number(await recorded('/tmp/move-count'))<=before;i++)
      await new Promise(resolve=>setTimeout(resolve,100));
    assert.ok(Number(await recorded('/tmp/move-count'))>before);
    assert.equal(await recorded('/tmp/move-pid'),taskPid);
    await term.press('Control+c');
    await shellEditor.waitFor();
    assert.ok(await containerPane.getByRole('group',{name:'sh check.sh',exact:true}).count());
    await hostTab.click();assert.equal(await editor.inputValue(),'echo original-draft');
    await containerTab.click();
    console.log('PASS: drag to merge and detach preserves process, pane ID, command blocks and host draft');
  }
  await send('echo "$work $$" > /tmp/after-split; exit');await page.getByText('进程已退出（0）',{exact:true}).waitFor();
  assert.equal(await recorded('/tmp/after-split'),'hello '+pid);
  await page.keyboard.press('Meta+w');
  await containerTab.waitFor({state:'hidden'});
  assert.equal(await editor.inputValue(),'echo original-draft');
  await openTerminalTool(page,'容器工作区');await panel.getByRole('textbox',{name:'筛选列表'}).fill(container);
  await button('停止',row).click();await button('确认停止',panel).click();await row.getByText(/Exited/).waitFor();
  await button('启动',row).click();await button('确认启动',panel).click();await row.getByText(/Up /).waitFor();
  await panel.screenshot({path:path.join(shots,'containers.png')});
  await button('资源',panel).click();await panel.getByRole('cell',{name:container,exact:true}).waitFor();
  await button('镜像',panel).click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(ref);
  await button('移除',panel).click();await button('确认移除',panel).click();await panel.getByText('没有匹配的镜像').waitFor();
  assert.equal(docker('image','ls','-q',ref),'');
  await button('关闭',panel).click();assert.equal(await editor.inputValue(),'echo original-draft');
  console.log('PASS: packaged Compose, cancellation, logs (stdout/stderr), interactive shell, lifecycle, usage, image removal and draft preservation');
}
try {
  await run();
} catch (error) {
  console.error((await app?.windows()[0]?.locator('body').innerText())?.slice(-3000));
  throw error;
} finally {
  if(app) {
    const page=app.windows()[0];
    const closing=app.close();
    await page?.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
    await closing;
  }
  try{docker('compose','--project-directory',cwd,'down');}catch{}
  if(docker('image','ls','-q',ref)) docker('image','rm',ref);
  await rm(root,{recursive:true,force:true,maxRetries:4});
}
