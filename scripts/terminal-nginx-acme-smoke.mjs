import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function runAcme({existingApp,pebble}) {
  assert.ok(pebble,'Set REI_TEST_PEBBLE_BIN to a Linux Pebble binary matching the SSH fixture architecture.');
  const tmp=await mkdtemp('/private/tmp/rei-nginx-acme-');
  const shots=process.env.REI_TEST_SCREENSHOTS || path.resolve('docs/plans/assets/macos-terminal/nginx-https');
  const restrictPath=process.argv.includes('--sudo-path');
  const user=restrictPath?'tester':'root';
  const domain='cert.reipanel.test';
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
  let container,app;
  const host=(...args)=>docker('exec',container,...args);
  const put=(name,value)=>execFileSync('docker',['exec','-i',container,'sh','-c','cat > "$1"','--',name],{input:value});
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const cert='/etc/letsencrypt/live/'+domain+'/cert.pem';
  const fingerprint=()=>host('openssl','x509','-in',cert,'-noout','-fingerprint','-sha256');
  const served=()=>host('sh','-ec','openssl s_client -connect 127.0.0.1:443 -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256','--',domain);
  async function retry(check){
    for(let i=0;;i++){try{return await check();}catch(error){if(i>=60)throw error;await sleep(250);}}
  }
  try {
    await mkdir(shots,{recursive:true});
    const image=process.env.REI_TEST_SSH_IMAGE || 'reipanel-ssh-draft-smoke:local';
    execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(tmp,'key')]);
    container=docker('run','--rm','-d','-p','127.0.0.1::22','--add-host',domain+':127.0.0.1',
      '--add-host','acme-v02.api.letsencrypt.org:127.0.0.1','--add-host','acme-staging-v02.api.letsencrypt.org:127.0.0.1',
      image,'sh','-ec','passwd -d root >/dev/null; mkdir -p -m 700 /root/.ssh; ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=prohibit-password');
    await retry(()=>host('test','-s','/etc/ssh/ssh_host_ed25519_key.pub'));
    const port=docker('port',container,'22/tcp').split(':').at(-1);
    put('/root/.ssh/authorized_keys',await readFile(path.join(tmp,'key.pub')));host('chmod','600','/root/.ssh/authorized_keys');
    await writeFile(path.join(tmp,'known_hosts'),'[127.0.0.1]:'+port+' '+host('cat','/etc/ssh/ssh_host_ed25519_key.pub')+'\n');
    const config=path.join(tmp,'ssh_config');
    await writeFile(config,'Host acme-fixture\n HostName 127.0.0.1\n IdentityFile '+tmp+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+tmp+'/known_hosts\n');
    host('apk','add','--no-cache','nginx','openssl','curl','ca-certificates');
    if(restrictPath){
      host('apk','add','--no-cache','sudo');
      host('mkdir','-p','/home/tester/.ssh');
      host('cp','/root/.ssh/authorized_keys','/home/tester/.ssh/authorized_keys');
      host('chown','-R','tester:tester','/home/tester/.ssh');
      put('/etc/sudoers.d/qa-certbot','Defaults:tester secure_path="/usr/sbin:/usr/bin:/sbin:/bin"\ntester ALL=(root) NOPASSWD: ALL\n');
      host('chmod','440','/etc/sudoers.d/qa-certbot');
    }
    host('mkdir','-p','/etc/letsencrypt','/srv/site');
    put('/srv/site/index.html','ACME FIXTURE');
    put('/etc/letsencrypt/cli.ini','server = https://localhost:14000/dir\n');
    docker('cp',pebble,container+':/tmp/pebble');
    host('openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','2','-subj','/CN=localhost',
      '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE','-keyout','/tmp/acme.key','-out','/usr/local/share/ca-certificates/acme.crt');
    host('update-ca-certificates');
    put('/tmp/pebble.json',JSON.stringify({pebble:{listenAddress:'127.0.0.1:14000',managementListenAddress:'127.0.0.1:15000',
      certificate:'/usr/local/share/ca-certificates/acme.crt',privateKey:'/tmp/acme.key',httpPort:80,tlsPort:443,
      retryAfter:{authz:1,order:1},profiles:{default:{description:'Local fixture',validityPeriod:86400}}}}));
    docker('exec','-d','-e','PEBBLE_VA_NOSLEEP=1','-e','PEBBLE_WFE_NONCEREJECT=0','-e','PEBBLE_AUTHZREUSE=0',container,
      'sh','-c','exec /tmp/pebble -config /tmp/pebble.json >/tmp/pebble.log 2>&1');
    await retry(()=>host('curl','-fsS','https://localhost:14000/dir'));
    put('/usr/local/share/ca-certificates/site-root.crt',host('curl','-fsS','https://localhost:15000/roots/0')+'\n');
    host('update-ca-certificates');
    await writeFile(path.join(tmp,'.zshrc'),"PROMPT='local %~ %# '\n");
    app=existingApp ?? await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
      args:['--core-user-data='+path.join(tmp,'profile'),'--use-mock-keychain'],env:{...process.env,HOME:tmp,ZDOTDIR:tmp}});
    await permitFixtureSshFiles(app,[config]);
    const page=await app.firstWindow();
    page.setDefaultTimeout(30000);await page.emulateMedia({reducedMotion:'reduce'});
    await button(page,'终端').click();
    if(!await page.getByRole('tab').count())await button(page,'新建终端').first().click();
    await openTerminalTool(page,'SSH 主机');await button(page,'新增连接').click();
    await page.getByRole('radio',{name:'SSH 配置'}).check();
    await page.getByLabel('主机地址或 SSH 别名').fill(user+'@acme-fixture');
    await page.getByLabel('端口',{exact:true}).fill(port);await page.getByLabel('配置文件路径',{exact:true}).fill(config);
    await button(page,'保存连接').click();await button(page,'连接 '+user+'@acme-fixture:'+port).click();
    const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
    await editor.fill('pwd');await editor.press('Enter');await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
    await openTerminalTool(page,'Nginx 管理');
    const panel=page.getByRole('dialog',{name:'Nginx 管理',exact:true});
    await panel.getByLabel('域名',{exact:true}).fill(domain);
    await panel.getByLabel('站点类型').selectOption('static');await panel.getByLabel('站点目录').fill('/srv/site');
    async function applySite() {
      await button(panel,'预览配置').click();await button(panel,'检查并应用').click();await panel.getByText('配置已应用',{exact:false}).or(panel.getByText(/test is successful/)).first().waitFor();
    }
    await applySite();
    await button(panel,'证书').click();await button(panel,'安装 Certbot').click();
    await panel.getByLabel('联系邮箱').waitFor({timeout:360000});
    if(restrictPath){
      host('mv','/usr/bin/certbot','/usr/local/bin/certbot');
      assert.equal(host('su','-s','/bin/sh','tester','-c','sudo -n sh -c \'command -v certbot || true\''),'');
    }
    await panel.getByLabel('联系邮箱').fill('qa@example.test');
    assert.equal(await button(panel,'申请证书').isDisabled(),true);
    await panel.getByRole('checkbox',{name:/同意/}).check();
    host('test','!','-e',cert);
    await panel.screenshot({path:path.join(shots,'acme-request.png')});
    await button(panel,'申请证书').click();
    await button(panel,'用于此站点').waitFor({timeout:90000});
    assert.match(host('cat','/var/log/nginx/reipanel-'+domain+'.access.log'),/GET \/\.well-known\/acme-challenge\/[^ ]+ HTTP\/1\.1" 200/);
    const first=fingerprint();
    await button(panel,'用于此站点').click();
    assert.equal(await panel.getByLabel('监听端口').inputValue(),'443');
    await applySite();
    assert.equal(host('curl','-fsS','https://'+domain+'/'),'ACME FIXTURE');
    assert.equal(served(),first);
    await button(panel,'证书').click();await panel.getByLabel('站点正在提供的证书').waitFor();
    await panel.screenshot({path:path.join(shots,'acme-served.png')});
    await button(panel,'续期证书').click();
    await panel.getByText('续期检查已完成，证书到期时间未变。').waitFor();
    assert.equal(fingerprint(),first);assert.equal(served(),first);
    // The application's renewal policy stays at its normal default. Only this disposable CA
    // fixture advances renewal eligibility to exercise rotation without waiting for expiry.
    put('/etc/letsencrypt/cli.ini','server = https://localhost:14000/dir\nforce-renewal = true\n');
    await button(panel,'续期证书').click();
    await retry(()=>{assert.notEqual(fingerprint(),first);assert.equal(served(),fingerprint());});
    assert.equal(host('curl','-fsS','https://'+domain+'/'),'ACME FIXTURE');
    await button(panel,'刷新证书').waitFor();await retry(()=>button(panel,'刷新证书').isEnabled().then(ok=>assert.ok(ok)));
    console.log(JSON.stringify({certbot:host('certbot','--version'),first,renewed:fingerprint(),http01:true,https:'ACME FIXTURE'}));
  } catch(error) {
    if(container){for(const file of ['/tmp/pebble.log','/var/log/letsencrypt/letsencrypt.log']){
      try{console.error(host('tail','-15',file));}catch{}}}
    if(app)try{console.error((await (await app.firstWindow()).locator('.nginx-panel').innerText()).slice(-2200));}catch{}
    throw error;
  } finally {
    try {
      if(existingApp){
        const page=await existingApp.firstWindow();
        await button(page.getByRole('dialog',{name:'Nginx 管理',exact:true}),'关闭').click({timeout:3000}).catch(()=>{});
      } else if(app){
        const page=await app.firstWindow();
        const closing=app.close();
        await button(page,'停止并退出').click({timeout:3000}).catch(()=>{});
        await closing;
      }
    } finally {
      if(container)docker('rm','-f',container);
      await rm(tmp,{recursive:true,force:true,maxRetries:3});
    }
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  await runAcme({pebble:process.env.REI_TEST_PEBBLE_BIN || process.argv[2]});
}
