import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const temp=await mkdtemp('/private/tmp/rei-site-pair-');
const availability=process.argv.includes('--availability');
const pathProxy=process.argv.includes('--path-proxy');
const shots=path.resolve(process.env.REI_TEST_SCREENSHOTS || (availability || pathProxy ? path.join(temp,'regression-shots') : 'docs/plans/assets/macos-terminal/nginx-https'));
const domain='app.test',file='/etc/nginx/http.d/reipanel-app.test.conf';
const run=(cmd,args,input)=>execFileSync(cmd,args,{encoding:'utf8',input}).trim();
const docker=(...args)=>run('docker',args);
const exec=(host,...args)=>docker('exec',host.id,...args);
const put=(host,file,content)=>run('docker',['exec','-i',host.id,'sh','-c','cat > "$1"','sh',file],content);
const image=process.env.REI_TEST_SSH_IMAGE || 'reipanel-ssh-draft-smoke:local';
const hosts=[],config=path.join(temp,'ssh_config');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
let app,page,panel;
async function retry(fn) {
  const end=Date.now()+15000;
  for(;;){try{return await fn();}catch(error){if(Date.now()>end)throw error;await delay(200);}}
}
async function fixture(label){
  const id=docker('run','--rm','-d','-p','127.0.0.1::22',image,'sh','-ec',
    'passwd -d root >/dev/null; mkdir -p -m 700 /root/.ssh; ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=prohibit-password');
  const host={id,label,port:docker('port',id,'22/tcp').split(':').at(-1)};hosts.push(host);
  await retry(()=>exec(host,'test','-s','/etc/ssh/ssh_host_ed25519_key.pub'));
  put(host,'/root/.ssh/authorized_keys',await readFile(path.join(temp,'key.pub')));
  exec(host,'chmod','600','/root/.ssh/authorized_keys');
  exec(host,'apk','--timeout','12','add','--no-cache','curl','openssl','nginx');
  exec(host,'mkdir','-p','/srv/www/frontend','/tmp/server-keys');
  put(host,'/srv/www/frontend/index.html','SPA-'+label);
  put(host,'/srv/www/frontend/bundle.js','ASSET-'+label);
  put(host,'/tmp/node.cjs',`require('node:http').createServer((req,res)=>{
    if(req.url.split('?')[0].endsWith('/missing')){res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'NOT_FOUND',url:req.url}));}
    else res.end('NODE-${label} '+req.url);
  }).listen(3000,'127.0.0.1')`);
  docker('exec','-d',id,'node','/tmp/node.cjs');
  exec(host,'openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-subj','/CN='+domain+'/O=Fixture-'+label,'-addext','subjectAltName=DNS:'+domain,'-days','2','-keyout','/tmp/server-keys/server.key','-out','/tmp/server-keys/server.crt');
  exec(host,'sh','-ec','cat /tmp/server-keys/server.crt >> /etc/ssl/certs/ca-certificates.crt');
  exec(host,'openssl','ecparam','-name','prime256v1','-genkey','-noout','-out','/tmp/server-keys/wrong.key');
  return host;
}
async function connect(host){
  await openTerminalTool(page,'SSH 主机');await button(page,'新增连接').click();
  await page.getByRole('radio',{name:'SSH 配置'}).check();
  const alias='site-'+host.label.toLowerCase();
  await page.getByLabel('主机地址或 SSH 别名').fill('root@'+alias);await page.getByLabel('端口',{exact:true}).fill(host.port);
  await page.getByLabel('配置文件路径',{exact:true}).fill(config);await button(page,'保存连接').click();
  await button(page,'连接 root@'+alias+':'+host.port).click();
  const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('pwd');await editor.press('Enter');
  await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('group',{name:'pwd',exact:true}).getByLabel('退出 0').waitFor();
  host.tab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  await openTerminalTool(page,'Nginx 管理');await panel.getByLabel('域名',{exact:true}).waitFor();
}
const http=(host,route)=>exec(host,'curl','-sS','--noproxy','*','--resolve',domain+':80:127.0.0.1','-w','|%{http_code}','http://'+domain+route);
const https=(host,route)=>exec(host,'curl','-sS','--noproxy','*','--cacert','/tmp/server-keys/server.crt','--resolve',domain+':443:127.0.0.1','-w','|%{http_code}','https://'+domain+route);
async function capture(name){await panel.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function apply(){await button(panel,'预览配置').click();await button(panel,'检查并应用').click();}
try{
  await mkdir(shots,{recursive:true});run('ssh-keygen',['-q','-t','ed25519','-N','','-f',temp+'/key']);
  const a=await fixture('A'),b=await fixture('B');
  await writeFile(temp+'/known_hosts',hosts.map(h=>'[127.0.0.1]:'+h.port+' '+exec(h,'cat','/etc/ssh/ssh_host_ed25519_key.pub')).join('\n')+'\n');
  await writeFile(config,hosts.map(h=>'Host site-'+h.label.toLowerCase()+'\n HostName 127.0.0.1\n IdentityFile '+temp+'/key\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n UserKnownHostsFile '+temp+'/known_hosts').join('\n')+'\n');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+temp+'/profile','--use-mock-keychain'],env:{...process.env,HOME:temp,ZDOTDIR:temp}});
  await permitFixtureSshFiles(app,[config]);page=await app.firstWindow();page.setDefaultTimeout(20000);await page.emulateMedia({reducedMotion:'reduce'});
  await button(page,'终端').click();if(!await page.getByRole('tab').count())await button(page,'新建终端').first().click();
  panel=page.getByRole('dialog',{name:'Nginx 管理',exact:true});
  for(const h of hosts){
    await connect(h);
    await panel.getByLabel('域名',{exact:true}).fill(domain);
    await panel.getByLabel('站点类型').selectOption('static');
    await panel.getByLabel('站点目录').fill('/srv/www/frontend');
    await panel.getByRole('checkbox',{name:/单页应用回退/}).check();
    await button(panel,'预览配置').click();exec(h,'test','!','-e',file);
    await button(panel,'检查并应用').click();await button(panel,'测试请求').waitFor();
    assert.equal(http(h,'/users/42'),'SPA-'+h.label+'|200');assert.equal(http(h,'/bundle.js'),'ASSET-'+h.label+'|200');assert.match(http(h,'/missing.js'),/\|404$/);
    if(h===a)await capture('static-site');
    await button(panel,'关闭').click();
  }
  const aHash=exec(a,'sha256sum',file);
  await openTerminalTool(page,'Nginx 管理');await button(panel,domain).click();await panel.getByLabel('站点类型').selectOption('proxy');
  await panel.getByLabel('上游地址').fill('http://127.0.0.1:3000');await panel.getByLabel('协议').selectOption('https');
  assert.equal(await panel.getByLabel('监听端口').inputValue(),'443');
  await panel.getByLabel('证书路径').fill('/tmp/server-keys/server.crt');await panel.getByLabel('私钥路径').fill('/tmp/server-keys/server.key');
  await apply();await retry(()=>assert.equal(https(b,'/health?item=42'),'NODE-B /health?item=42|200'));
  await button(panel,'测试请求').click();await panel.getByLabel('测试结果').filter({hasText:'NODE-B'}).waitFor();await capture('https-upstream');
  await button(panel,'证书').click();const served=panel.getByLabel('站点正在提供的证书');
  await served.waitFor();assert.match(await served.innerText(),/Fixture-B/);await capture('served-certificate');
  await button(panel,'配置').click();const hash=exec(b,'sha256sum',file);
  await panel.getByLabel('私钥路径').fill('/tmp/server-keys/wrong.key');await apply();await panel.getByRole('alert').filter({hasText:/mismatch|does not match/i}).waitFor();
  assert.equal(exec(b,'sha256sum',file),hash);assert.equal(https(b,'/still-alive'),'NODE-B /still-alive|200');await capture('certificate-rollback');
  if(availability){
    const {verifySiteAvailability}=await import('./terminal-nginx-availability-check.mjs');
    await verifySiteAvailability({panel,page,backend:(...args)=>exec(b,...args),https:route=>https(b,route),domain,file});
  }
  if(pathProxy){
    const {verifyPathProxy}=await import('./terminal-nginx-path-proxy-check.mjs');
    await verifyPathProxy({panel,page,https:route=>https(b,route),domain});
  }
  await button(panel,'关闭').click();await page.locator('#'+a.tab).click();await openTerminalTool(page,'Nginx 管理');
  await button(panel,domain).click();await panel.getByLabel('站点目录').waitFor();assert.equal(await panel.getByLabel('站点类型').inputValue(),'static');
  assert.equal(await panel.getByLabel('协议').inputValue(),'http');assert.equal(exec(a,'sha256sum',file),aHash);assert.equal(http(a,'/health'),'SPA-A|200');
  console.log(JSON.stringify({domain,aHash,bHash:hash,deepLinks:['SPA-A|200','SPA-B|200'],missingJs:404,node:'NODE-B /health?item=42|200',issuer:'Fixture-B',mismatchRestored:true}));
  if(process.env.REI_TEST_PEBBLE_BIN){
    await button(panel,'关闭').click();
    const {runAcme}=await import('./terminal-nginx-acme-smoke.mjs');
    await runAcme({existingApp:app,pebble:process.env.REI_TEST_PEBBLE_BIN});
  }
} catch(error){if(page)console.error((await page.locator('body').innerText()).slice(-4000));throw error;}
finally{
  try{if(app){const closing=app.close();await button(page,'停止并退出').click({timeout:2000}).catch(()=>{});await closing;}}
  finally{for(const h of hosts)docker('stop','-t','1',h.id);await rm(temp,{recursive:true,force:true});}
}
