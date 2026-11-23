import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-docker-ui-');
const project='reiworkspace'+randomUUID().slice(0,8), container=project+'-web';
const ref=project+':fixture', cwd=path.join(root,'compose'), shots=path.resolve('docs/plans/assets/macos-terminal/container-workspace');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const socket=docker('context','inspect','--format','{{.Endpoints.docker.Host}}');
assert.ok(socket.startsWith('unix://'),'This fixture expects a local Docker socket');
let app;
try {
  await mkdir(shots,{recursive:true});await mkdir(cwd);
  await writeFile(path.join(root,'.zshrc'),"PROMPT='local %~ %# '\n");
  const config=path.join(root,'.docker');
  docker('--config',config,'context','create','workbench-test','--docker','host='+socket);
  docker('--config',config,'context','use','workbench-test');
  const composeConfig=[
    'name: '+project,'services:','  web:','    image: debian:bookworm-slim','    pull_policy: never','    container_name: '+container,
    '    command: ["sh", "-c", "echo workspace-ready && echo workspace-stderr >&2 && exec sleep 600"]'].join('\n');
  docker('tag','debian:bookworm-slim',ref);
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
  await button('返回容器').click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(container);
  await button('Shell',row).click();
  const term=panel.getByLabel('容器 shell 输入');
  await term.pressSequentially('echo shell-verified > /tmp/workspace-marker; cat /tmp/workspace-marker');await term.press('Enter');
  await term.pressSequentially('exit');await term.press('Enter');await panel.getByText('Shell 已退出 · 0').waitFor();
  assert.equal(docker('exec',container,'cat','/tmp/workspace-marker'),'shell-verified');
  await panel.screenshot({path:path.join(shots,'shell.png')});
  await button('返回容器').click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(container);
  await button('停止',row).click();await button('确认停止',panel).click();await row.getByText(/Exited/).waitFor();
  await button('启动',row).click();await button('确认启动',panel).click();await row.getByText(/Up /).waitFor();
  await panel.screenshot({path:path.join(shots,'containers.png')});
  await button('资源',panel).click();await panel.getByRole('cell',{name:container,exact:true}).waitFor();
  await button('镜像',panel).click();await panel.getByRole('textbox',{name:'筛选列表'}).fill(ref);
  await button('移除',panel).click();await button('确认移除',panel).click();await panel.getByText('没有匹配的镜像').waitFor();
  assert.equal(docker('image','ls','-q',ref),'');
  await button('关闭',panel).click();assert.equal(await editor.inputValue(),'echo original-draft');
  console.log('PASS: packaged Compose, cancellation, logs (stdout/stderr), interactive shell, lifecycle, usage, image removal and draft preservation');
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
