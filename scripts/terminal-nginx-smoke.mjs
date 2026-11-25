import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-nginx-');
const shots=process.env.REI_TEST_SCREENSHOTS || path.resolve('docs/plans/assets/macos-terminal/nginx');
const image=process.env.REI_TEST_SSH_IMAGE || 'reipanel-ssh-draft-smoke:local';
const domain='payments.test',port=8087,upstream='http://127.0.0.1:9342';
const sudoTest=process.argv.includes('--sudo'),user=sudoTest?'tester':'root';
const password=randomUUID();
const site='/etc/nginx/http.d/reipanel-'+domain+'.conf';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
let container,app,page;
const remote=(...args)=>docker('exec',container,...args);
const put=(file,contents)=>execFileSync('docker',['exec','-i',container,'sh','-c','cat > "$1"','--',file],{input:contents});
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const save=(scope,name)=>!sudoTest || name==='sudo-apply' ? scope.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'}) : undefined;
async function sudoPassword(panel,label) {
  const terminal=panel.getByRole('textbox',{name:label});
  await panel.locator('.agent-tool-pty').filter({hasText:/password for tester/i}).waitFor();
  if(label==='Nginx 配置终端' && !await panel.getByRole('button',{name:domain,exact:true}).count())await save(panel,'sudo-apply');
  await terminal.pressSequentially(password);await terminal.press('Enter');
}

async function localConfiguration(){
  const hashes={};
  for(const base of ['/etc/nginx','/usr/local/etc/nginx','/opt/homebrew/etc/nginx']){
    for(const file of ['nginx.conf',...['http.d','conf.d','servers','sites-enabled'].map(dir=>dir+'/reipanel-'+domain+'.conf')]){
      const full=path.join(base,file);
      try{hashes[full]=createHash('sha256').update(await readFile(full)).digest('hex');}
      catch(e){if(e.code!=='ENOENT' && e.code!=='ENOTDIR')throw e;}
    }
  }
  return hashes;
}
async function retry(check,timeout=15000){
  const end=Date.now()+timeout;
  while(true){try{return await check();}catch(e){if(Date.now()>=end)throw e;await delay(250);}}
}
async function run(){
  await mkdir(shots,{recursive:true});
  const localBefore=await localConfiguration();
  await writeFile(path.join(root,'.zshrc'),"PROMPT='local %~ %# '\n");
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(root,'key')]);
  container=docker('run','--rm','-d','-p','127.0.0.1::22','-p','127.0.0.1::'+port,image,
    'sh','-ec','passwd -d root >/dev/null; mkdir -p -m 700 /root/.ssh; ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=prohibit-password');
  const sshPort=docker('port',container,'22/tcp').split(':').at(-1);
  const proxyPort=docker('port',container,port+'/tcp').split(':').at(-1);
  await retry(()=>remote('test','-s','/etc/ssh/ssh_host_ed25519_key.pub'));
  await writeFile(path.join(root,'known_hosts'),'[127.0.0.1]:'+sshPort+' '+remote('cat','/etc/ssh/ssh_host_ed25519_key.pub')+'\n');
  const config=path.join(root,'ssh_config');
  await writeFile(config,'Host nginx-fixture\n HostName 127.0.0.1\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  const userHome=sudoTest ? '/home/tester':'/root';
  put(userHome+'/.ssh/authorized_keys',await readFile(path.join(root,'key.pub')));
  remote('chown',user,userHome+'/.ssh/authorized_keys');remote('chmod','600',userHome+'/.ssh/authorized_keys');
  assert.equal(remote('sh','-c','if command -v nginx; then exit 1; fi'),'');
  if(sudoTest){
    if(process.env.REI_TEST_SUDO_APK){
      docker('cp',process.env.REI_TEST_SUDO_APK,container+':/tmp/sudo.apk');
      remote('apk','add','--no-network','/tmp/sudo.apk');
    }else remote('apk','add','--no-cache','sudo');
    execFileSync('docker',['exec','-i',container,'chpasswd'],{input:user+':'+password+'\n'});
    put('/etc/sudoers.d/fixture','tester ALL=(ALL) ALL\n');remote('chmod','440','/etc/sudoers.d/fixture');
  }
  // Optional mirror of the signed Alpine index and package for offline fixtures.
  if(process.env.REI_TEST_APK_REPOSITORY){
    docker('cp',process.env.REI_TEST_APK_REPOSITORY,container+':/tmp/nginx-repository');
    put('/etc/apk/repositories','/tmp/nginx-repository\n');
  }
  put('/tmp/upstream.cjs',`for (const port of [9342,9343]) require('node:http').createServer((req,res)=>{
    res.setHeader('X-Fixture-Port',port);
    if(req.url==='/upstream-failure')req.socket.destroy();else res.end('REMOTE');
  }).listen(port,'127.0.0.1');`);
  docker('exec','-d',container,'node','/tmp/upstream.cjs');
  await retry(()=>assert.equal(remote('wget','-qO-',upstream),'REMOTE'));
  const http=async(route='/')=>{
    const response=await fetch('http://127.0.0.1:'+proxyPort+route,{headers:{Host:domain}});
    return {status:response.status,body:await response.text(),upstreamPort:response.headers.get('x-fixture-port')};
  };
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,'profile'),'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);
  page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();
  if(!await page.getByRole('tab').count())await button(page,'新建终端').first().click();
  const localTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('echo local-draft');
  await openTerminalTool(page,'SSH 主机');await button(page,'新增连接').click();
  await page.getByRole('radio',{name:'SSH 配置'}).check();await page.getByLabel('主机地址或 SSH 别名').fill(user+'@nginx-fixture');
  await page.getByLabel('端口',{exact:true}).fill(sshPort);await page.getByLabel('配置文件路径',{exact:true}).fill(config);
  await button(page,'保存连接').click();await button(page,'连接 '+user+'@nginx-fixture:'+sshPort).click();
  await editor.fill('pwd');await editor.press('Enter');
  await page.getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
  await openTerminalTool(page,'Nginx 管理');
  const panel=page.getByRole('dialog',{name:'Nginx 管理',exact:true});
  await button(panel,'安装 Nginx').waitFor();assert.ok((await panel.innerText()).includes(user+'@nginx-fixture'));
  await save(panel,'install');await button(panel,'安装 Nginx').click();
  if(sudoTest)await sudoPassword(panel,'工具安装终端');
  const domainField=panel.getByLabel('域名',{exact:true});
  await domainField.waitFor({timeout:120000});
  const version=remote('sh','-c','nginx -v 2>&1');assert.match(version,/nginx\/[0-9]+/);
  const mainConfig=remote('sha256sum','/etc/nginx/nginx.conf');
  await domainField.fill(domain);await panel.getByLabel('监听端口',{exact:true}).fill(String(port));
  const upstreamField=panel.getByLabel('上游地址',{exact:true});await upstreamField.fill(upstream);
  await button(panel,'预览配置').click();await button(panel,'检查并应用').waitFor();
  assert.match(await panel.innerText(),/server_name payments.test/);assert.match(await panel.innerText(),/proxy_pass http:\/\/127\.0\.0\.1:9342/);
  remote('test','!','-e',site);await save(panel,'preview');
  await button(panel,'检查并应用').click();
  if(sudoTest)await sudoPassword(panel,'Nginx 配置终端');
  const originalResponse={status:200,body:'REMOTE',upstreamPort:'9342'};
  const updatedResponse={...originalResponse,upstreamPort:'9343'};
  await retry(async()=>assert.deepEqual(await http(),originalResponse));
  const probeStart=performance.now();
  await button(panel,'测试请求').click();await panel.getByLabel('测试结果').filter({hasText:'REMOTE'}).waitFor();
  const probeMs=Math.round(performance.now()-probeStart);
  assert.match(await panel.getByLabel('测试结果').innerText(),/200/);await save(panel,'request');
  const positive=await http('/log-evidence');assert.deepEqual(positive,originalResponse);
  if(sudoTest)remote('chmod','700','/var/log/nginx');
  async function logPassword(){
    const field=panel.getByLabel('sudo 密码',{exact:true});
    await field.fill(password);await button(panel,'读取日志').click();
  }
  await button(panel,'访问日志').click();
  if(sudoTest){
    await panel.getByLabel('sudo 密码',{exact:true}).waitFor();
    await panel.screenshot({path:path.join(shots,'sudo-log-prompt.png')});
    await logPassword();
  }
  await panel.getByLabel('访问日志内容').filter({hasText:'/log-evidence'}).waitFor();
  const failed=await http('/upstream-failure');assert.equal(failed.status,502);
  await button(panel,'错误日志').click();if(sudoTest)await logPassword();await panel.getByLabel('错误日志内容').filter({hasText:'/upstream-failure'}).waitFor();
  await save(panel,'error-log');
  if(sudoTest)await panel.screenshot({path:path.join(shots,'sudo-log-read.png')});
  await button(panel,'配置').click();await upstreamField.fill('http://127.0.0.1:9343');
  if(!sudoTest){
    // Simulate the recovery files left by a worker terminated during reload.
    const lock='/etc/nginx/http.d/.reipanel-nginx-lock';
    remote('mkdir','-m','700',lock);remote('cp',site,lock+'/previous');
    put(lock+'/owner','999999 payments.test\n');
    const before=remote('cat',site);
    await button(panel,'预览配置').click();await button(panel,'检查并应用').click();
    const problem=await panel.getByRole('alert').innerText();assert.ok(problem.includes(lock));assert.match(problem,/999999 payments.test/);
    assert.equal(remote('cat',lock+'/previous'),before);assert.equal(remote('cat',site),before);
    assert.deepEqual(await http(),originalResponse);
    remote('rm',lock+'/previous',lock+'/owner');remote('rmdir',lock);
    // Changing the draft enables a new preview following the manual recovery.
    await upstreamField.fill('http://127.0.0.1:9342');await upstreamField.fill('http://127.0.0.1:9343');
  }
  await button(panel,'预览配置').click();await button(panel,'检查并应用').click();
  if(sudoTest)await sudoPassword(panel,'Nginx 配置终端');
  await retry(async()=>assert.deepEqual(await http(),updatedResponse));
  const firstConfig=remote('sha256sum',site);
  const invalid='http://unresolvable-upstream.invalid:9342';
  // Deterministic DNS failure in the disposable host, including offline runs.
  put('/etc/resolv.conf','nameserver 127.0.0.1\noptions timeout:1 attempts:1\n');
  await upstreamField.fill(invalid);await button(panel,'预览配置').click();
  await button(panel,'检查并应用').click();
  if(sudoTest)await sudoPassword(panel,'Nginx 配置终端');
  const alert=sudoTest?panel.locator('.agent-tool-pty'):panel.getByRole('alert');await alert.filter({hasText:/host not found in upstream/i}).waitFor();
  assert.match(await alert.innerText(),/\.conf:\d+/);await alert.scrollIntoViewIfNeeded();
  await save(panel,'failed-validation');
  assert.equal(remote('sha256sum',site),firstConfig);assert.equal(remote('sha256sum','/etc/nginx/nginx.conf'),mainConfig);
  remote('nginx','-t');assert.deepEqual(await http(),updatedResponse);
  if(!sudoTest){
    // The upstream occupies port 9342. Syntax passes, but the master cannot
    // open this listening socket when reloading the candidate configuration.
    await upstreamField.fill('http://127.0.0.1:9343');
    await panel.getByLabel('监听端口',{exact:true}).fill('9342');
    await button(panel,'预览配置').click();await button(panel,'检查并应用').click();
    await panel.getByRole('alert').filter({hasText:/检查通过.*工作进程/}).waitFor();
    assert.equal(remote('sha256sum',site),firstConfig);assert.deepEqual(await http(),updatedResponse);
  }
  await button(panel,'关闭').click();await page.locator('#'+localTab).click();assert.equal(await editor.inputValue(),'echo local-draft');
  await openTerminalTool(page,'Nginx 管理');await panel.getByText('本机 Mac',{exact:true}).waitFor();
  await retry(async()=>assert.doesNotMatch(await panel.innerText(),/检测中/));
  assert.equal(await button(panel,domain).count(),0);await button(panel,'关闭').click();
  assert.deepEqual(await localConfiguration(),localBefore);
  console.log(JSON.stringify({user,version,site,sha256:firstConfig.split(' ')[0],validation:await http(),probeMs,accessLog:'/log-evidence',errorLog:'/upstream-failure',localConfigurationUnchanged:true}));
}
try{await run();}catch(e){if(page)console.error((await page.locator('body').innerText()).slice(-3500));throw e;}
finally{
  try{if(app){const closing=app.close();await button(page,'停止并退出').click({timeout:3000}).catch(()=>{});await closing;}}
  finally{if(container)docker('stop','-t','1',container);await rm(root,{recursive:true,force:true,maxRetries:3});}
}
