import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-ssh-services-');
const config=root+'/ssh_config';
const assistant=process.argv.includes('--ask');
const actions=process.argv.includes('--actions');
const shots=process.argv.includes('--check-only')?root+'/shots':path.resolve('docs/plans/assets/macos-terminal',assistant?'system-service-assistant':actions?'system-service-actions':'ssh-system-services');
const testPassword=randomUUID();
const containers=[];
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let app,page;
async function setup(alias,failed) {
  // Remount only the container's private cgroup namespace for systemd PID 1.
  const id=docker('run','--rm','-d','--hostname',alias,'--cgroupns','private','--cap-add','SYS_ADMIN',
    '--tmpfs','/run','--tmpfs','/tmp','-e','container=docker','-p','127.0.0.1::22',
    ...(actions?['-p','127.0.0.1::8080']:[]),process.env.REI_SYSTEMD_IMAGE || 'reipanel-firewall-full:local','sh','-ec','mount -o remount,rw /sys/fs/cgroup; exec /sbin/init --unit=multi-user.target');
  containers.push(id);
  const run=(...args)=>docker('exec',id,...args);
  const put=(file,data)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:data});
  for(let i=0;i<80 && run('sh','-c','systemctl is-active ssh 2>/dev/null || :')!=='active';i++)await delay(250);
  assert.equal(run('systemctl','is-active','ssh'),'active');
  run('mkdir','-p','/root/.ssh');run('chmod','700','/root/.ssh');run('passwd','-d','root');
  put('/root/.ssh/authorized_keys',await readFile(root+'/key.pub'));run('chmod','600','/root/.ssh/authorized_keys');
  if(actions){
    if(alias==='qa-node'){
      run('useradd','-m','-s','/usr/bin/zsh','-G','systemd-journal','operatorqa');
      execFileSync('docker',['exec','-i',id,'chpasswd'],{input:'operatorqa:'+testPassword+'\n'});
      run('cp','-r','/root/.ssh','/home/operatorqa/.ssh');run('chown','-R','operatorqa:operatorqa','/home/operatorqa/.ssh');
      put('/etc/sudoers.d/qa-service','Defaults:operatorqa timestamp_timeout=0\noperatorqa ALL=(root) /usr/bin/systemctl --no-ask-password * -- checkout-api.service\n');
      run('chmod','440','/etc/sudoers.d/qa-service');
    }
    put('/run/service.py',`from http.server import BaseHTTPRequestHandler, HTTPServer
import os, socket
marker = socket.gethostname() + ' ' + str(os.getpid())
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(marker.encode())
    def log_message(self, *args):
        pass
server = HTTPServer(('0.0.0.0', 8080), Handler)
with open('/run/service-starts','a') as log:
    print(marker, file=log)
print('started ' + marker, flush=True)
server.serve_forever()
`);
    put('/run/systemd/system/checkout-api.service','[Unit]\nDescription=Checkout API\n[Service]\nExecStart=/usr/bin/python3 /run/service.py\n');
  }else if(assistant){
    run('mkdir','-p','/etc/checkout-api');
    const file='/etc/checkout-api/'+alias+'.conf';
    if(!failed)put(file,'ready');
    put('/run/checkout.sh','echo start >>/run/service-starts\ncat '+file+' >/dev/null || exit 78\necho prod-journal-marker\nexec sleep infinity\n');
    put('/run/systemd/system/checkout-api.service','[Unit]\nDescription=Checkout API\n[Service]\nExecStart=/bin/sh /run/checkout.sh\n');
  }else put('/run/systemd/system/checkout-api.service','[Unit]\nDescription=Checkout API\n[Service]\nExecStart=/bin/sh -c "echo '+alias+'-journal; '+(failed?'exit 7':'exec sleep infinity')+'"\n');
  run('systemctl','daemon-reload');run('sh','-c','systemctl start checkout-api.service || :');
  if(assistant && failed)for(let i=0;i<30 && run('systemctl','show','-p','ActiveState','--value','checkout-api.service')!=='failed';i++)await delay(100);
  assert.equal(run('systemctl','show','-p','ActiveState','--value','checkout-api.service'),failed?'failed':'active');
  const port=docker('port',id,'22/tcp').split(':').at(-1);
  return {alias,port,url:actions?'http://127.0.0.1:'+docker('port',id,'8080/tcp').split(':').at(-1):undefined,key:'[127.0.0.1]:'+port+' '+run('cat','/etc/ssh/ssh_host_ed25519_key.pub'),run};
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
  const a=await setup('qa-node',!actions),b=await setup('prod-node',false);
  await writeFile(root+'/known_hosts',a.key+'\n'+b.key+'\n');
  await writeFile(config,'Host qa-node prod-node\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  await launch();
  if(assistant)await (await import('./terminal-system-service-chat-scenario.mjs')).verifyServiceChat({page,qa:a,prod:b,config,shots});
  else if(actions)await verifyActions(a,b);
  else await verifyHostGroups(a,b);
} catch(error){
  if(page)console.error('Dialogs:',await page.getByRole('dialog').allTextContents().catch(()=>[]));
  throw error;
} finally {
  try{await quit();}finally{for(const id of containers)docker('stop','-t','1',id);await rm(root,{recursive:true,force:true});}
}

async function verifyHostGroups(a,b){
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
}

async function verifyActions(qa,prod){
  const unit='checkout-api.service',pid=h=>h.run('systemctl','show','-p','MainPID','--value',unit);
  const starts=h=>h.run('cat','/run/service-starts').split('\n').length;
  const read=async h=>{
    const response=await fetch(h.url,{signal:AbortSignal.timeout(1500)});
    assert.equal(response.status,200);return response.text();
  };
  const qaBefore=pid(qa),prodBefore=pid(prod);
  assert.equal(await read(qa),'qa-node '+qaBefore);assert.equal(await read(prod),'prod-node '+prodBefore);
  let watching=true,probes=0;const failures=[];
  const monitor=(async()=>{while(watching){
    try{assert.equal(await read(prod),'prod-node '+prodBefore);probes++;}
    catch(error){failures.push(String(error));}
    await delay(100);
  }})();
  try{
    await page.evaluate(profile=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([profile])),
      {name:'QA 系统服务',target:'operatorqa@qa-node',port:Number(qa.port),config});
    await openTerminalTool(page,'SSH 主机');await button(page,'连接 QA 系统服务').click();
    const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
    await editor.fill('echo draft');
    await openTerminalTool(page,'系统服务');
    const panel=page.getByRole('dialog',{name:'系统服务',exact:true});
    await panel.getByRole('searchbox').fill(unit);
    const row=panel.locator('.system-service-list button').filter({hasText:unit});
    await row.click();await panel.locator('pre').filter({hasText:'started qa-node '+qaBefore}).waitFor();
    async function review(label){
      await button(panel,label).click();
      const dialog=page.getByRole('dialog',{name:'确认'+label+'系统服务',exact:true});
      await dialog.getByText('operatorqa@qa-node:'+qa.port,{exact:true}).waitFor();
      await dialog.getByText(unit,{exact:true}).waitFor();
      return dialog;
    }
    const first=await review('重启');
    await first.screenshot({path:shots+'/confirm.png',animations:'disabled'});
    assert.equal(await button(first,'取消').evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Enter');await panel.waitFor();
    assert.equal(pid(qa),qaBefore);assert.equal(pid(prod),prodBefore);assert.equal(starts(qa),1);
    async function change(label){
      const dialog=await review(label);await button(dialog,'确认'+label).click();
      const password=dialog.getByLabel('远端 sudo 密码');
      if(label==='重启'){
        await password.fill('invalid-test-password');
        await button(dialog,'确认重启').click();await dialog.getByText('sudo 密码错误，请重新输入。').waitFor();
        assert.equal(pid(qa),qaBefore);assert.equal(starts(qa),1);
      }
      await password.fill(testPassword);
      await button(dialog,'确认'+label).click();await panel.getByText('已'+label,{exact:true}).waitFor();
    }
    await change('重启');
    const restarted=pid(qa);assert.notEqual(restarted,qaBefore);assert.equal(starts(qa),2);
    await panel.locator('pre').filter({hasText:'started qa-node '+restarted}).waitFor();
    assert.match(await row.innerText(),/运行中/);assert.equal(await read(qa),'qa-node '+restarted);
    await panel.screenshot({path:shots+'/restarted.png',animations:'disabled'});
    await change('停止');await row.filter({hasText:'未运行'}).waitFor();
    assert.equal(pid(qa),'0');await assert.rejects(read(qa));assert.equal(await read(prod),'prod-node '+prodBefore);
    await panel.screenshot({path:shots+'/stopped.png',animations:'disabled'});
    await change('启动');
    const started=pid(qa);await panel.locator('pre').filter({hasText:'started qa-node '+started}).waitFor();
    assert.equal(await read(qa),'qa-node '+started);assert.equal(starts(qa),3);
    assert.equal(starts(prod),1);assert.equal(pid(prod),prodBefore);
    await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo draft');
    console.log(JSON.stringify({qaBefore,restarted,started,prodBefore,qaStarts:starts(qa),prodStarts:starts(prod),productionProbes:probes}));
  }finally{watching=false;await monitor;}
  assert.deepEqual(failures,[]);assert.ok(probes>2);
}
