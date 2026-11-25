import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const image=process.env.REI_FIREWALL_IMAGE || 'reipanel-firewall-smoke:local';
const root=await mkdtemp('/private/tmp/rei-fw-');
const shots=process.env.REI_TEST_SCREENSHOTS || path.resolve('docs/plans/assets/macos-terminal/firewall');
const containers=[];
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const run=(id,...args)=>docker('exec',id,...args);
const put=(id,file,data)=>execFileSync('docker',['exec','-i',id,'sh','-c','cat > "$1"','--',file],{input:data});
const config=path.join(root,'ssh_config'), knownHosts=path.join(root,'known_hosts');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const secret=randomUUID();
let app,page;
async function blocked(probe) {
  await assert.rejects(probe,error=>error.name==='TimeoutError' || (error instanceof TypeError && error.message==='fetch failed'));
}
async function setup(label,user) {
  const id=docker('run','--rm','-d','--hostname',label,'--cap-add','NET_ADMIN','-p','127.0.0.1::22','-p','127.0.0.1::8087',image,'sleep','infinity');
  containers.push(id);
  run(id,'sh','-ec','mkdir -p /run/sshd /root/.ssh /srv/fixture; ssh-keygen -A; passwd -d root >/dev/null');
  if(user!=='root'){
    run(id,'useradd','-m','-s','/bin/zsh','-G','sudo',user);
    execFileSync('docker',['exec','-i',id,'chpasswd'],{input:user+':'+secret+'\n'});
  }
  const home=user==='root'?'/root':'/home/'+user;
  run(id,'sh','-ec','mkdir -p /run/dbus; dbus-daemon --system --fork');
  run(id,'mkdir','-p',home+'/.ssh');put(id,home+'/.ssh/authorized_keys',await readFile(root+'/key.pub'));
  run(id,'chown','-R',user,home+'/.ssh');run(id,'chmod','700',home+'/.ssh');run(id,'chmod','600',home+'/.ssh/authorized_keys');
  put(id,'/srv/fixture/index.html',label);
  docker('exec','-d',id,'/usr/sbin/sshd','-D','-e','-o','PermitRootLogin=prohibit-password','-o','PasswordAuthentication=no');
  docker('exec','-d',id,'python3','-m','http.server','8087','--directory','/srv/fixture');
  const sshPort=docker('port',id,'22/tcp').split(':').at(-1);
  const httpPort=docker('port',id,'8087/tcp').split(':').at(-1);
  const probe=async()=>{const response=await fetch('http://127.0.0.1:'+httpPort,{headers:{connection:'close'},signal:AbortSignal.timeout(2300)});assert.equal(response.status,200);return response.text();};
  assert.equal(await probe(),label);
  // Docker owns namespace sysctls. Only adjust the fixture's own filter tables.
  put(id,'/etc/ufw/sysctl.conf','');
  run(id,'ufw','allow','22/tcp');run(id,'ufw','--force','enable');
  await blocked(probe);
  assert.equal(run(id,'python3','-c','import urllib.request;print(urllib.request.urlopen("http://127.0.0.1:8087").read().decode())'),label);
  return {id,label,user,sshPort,probe,key:'[127.0.0.1]:'+sshPort+' '+run(id,'cat','/etc/ssh/ssh_host_ed25519_key.pub')};
}
try {
  await mkdir(shots,{recursive:true});
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  const a=await setup('firewall-a','root'), b=await setup('firewall-b','tester');
  await writeFile(knownHosts,[a.key,b.key].join('\n')+'\n');
  await writeFile(config,'Host firewall-a firewall-b\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+knownHosts+'\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(16000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
  const panel=page.getByRole('dialog',{name:'防火墙',exact:true});
  const row=(port)=>panel.getByRole('row').filter({has:page.getByRole('cell',{name:port+'/tcp',exact:true})});
  async function connect(target) {
    await openTerminalTool(page,'SSH 主机');await button(page,'新增连接').click();
    await page.getByRole('radio',{name:'SSH 配置'}).check();
    await page.getByLabel('主机地址或 SSH 别名').fill(target.user+'@'+target.label);
    await page.getByLabel('端口',{exact:true}).fill(target.sshPort);await page.getByLabel('配置文件路径',{exact:true}).fill(config);
    await button(page,'保存连接').click();await button(page,'连接 '+target.user+'@'+target.label+':'+target.sshPort).click();
    await editor.fill('echo $$ > /tmp/original-shell');await editor.press('Enter');
    await page.getByRole('group',{name:'echo $$ > /tmp/original-shell',exact:true}).getByLabel('退出 0').waitFor();
    return await page.getByRole('tab',{selected:true}).getAttribute('id');
  }
  const tabA=await connect(a);
  await editor.fill('echo draft');
  const tabB=await connect(b);
  await page.locator('#'+tabA).click();
  await openTerminalTool(page,'防火墙');await row(22).waitFor();
  assert.equal(await button(row(22),'撤销').count(),0);
  async function propose() {
    await button(panel,'放行端口').click();await panel.getByLabel('端口',{exact:true}).fill('8087');
    await button(panel,'核对规则').click();
    assert.match(await panel.innerText(),/root@firewall-a/);
    assert.match(await panel.innerText(),/8087 \/ TCP/);
  }
  await propose();await button(panel,'取消').click();await blocked(a.probe);
  await propose();await panel.screenshot({path:path.join(shots,'confirm.png')});await button(panel,'确认放行').click();
  await row(8087).waitFor();assert.equal(await a.probe(),'firewall-a');await blocked(b.probe);
  await panel.screenshot({path:path.join(shots,'rules.png')});await button(panel,'关闭').click();
  await page.locator('#'+tabB).click();await openTerminalTool(page,'防火墙');
  await panel.getByLabel('远端 sudo 密码').fill('wrong-'+secret);await button(panel,'读取规则').click();
  await panel.getByRole('alert').filter({hasText:'sudo 密码错误'}).waitFor();
  assert.equal(await panel.getByLabel('远端 sudo 密码').inputValue(),'');
  await panel.screenshot({path:path.join(shots,'password-retry.png')});
  await panel.getByLabel('远端 sudo 密码').fill(secret);await button(panel,'读取规则').click();
  await row(22).waitFor();assert.equal(await row(8087).count(),0);assert.match(await panel.innerText(),/tester@firewall-b/);
  await panel.screenshot({path:path.join(shots,'host-b.png')});await button(panel,'关闭').click();
  await page.locator('#'+tabA).click();await openTerminalTool(page,'防火墙');await button(row(8087),'撤销').click();
  await button(panel,'确认撤销').click();await panel.getByRole('status').filter({hasText:'已执行撤销'}).waitFor();await row(8087).waitFor({state:'detached'});
  await blocked(a.probe);await blocked(b.probe);
  await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo draft');
  for(const [tab,target] of [[tabA,a],[tabB,b]]){
    await page.locator('#'+tab).click();await editor.fill('echo $$ > /tmp/after-firewall');await editor.press('Enter');
    await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('group',{name:'echo $$ > /tmp/after-firewall',exact:true}).getByLabel('退出 0').waitFor();
    assert.equal(run(target.id,'cat','/tmp/original-shell'),run(target.id,'cat','/tmp/after-firewall'));
  }
  await page.locator('#'+tabA).click();
  await openTerminalTool(page,'防火墙');
  await button(panel,'放行端口').click();await panel.getByLabel('端口',{exact:true}).fill('4040');
  await panel.getByLabel('协议',{exact:true}).selectOption('udp');await panel.getByLabel('来源地址').fill('192.0.2.0/24');
  await button(panel,'核对规则').click();await button(panel,'确认放行').click();
  const scoped=panel.getByRole('row').filter({hasText:'4040/udp'});
  await scoped.waitFor();assert.match(await scoped.innerText(),/192\.0\.2\.0\/24/);
  await button(scoped,'撤销').click();await button(panel,'确认撤销').click();
  await panel.getByRole('status').filter({hasText:'已执行撤销'}).waitFor();
  assert.doesNotMatch(run(a.id,'ufw','show','added'),/4040/);
  await button(panel,'关闭').click();
  for(const [canonical,alias,port] of [['192.0.2.0/24','192.0.2.91/24','4050'],['2001:db8::1','2001:0db8::1','4051']]){
    run(a.id,'ufw','deny','from',canonical,'to','any','port',port,'proto','tcp');
    const before=run(a.id,'ufw','show','added');
    await openTerminalTool(page,'防火墙');
    await button(panel,'放行端口').click();await panel.getByLabel('端口',{exact:true}).fill(port);
    await panel.getByLabel('来源地址').fill(alias);await button(panel,'核对规则').click();
    await button(panel,'确认放行').click();await panel.getByRole('alert').filter({hasText:'已存在相同目标'}).waitFor();
    const existing=panel.getByRole('row').filter({hasText:port+'/tcp'});
    await existing.waitFor();assert.match(await existing.innerText(),/DENY/);
    assert.equal(await panel.getByLabel('来源地址').inputValue(),alias);
    assert.equal(run(a.id,'ufw','show','added'),before);
    if(port==='4050')await panel.screenshot({path:path.join(shots,'rule-conflict.png')});
    await button(panel,'关闭').click();
  }
  run(a.id,'ufw','disable');
  run(a.id,'nft','add','table','inet','fixture');
  run(a.id,'nft','add','chain','inet','fixture','input','{ type filter hook input priority 0; policy accept; }');
  run(a.id,'nft','add','rule','inet','fixture','input','ip','saddr','192.0.2.7','tcp','dport','8087','accept');
  await openTerminalTool(page,'防火墙');
  await panel.getByText('nftables 生效规则',{exact:true}).waitFor();
  assert.match(await panel.locator('pre').innerText(),/192.0.2.7 tcp dport 8087 accept/);
  assert.equal(await button(panel,'放行端口').count(),0);
  await button(panel,'关闭').click();
  docker('exec','-d',a.id,'firewalld','--nofork','--nopid');
  run(a.id,'sh','-ec','for i in $(seq 1 40); do if firewall-cmd --state; then exit 0; fi; sleep 0.25; done; exit 1');
  run(a.id,'firewall-cmd','--zone=public','--add-port=8087/tcp');
  await openTerminalTool(page,'防火墙');
  await panel.getByText('firewalld 运行时配置',{exact:true}).waitFor();
  assert.match(await panel.locator('pre').innerText(),/public[\s\S]*8087\/tcp/);
  assert.equal(await button(panel,'放行端口').count(),0);
  await panel.screenshot({path:path.join(shots,'firewalld.png')});await button(panel,'关闭').click();
  console.log(JSON.stringify({port:8087,initial:'both blocked',cancel:'A blocked',allow:'A HTTP 200, B blocked',remove:'both blocked',originalShellPids:[a,b].map(t=>run(t.id,'cat','/tmp/after-firewall')),sudo:'host B'}));
} catch(reason) {if(page)console.error((await page.locator('body').innerText()).slice(-2400));throw reason;}
finally{
  try{if(app){const closing=app.close();await button(page,'停止并退出').click({timeout:2500}).catch(()=>{});await closing;}}
  finally{for(const id of containers)docker('stop','-t','0',id);await rm(root,{recursive:true,force:true});}
}
