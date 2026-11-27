import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const review=process.argv.includes('--ops-review') ? await import('./terminal-compose-ops-review-scenario.mjs') : undefined;
const environment=process.argv.includes('--environment') ? await import('./terminal-compose-environment-scenario.mjs') : undefined;
const scaling=process.argv.includes('--replicas') ? await import('./terminal-compose-replicas-scenario.mjs') : undefined;
const shell=process.argv.includes('--shell') ? await import('./terminal-compose-shell-scenario.mjs') : undefined;
const logs=process.argv.includes('--logs') ? await import('./terminal-compose-logs-scenario.mjs') : undefined;
const mounts=process.argv.includes('--mounts') ? await import('./terminal-compose-mounts-scenario.mjs') : undefined;
const versions=process.argv.includes('--images') ? await import('./terminal-compose-images-scenario.mjs') : undefined;
const ports=process.argv.includes('--ports') ? await import('./terminal-compose-ports-scenario.mjs') : undefined;
const health=process.argv.includes('--health') ? await import('./terminal-compose-health-scenario.mjs') : undefined;
const root=await mkdtemp('/private/tmp/rei-compose-graph-'),cwd=path.join(root,'orders');
const project='rei-graph-'+randomUUID().slice(0,8),file=path.join(cwd,'compose.yaml');
const shots=review ? path.resolve('docs/plans/assets/review-2026-11-27/ops') : process.argv.includes('--check-only') ? path.join(root,'screenshots') : path.resolve('docs/plans/assets/macos-terminal',environment?'compose-environment':scaling?'compose-replicas':shell?'compose-shell':logs?'compose-logs':mounts?'compose-mounts':versions?'compose-images':health?'compose-health':ports?'compose-ports':'compose-graph');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const compose=(...args)=>docker('compose','--project-directory',cwd,'-f',file,...args);
const image='debian:bookworm-slim';
const original=[
  '# Keep comments, quoting and service order unchanged.','name: '+project,
  'services:',...['web','api','db'].flatMap(name=>['  '+name+':','    image: "'+image+'"',
    ...(name==='web'?['    depends_on: [api]']:[]),'    pull_policy: never','    command: ["sleep", "600"]']), ''].join('\n');
const expected=original.replace('  api:\n','  api:\n    depends_on:\n      - db\n');
function inventory(label='com.docker.compose.service'){
  const ids=compose('ps','--all','-q').split('\n').filter(Boolean);
  return Object.fromEntries(JSON.parse(docker('inspect',...ids)).map(c=>[c.Config.Labels[label],
    {id:c.Id,started:c.State.StartedAt,restarts:c.RestartCount,running:c.State.Running}]));
}
let app,page,started=false;
async function run(){
  await mkdir(shots,{recursive:true});await mkdir(cwd);
  started=true;
  if(review){
    await review.prepare({docker,compose,project,image,file});
  }else if(environment){
    await writeFile(file,await environment.fixture(cwd,project,image));compose('up','-d','--scale','api=1');
  }else if(scaling){
    await writeFile(file,scaling.fixture(project,image));compose('up','-d');
  }else if(shell){
    await writeFile(file,shell.fixture(project));compose('up','-d','--scale','api=2');
  }else if(logs){
    await writeFile(file,logs.fixture(project,image));compose('up','-d');
  }else if(mounts){
    await writeFile(file,await mounts.fixture({cwd,project,image}));compose('up','--wait','-d');
  }else if(versions){
    const config=await versions.fixture({docker,project,root,image});
    await writeFile(file,config);compose('up','-d');
  }else if(health){
    await writeFile(file,health.fixture(project,image));
    assert.throws(()=>compose('up','-d'),/unhealthy/i);
  }else{await writeFile(file,ports?ports.fixture(project,image):original);compose('up','-d');}
  const before=shell?inventory('com.docker.compose.container-number'):inventory();
  assert.deepEqual(Object.keys(before).sort(),review?['api','migration']:shell?['1','2']:health || mounts || logs || scaling || environment?['api','db']:['api','db','web']);
  if(!health && !review)assert.ok(Object.values(before).every(c=>c.running));
  const socket=docker('context','inspect','--format','{{.Endpoints.docker.Host}}');
  const config=path.join(root,'.docker');docker('--config',config,'context','create','graph-qa','--docker','host='+socket);docker('--config',config,'context','use','graph-qa');
  const env={...process.env,HOME:root,ZDOTDIR:root};
  for(const key of ['DOCKER_CONTEXT','DOCKER_HOST','DOCKER_CONFIG'])delete env[key];
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env});
  page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=(scope,label)=>scope.getByRole('button',{name:label,exact:true});
  await button(page,'终端').click();
  const editor=page.getByRole('textbox',{name:'命令编辑器'}).first();
  await editor.fill('cd '+cwd);await editor.press('Enter');await page.getByRole('group',{name:'cd '+cwd,exact:true}).getByLabel('退出 0').waitFor();
  const panel=page.getByRole('dialog',{name:'容器工作区'});
  async function open(){
    await openTerminalTool(page,'容器工作区');await button(panel,'Compose').click();
    await button(panel,'可视化编排').click();await panel.getByLabel('服务画布').waitFor();
  }
  await open();
  if(review)return review.verify({panel,button,shots});
  if(environment)return environment.verify({panel,button,docker,compose,cwd,shots});
  if(scaling)return scaling.verify({panel,button,docker,compose,file,shots});
  if(shell)return shell.verify({page,panel,button,docker,inventory,before,file,shots});
  if(logs)return logs.verify({page,panel,button,docker,inventory,before,file,shots});
  if(mounts)return mounts.verify({panel,button,docker,compose,inventory,before,project,cwd,shots});
  if(versions)return versions.verify({panel,button,docker,inventory,before,project,file,shots});
  if(ports)return ports.verify({panel,button,docker,inventory,before,project,file,shots});
  if(health)return health.verify({panel,button,docker,compose,inventory,before,project,shots});
  const node=name=>panel.locator('[data-service-node="'+name+'"]');
  const xy=async el=>{const r=await el.boundingBox();assert.ok(r);return {x:r.x+r.width/2,y:r.y+r.height/2};};
  const pos=el=>el.evaluate(n=>[n.style.left,n.style.top]);
  async function drag(start,end){await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:14});await page.mouse.up();}
  const viewport=await panel.locator('.compose-viewport').boundingBox(), db=await node('db').boundingBox();
  assert.ok(db.x+db.width<=viewport.x+viewport.width,'all three services fit in the initial canvas');
  const web=node('web'),webStart=await xy(web),old=await pos(web);
  await drag(webStart,{x:webStart.x+22,y:webStart.y+53});
  const moved=await pos(web);assert.notDeepEqual(old,moved);
  assert.ok(await button(panel,'保存').isDisabled());
  assert.equal(await readFile(file,'utf8'),original);
  assert.deepEqual(inventory(),before);
  await panel.getByLabel('web 依赖 api',{exact:true}).waitFor({state:'attached'});
  await drag(await xy(button(panel,'api 添加依赖')),await xy(button(panel,'db 依赖目标')));
  await panel.getByLabel('api 依赖 db',{exact:true}).waitFor({state:'attached'});
  await panel.screenshot({path:shots+'/draft.png'});
  async function preview(){
    await button(panel,'保存').click();const diff=panel.getByLabel('文件差异');
    const text=await diff.innerText();
    assert.deepEqual(text.split('\n').filter(l=>/^[-+]/.test(l)),['+    depends_on:','+      - db']);
    return text;
  }
  const diff=await preview();await panel.screenshot({path:shots+'/diff.png'});
  await button(panel,'取消').click();assert.equal(await readFile(file,'utf8'),original);
  assert.deepEqual(inventory(),before);
  await preview();await button(panel,'确认保存').click();await panel.getByText('配置已保存',{exact:true}).waitFor();
  assert.equal(await readFile(file,'utf8'),expected);
  await button(panel,'关闭').click();await open();
  await panel.getByLabel('api 依赖 db',{exact:true}).waitFor({state:'attached'});
  assert.deepEqual(await pos(web),moved);assert.ok(await button(panel,'保存').isDisabled());
  const beforeApply=inventory();assert.deepEqual(beforeApply,before);
  await panel.screenshot({path:shots+'/reopened.png'});
  // Having verified every container stayed intact, stop one fixture to make Apply observable.
  compose('stop','-t','0','api');
  await button(panel,'应用').click();await button(panel,'取消').click();
  assert.equal(inventory().api.running,false);
  await button(panel,'应用').click();await button(panel,'确认应用').click();
  await panel.getByText('配置已应用',{exact:true}).waitFor();
  assert.ok(Object.values(inventory()).every(c=>c.running));
  await writeFile(shots+'/verification.json',JSON.stringify({project,diff,webPosition:{old,moved},before,beforeApply,applied:true},null,2)+'\n');
  console.log('PASS: drag layout, dependency diff, cancel and save, reopen, three unchanged container IDs/start times/restart counts before Apply; explicit Apply starts stopped service.');
}
try{await run();}catch(e){if(page)console.error((await page.locator('body').innerText()).slice(-2400));throw e;}
finally{
  try{if(app){const closing=app.close();await page?.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:1500}).catch(()=>{});await closing;}}
  finally{try{if(started)compose('down','-t','0',...(mounts || shell?['--volumes']:[]));}finally{versions?.cleanup(docker);await rm(root,{recursive:true,force:true});}}
}
