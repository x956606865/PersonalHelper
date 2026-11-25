import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-ssh-services-');
const config=root+'/ssh_config';
const shots=path.resolve('docs/plans/assets/macos-terminal/ssh-system-services');
const containers=[];
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let app,page;
async function setup(alias,failed) {
  // Remount only the container's private cgroup namespace for systemd PID 1.
  const id=docker('run','--rm','-d','--hostname',alias,'--cgroupns','private','--cap-add','SYS_ADMIN',
    '--tmpfs','/run','--tmpfs','/tmp','-e','container=docker','-p','127.0.0.1::22',
    process.env.REI_SYSTEMD_IMAGE || 'reipanel-firewall-full:local','sh','-ec','mount -o remount,rw /sys/fs/cgroup; exec /sbin/init --unit=multi-user.target');
  containers.push(id);
  const run=(...args)=>docker('exec',id,...args);
  const put=(file,data)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:data});
  for(let i=0;i<80 && run('sh','-c','systemctl is-active ssh 2>/dev/null || :')!=='active';i++)await delay(250);
  assert.equal(run('systemctl','is-active','ssh'),'active');
  run('mkdir','-p','/root/.ssh');run('chmod','700','/root/.ssh');run('passwd','-d','root');
  put('/root/.ssh/authorized_keys',await readFile(root+'/key.pub'));run('chmod','600','/root/.ssh/authorized_keys');
  put('/run/systemd/system/checkout-api.service','[Unit]\nDescription=Checkout API\n[Service]\nExecStart=/bin/sh -c "echo '+alias+'-journal; '+(failed?'exit 7':'exec sleep infinity')+'"\n');
  run('systemctl','daemon-reload');run('sh','-c','systemctl start checkout-api.service || :');
  assert.equal(run('systemctl','show','-p','ActiveState','--value','checkout-api.service'),failed?'failed':'active');
  const port=docker('port',id,'22/tcp').split(':').at(-1);
  return {alias,port,key:'[127.0.0.1]:'+port+' '+run('cat','/etc/ssh/ssh_host_ed25519_key.pub'),run};
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(16000);
  await page.emulateMedia({reducedMotion:'reduce'});await button(page,'终端').click();
}
async function quit(){
  if(!app)return;
  const closing=app.close();await button(page,'停止并退出').click({timeout:2500}).catch(()=>{});await closing;app=undefined;
}
try {
  await mkdir(shots,{recursive:true});execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  const a=await setup('qa-node',true),b=await setup('prod-node',false);
  await writeFile(root+'/known_hosts',a.key+'\n'+b.key+'\n');
  await writeFile(config,'Host qa-node prod-node\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  await launch();
  const projectId=await page.evaluate(({port,config})=>{
    localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([{name:'旧连接',target:'root@qa-node',port:Number(port),config}]));
    const id=crypto.randomUUID();
    return window.reiPanel.projects.create({id,name:'订单平台',category:'software'}).then(result=>{if(!result.ok)throw Error(result.error.message);return id;});
  },{port:a.port,config});
  const list=()=>openTerminalTool(page,'SSH 主机');
  const field=name=>page.getByLabel(name,{exact:true});
  await list();await button(page,'连接 旧连接').waitFor();assert.equal(await page.locator('.ssh-project-group').count(),0);
  async function add(name,target,project,env) {
    await button(page,'新增连接').click();await field('连接名称').fill(name);
    await page.getByRole('radio',{name:'SSH 配置'}).check();
    await field('主机地址或 SSH 别名').fill('root@'+target.alias);await field('端口').fill(target.port);await field('配置文件路径').fill(config);
    if(project)await field('项目（可选）').selectOption(projectId);
    if(env)await field('环境（可选）').fill(env);
    await button(page,'保存连接').click();await button(page,'连接 '+name).waitFor();
  }
  await add('订单 API',a,true,'QA');await add('生产节点',b,false,'生产');await add('订单构建机',a,true,'');await add('临时节点',a,false,'');
  await field('筛选环境').selectOption('QA');assert.equal(await page.locator('.ssh-connect').count(),1);await button(page,'连接 订单 API').waitFor();
  await field('筛选环境').selectOption('');await field('搜索 SSH 主机').fill('生产');assert.equal(await page.locator('.ssh-connect').count(),1);await field('搜索 SSH 主机').fill('');
  await page.locator('.ssh-project-group summary').click();assert.equal(await button(page,'连接 订单 API').isVisible(),false);
  await field('搜索 SSH 主机').fill('订单平台');await button(page,'连接 订单 API').waitFor();assert.equal(await page.locator('.ssh-connect').count(),2);
  await field('搜索 SSH 主机').fill('');
  await page.getByRole('dialog',{name:'SSH 主机',exact:true}).screenshot({path:shots+'/hosts.png'});
  await quit();await launch();await list();
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('reipanel.ssh.hosts')));
  assert.deepEqual(saved.map(({projectId,environment})=>[projectId,environment]),[[undefined,undefined],[projectId,'QA'],[undefined,'生产'],[projectId,undefined],[undefined,undefined]]);
  const connect=async name=>{
    await button(page,'连接 '+name).click();
    const edit=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
    await edit.fill('pwd');await edit.press('Enter');await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
    return edit;
  };
  const services=()=>openTerminalTool(page,'系统服务');
  const servicePanel=page.getByRole('dialog',{name:'系统服务',exact:true});
  async function inspect(host,state,other){
    await services();await servicePanel.locator('.system-service-list button').first().waitFor();
    const states=await servicePanel.locator('.system-service-state').evaluateAll(rows=>rows.map(row=>row.dataset.failed==='true'));
    assert.ok(!states.slice(states.indexOf(false)).includes(true));
    await servicePanel.getByRole('searchbox').fill('checkout');
    const row=servicePanel.getByRole('button',{name:/checkout-api\.service/});assert.match(await row.innerText(),state);
    await row.click();const journal=servicePanel.getByRole('region',{name:'服务日志'});await journal.getByText(new RegExp(host.alias+'-journal')).waitFor();
    assert.ok(!(await journal.innerText()).includes(other.alias+'-journal'));
    await servicePanel.screenshot({path:shots+'/'+host.alias+'.png'});
  }
  const edit=await connect('订单 API');
  assert.match(await page.getByRole('tab',{selected:true}).innerText(),/QA/);
  await edit.fill('echo 草稿');await inspect(a,/失败/,b);await button(servicePanel,'关闭').click();
  assert.equal(await edit.inputValue(),'echo 草稿');
  await list();await connect('生产节点');assert.match(await page.getByRole('tab',{selected:true}).innerText(),/生产/);
  await inspect(b,/运行中/,a);const pid=b.run('systemctl','show','-p','MainPID','--value','checkout-api.service');
  await button(servicePanel,'刷新').click();await servicePanel.locator('pre').filter({hasText:'prod-node-journal'}).waitFor();
  assert.equal(b.run('systemctl','show','-p','MainPID','--value','checkout-api.service'),pid);
  await button(servicePanel,'关闭').click();await list();await button(page,'编辑 订单 API').click();
  await field('项目（可选）').selectOption('');await field('环境（可选）').fill('');await button(page,'保存连接').click();
  await button(page,'连接 订单 API').waitFor();assert.equal(await page.locator('.ssh-project-group .ssh-connect').count(),1);
  console.log(JSON.stringify({optionalCombinations:4,legacy:true,reopened:true,qa:'failed',production:'active',pid,draft:true}));
} catch(error){
  if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2000));
  throw error;
} finally {
  try{await quit();}finally{for(const id of containers)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}
