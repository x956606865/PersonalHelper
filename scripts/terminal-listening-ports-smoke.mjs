import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-listeners-');
const forward=process.argv.includes('--forward');
const shots=path.resolve('docs/plans/assets/macos-terminal',forward?'listening-port-forward':'listening-ports');
const local=createServer((_req,res)=>res.end('LOCAL'));
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let container,app,page;
try {
  await new Promise((resolve,reject)=>local.once('error',reject).listen(3000,'127.0.0.1',resolve));
  await mkdir(shots,{recursive:true});
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',root+'/key']);
  container=docker('run','--rm','-d','-p','127.0.0.1::22','reipanel-ssh-smoke:local',
    ...(forward?['sh','-ec','ssh-keygen -A && exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=no -o AllowTcpForwarding=local -o PermitOpen=127.0.0.1:3000']:[]));
  const run=(...args)=>docker('exec',container,...args);
  const key=run('sh','-ec','for n in $(seq 1 50); do [ -s /etc/ssh/ssh_host_ed25519_key.pub ] && break; sleep 0.1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  execFileSync('docker',['exec','-i',container,'sh','-c','cat > /home/tester/.ssh/authorized_keys && chown -R tester:tester /home/tester/.ssh'],{input:await readFile(root+'/key.pub')});
  // nc starts this HTTP responder for each incoming connection.
  execFileSync('docker',['exec','-i',container,'sh','-c','cat > /tmp/reply && chmod 755 /tmp/reply'],{input:`#!/bin/sh
while IFS= read -r line; do [ "$line" = "$(printf '\\r')" ] && break; done
printf 'HTTP/1.0 200 OK\\r\\nContent-Length: 6\\r\\nConnection: close\\r\\n\\r\\nREMOTE'
`});
  docker('exec','-d','-u','tester',container,'sh','-c','echo $$ > /tmp/test-listener.pid; exec nc -lk -s 0.0.0.0 -p 3000 -e /tmp/reply');
  const port=Number(docker('port',container,'22/tcp').split(':').at(-1));
  const config=root+'/config';
  await writeFile(root+'/known_hosts','[127.0.0.1]:'+port+' '+key+'\n');
  await writeFile(config,'Host qa-ports\n HostName 127.0.0.1\n User tester\n IdentityFile '+root+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  const remotePid=run('cat','/tmp/test-listener.pid');
  assert.match(docker('exec','-u','tester',container,'netstat','-lntp'),new RegExp('0\\.0\\.0\\.0:3000\\s+.*LISTEN\\s+'+remotePid+'/nc'));
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(15000);
  await button(page,'终端').click();
  await page.evaluate(profile=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([profile])),{name:'QA 端口',target:'tester@qa-ports',port,config});
  const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('echo local-draft');
  const localTab=await page.locator('.terminal-tab[aria-selected=true]').getAttribute('id');
  const panel=page.getByRole('dialog',{name:'监听端口'}),search=panel.getByRole('searchbox');
  const open=async()=>{await openTerminalTool(page,'监听端口');await search.fill('3000');};
  const row=panel.getByRole('row').filter({has:page.getByRole('cell',{name:'3000',exact:true})});
  async function verify(address,name,pid) {
    await row.getByRole('cell',{name:String(pid),exact:true}).waitFor();
    assert.deepEqual((await row.getByRole('cell').allTextContents()).slice(0,4),['3000',address,name,String(pid)]);
  }
  await open();await panel.getByText('本机 Mac',{exact:true}).waitFor();
  await verify('127.0.0.1','node',process.pid);
  assert.equal(await button(panel,'转发到本机').count(),0);
  if(!forward)await panel.screenshot({path:shots+'/mac.png',animations:'disabled'});
  await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo local-draft');
  await openTerminalTool(page,'SSH 主机');await button(page,'连接 QA 端口').click();
  await editor.fill('echo remote-draft');
  await open();await panel.locator('header strong').filter({hasText:/qa-ports/}).waitFor();
  await verify('0.0.0.0','nc',remotePid);await search.fill('nc');await verify('0.0.0.0','nc',remotePid);await search.fill('3000');
  await panel.screenshot({path:shots+'/ssh.png',animations:'disabled'});
  if(forward){
    const tunnel=page.getByRole('dialog',{name:'SSH 隧道',exact:true});
    const localUrl='http://127.0.0.1:3000',forwardUrl='http://127.0.0.1:13000';
    const body=async url=>(await fetch(url,{signal:AbortSignal.timeout(2000)})).text();
    const closed=()=>assert.rejects(()=>body(forwardUrl),err=>err.cause?.code==='ECONNREFUSED');
    await button(row,'转发到本机').click();
    await tunnel.locator('.tunnel-host').filter({hasText:'tester@qa-ports:'+port}).waitFor();
    assert.equal(await tunnel.getByLabel('远端目标地址').inputValue(),'127.0.0.1');
    assert.equal(await tunnel.getByLabel('远端端口').inputValue(),'3000');
    assert.equal(await tunnel.getByLabel('本机端口').inputValue(),'3000');
    await tunnel.getByLabel('本机端口').fill('13000');
    await tunnel.getByText('当前连接尚无端口转发。').waitFor();
    await closed();
    await tunnel.screenshot({path:shots+'/confirm.png',animations:'disabled'});
    await button(tunnel,'开启转发').click();await tunnel.getByText('监听中',{exact:true}).waitFor();
    assert.equal(await body(forwardUrl),'REMOTE');assert.equal(await body(localUrl),'LOCAL');
    await tunnel.screenshot({path:shots+'/running.png',animations:'disabled'});
    await button(tunnel,'关闭').click();
    await openTerminalTool(page,'SSH 隧道');
    await button(tunnel,'停止').click();await tunnel.getByText('已停止',{exact:true}).waitFor();
    await closed();assert.equal(await body(localUrl),'LOCAL');
    assert.equal(run('wget','-T','2','-qO-','http://127.0.0.1:3000'),'REMOTE');
    await button(tunnel,'关闭').click();assert.equal(await editor.inputValue(),'echo remote-draft');
    console.log('13000 refused before start, returned REMOTE while running, refused after stop; both original services still responded.');
    await open();
  }
  run('kill','-TERM',remotePid);
  assert.doesNotMatch(run('netstat','-lntp'),/:3000\s/);
  await button(panel,'刷新监听端口').click();await panel.getByText('没有匹配的监听端口').waitFor();
  if(!forward)await panel.screenshot({path:shots+'/stopped.png',animations:'disabled'});
  await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo remote-draft');
  await page.locator('[id="'+localTab+'"]').click();await open();await verify('127.0.0.1','node',process.pid);
  assert.equal(await (await fetch('http://127.0.0.1:3000')).text(),'LOCAL');
  console.log(JSON.stringify({mac:process.pid,ssh:remotePid,stopped:true,localResponse:'LOCAL'}));
} finally {
  try{if(app){const closing=app.close();await button(page,'停止并退出').click({timeout:2000}).catch(()=>{});await closing;}}
  finally{local.close();if(container)docker('stop','-t','1',container);await rm(root,{recursive:true,force:true});}
}
