import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-ssh-profiles-');
const profile=path.join(root,'profile'), config=path.join(root,'ssh_config'), identity=path.join(root,'client key');
const cert=path.join(root,'issued certificate.pub'), ca=path.join(root,'test-ca');
const password=randomBytes(20).toString('base64url');
const managedKeys=process.argv.includes('--managed-keys');
const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve(managedKeys?'docs/plans/assets/connection-import':'docs/plans/assets/macos-terminal/ssh-profiles');
const executablePath=path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
let app,page,container;
const button=name=>page.getByRole('button',{name,exact:true});
const field=name=>page.getByLabel(name,{exact:true});
const openList=()=>openTerminalTool(page,'SSH 主机');
const shot=name=>(!managedKeys || name==='certificate') && !process.argv.includes('--native-shell') && page.getByRole('dialog').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
async function launch() {
  app=await _electron.launch({executablePath,args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config,identity,cert]);
  page=await app.firstWindow(); page.setDefaultTimeout(15000); await page.emulateMedia({reducedMotion:'reduce'});
  await button('终端').click();
}
async function quit() {
  if (!app) return;
  const closing=app.close();
  await button('停止并退出').click({timeout:3500}).catch(()=>{});
  await closing; app=undefined;
}
async function newProfile(name,port) {
  await button('新增连接').click();
  await field('连接名称').fill(name);
  await field('主机地址或 SSH 别名').fill('fixture');
  await field('端口').fill(String(port));
  await field('账号').fill('tester');
}
async function advanced() {
  await page.locator('.ssh-advanced summary').click();
  await field('配置文件路径').fill(config);
}
async function connected(name,marker) {
  await page.getByRole('tab',{name,exact:true,selected:true}).waitFor();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  const editor=pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.waitFor();
  const command='print '+marker+'-$USER';
  await editor.fill(command); await editor.press('Enter');
  const block=pane.getByRole('group',{name:command,exact:true}); await block.getByLabel('退出 0').waitFor();
  await pane.getByText(marker+'-tester',{exact:true}).first().waitFor();
}
try {
  await mkdir(shots,{recursive:true});
  await writeFile(path.join(root,'.zshrc'),"PROMPT='local %~ %# '\n");
  for (const file of [identity,ca]) execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',file]);
  execFileSync('ssh-keygen',['-q','-s',ca,'-I','workbench-fixture','-n','tester','-V','-5m:+1h',identity+'.pub']);
  await rename(identity+'-cert.pub',cert);
  container=docker('run','--rm','-d','-p','127.0.0.1::22','reipanel-ssh-smoke:local','sh','-ec',
    'ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=no -o TrustedUserCAKeys=/etc/ssh/test-ca.pub');
  const port=Number(docker('port',container,'22/tcp').split(':').at(-1));
  const input=(data,...args)=>execFileSync('docker',['exec','-i',container,...args],{input:data});
  input('tester:'+password+'\n','chpasswd');
  input(await readFile(ca+'.pub'),'sh','-c','cat >/etc/ssh/test-ca.pub');
  await writeFile(config,'Host fixture\n HostName 127.0.0.1\n StrictHostKeyChecking ask\n UserKnownHostsFile '+root+'/known_hosts\n');
  await launch();
  await page.evaluate(({port,config})=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([{target:'tester@legacy',port,config}])),{port,config});
  await openList(); await button('连接 tester@legacy:'+port).waitFor();
  await newProfile('开发环境',port); await field('密码').fill(password); await advanced();
  await shot('password'); await button('保存连接').click(); await button('连接 开发环境').waitFor();
  await newProfile('签名证书',port); await page.getByRole('radio',{name:'密钥 / 证书'}).check();
  await field('私钥文件').fill(identity); await field('OpenSSH 证书').fill(cert); await advanced();
  await shot('certificate'); await button('保存连接').click(); await button('连接 签名证书').waitFor();
  await button('编辑 开发环境').click(); await field('连接名称').fill('开发服务器');
  assert.equal(await field('密码').inputValue(),''); await button('保存连接').click();
  await field('搜索 SSH 主机').fill('开发'); assert.equal(await button('连接 签名证书').count(),0);
  await button('连接 开发服务器').waitFor();
  await field('搜索 SSH 主机').fill(''); await shot('list');
  const saved=await page.evaluate(()=>localStorage.getItem('reipanel.ssh.hosts'));
  assert.ok(!saved.includes(password)); const id=JSON.parse(saved).find(h=>h.name==='开发服务器').auth.credential;
  if(managedKeys){
    const auth=JSON.parse(saved).find(h=>h.name==='签名证书').auth;
    for(const [source,copy] of [[identity,auth.identity],[cert,auth.certificate]]){
      assert.equal(path.dirname(copy),path.join(profile,'ssh-key-files'));
      assert.deepEqual(await readFile(copy),await readFile(source));
      assert.equal((await stat(copy)).mode & 0o777,0o600);
      await rename(source,source+'.moved');
    }
    assert.equal((await stat(path.join(profile,'ssh-key-files'))).mode & 0o777,0o700);
  }
  const sealed=await readFile(path.join(profile,'ssh-credentials',id));
  assert.ok(!sealed.includes(password));
  await button('连接 开发服务器').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  await page.waitForFunction(()=>document.querySelector('.terminal-pane[data-focused=true]')?.textContent.includes('fingerprint'));
  const tty=pane.locator('.xterm-helper-textarea'); await tty.focus(); await page.keyboard.type('yes'); await page.keyboard.press('Enter');
  await connected('开发服务器','PASSWORD');
  await quit(); await launch(); await openList(); await button('连接 开发服务器').click();
  await connected('开发服务器','REOPENED');
  await openList(); await button('连接 签名证书').click(); await connected('签名证书','CERT');
  const updatedPassword=randomBytes(20).toString('base64url');
  input('tester:'+updatedPassword+'\n','chpasswd');
  await rm(path.join(profile,'ssh-credentials',id));
  await openList(); await button('编辑 开发服务器').click(); await field('密码').fill(updatedPassword);
  await button('保存连接').click(); await button('连接 开发服务器').click(); await connected('开发服务器','ROTATED');
  const credentials=await readdir(path.join(profile,'ssh-credentials'));
  assert.deepEqual(credentials,[id]);
  input(await readFile(identity+'.pub'),'sh','-c','cat >/home/tester/.ssh/authorized_keys');
  if(managedKeys)await rename(identity+'.moved',identity);
  await openList(); await newProfile('普通私钥',port); await page.getByRole('radio',{name:'密钥 / 证书'}).check();
  await field('私钥文件').fill(identity); await advanced(); await button('保存连接').click();
  await button('连接 普通私钥').click(); await connected('普通私钥','PUBLIC_KEY');
  const logs=spawnSync('docker',['logs',container],{encoding:'utf8'});
  assert.equal(logs.status,0);
  const lines=logs.stderr+logs.stdout;
  assert.equal((lines.match(/Accepted password for tester/g)??[]).length,3);
  assert.match(lines,/Accepted publickey for tester.*CERT/);
  assert.match(lines,/Accepted publickey for tester.*ssh2: ED25519 SHA256:/);
  await openList(); await button('移除 开发服务器').click(); await button('确认移除').click();
  await button('连接 开发服务器').waitFor({state:'detached'}); await button('连接 签名证书').waitFor();
  assert.deepEqual(await readdir(path.join(profile,'ssh-credentials')),[]);
  await quit(); await launch(); await openList(); await button('连接 签名证书').waitFor();
  assert.equal(await button('连接 开发服务器').count(),0);
  if (process.argv.includes('--native-shell')) {
    const title='签名证书';
    const samePane=page.locator('.terminal-pane[data-focused=true]:visible');
    const offer=samePane.getByRole('region',{name:'安装远端 zsh'});
    const isInstalled=()=>docker('exec',container,'sh','-c','command -v zsh || :')!=='';
    const sessionCount=()=>{
      const logs=spawnSync('docker',['logs',container],{encoding:'utf8'});
      assert.equal(logs.status,0);
      return (logs.stderr.match(/Accepted publickey for tester/g)??[]).length;
    };
    const expectedBash = 'shell=bash cwd=/tmp user=tester';
    const tty=samePane.locator('.xterm-helper-textarea');
    const typeCommand=async command=>{await tty.focus(); await page.keyboard.type(command); await page.keyboard.press('Enter');};
    const evidence=path.resolve('docs/plans/assets/macos-terminal/ssh-install');
    await mkdir(evidence,{recursive:true});
    docker('exec',container,'sh','-ec',
      "sed -i '/^tester:/s@/bin/zsh$@/bin/sh@' /etc/passwd && apk add --no-cache sudo && apk del zsh && ! command -v zsh");
    input('tester ALL=(root) /sbin/apk add zsh\n','sh','-ec','cat >/etc/sudoers.d/ssh-fixture; chmod 440 /etc/sudoers.d/ssh-fixture');
    await button('连接 '+title).click();
    await offer.waitFor(); assert.equal(await offer.locator('code').innerText(),'sudo apk add zsh');
    assert.equal(isInstalled(),false);
    await offer.screenshot({path:path.join(evidence,'offer.png'),animations:'disabled'});
    const basicLogins=sessionCount();
    await offer.getByRole('button',{name:'使用 Bash'}).click();
    await samePane.getByText(/使用远端原生终端/).first().waitFor();
    assert.equal(await samePane.getByRole('textbox',{name:'命令编辑器'}).count(),0);
    await typeCommand('cd /tmp'); await typeCommand('test -n "$BASH_VERSION" && echo "shell=bash cwd=$PWD user=$(id -un)"');
    await samePane.getByText(expectedBash,{exact:true}).first().waitFor();
    assert.equal(isInstalled(),false); assert.equal(sessionCount(),basicLogins);
    await samePane.screenshot({path:path.join(evidence,'bash.png'),animations:'disabled'});

    // A failed or interrupted install should leave a usable shell in the original tab.
    await openList(); await button('连接 '+title).click(); await offer.waitFor();
    const interruptedLogins=sessionCount();
    await offer.getByRole('button',{name:'安装并重连'}).click();
    await samePane.getByText(/password for tester/i).first().waitFor();
    await tty.focus(); await page.keyboard.press('Control+c');
    await samePane.getByText(/zsh 未安装成功/).first().waitFor();
    await typeCommand('echo "fallback: $(id -un)"');
    await samePane.getByText('fallback: tester',{exact:true}).first().waitFor();
    assert.equal(isInstalled(),false); assert.equal(sessionCount(),interruptedLogins);

    await openList(); await button('连接 '+title).click(); await offer.waitFor();
    const oldId=await samePane.getAttribute('data-session-id'), oldTabCount=await page.getByRole('tab').count();
    const beforeInstall=sessionCount();
    await offer.getByRole('button',{name:'安装并重连'}).click();
    await samePane.getByText(/password for tester/i).first().waitFor();
    await tty.focus(); await page.keyboard.type(updatedPassword); await page.keyboard.press('Enter');
    await samePane.getByRole('textbox',{name:'命令编辑器'}).waitFor({timeout:120000});
    await connected(title,'RECONNECTED');
    assert.equal(isInstalled(),true); assert.equal(sessionCount(),beforeInstall+1);
    assert.equal(await samePane.getAttribute('data-session-id'),oldId); assert.equal(await page.getByRole('tab').count(),oldTabCount);
    assert.ok(!(await samePane.innerText()).includes(updatedPassword));
    await samePane.screenshot({path:path.join(evidence,'reconnected.png'),animations:'disabled'});
    console.log('SSH zsh setup passed: decline to Bash, interrupted sudo to Bash, approved package installation and exactly one reconnect in the original pane, zsh editor and command blocks working.');
  }
  console.log('Packaged SSH profiles passed: legacy list, save, edit, search, host fingerprint, password logins across restart and after rotation, raw key and CA certificate logins, persistent deletion and credential removal.');
} catch (err) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).replaceAll(password,'[redacted]').slice(-1600));
  throw err;
} finally {
  try { await quit(); } finally { if(container) docker('stop','-t','1',container); await rm(root,{recursive:true,force:true}); }
}
