import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-connection-review-'),profile=path.join(root,'profile');
const shots=path.resolve('docs/plans/assets/connection-review');
const password=randomUUID(),identity=path.join(root,'client'),cert=identity+'-cert.pub',oversize=path.join(root,'large');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
let container,app;
try{
  await mkdir(shots,{recursive:true});
  const key=path.join(root,'server.key'),pem=path.join(root,'server.crt');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-days','1','-keyout',key,'-out',pem],{stdio:'ignore'});
  container=docker('run','-d','--rm','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+randomUUID(),'postgres:17-alpine');
  const port=Number(docker('port',container,'5432/tcp').split(':').at(-1));
  for(let i=0;i<60;i++){
    if(docker('exec',container,'sh','-c','pg_isready -q -h 127.0.0.1 && echo ok || true')==='ok')break;
    await delay(200);
  }
  const sql=query=>docker('exec',container,'psql','-U','postgres','-v','ON_ERROR_STOP=1','-c',query);
  sql("create role browser login password '"+password+"'; create schema private_ops; revoke all on schema private_ops from public");
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,NODE_EXTRA_CA_CERTS:pem}});
  const page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true}),form=page.getByRole('dialog');
  await button('数据库').click();await button('新建连接').click();
  const url=form.getByLabel('从连接串填入'),label=name=>form.getByLabel(name,{exact:true});
  async function importUrl(uri){await url.fill(uri);await url.press('Enter');assert.equal(await url.inputValue(),'');}
  await importUrl('postgresql://alice@localhost');
  assert.equal(await label('库名').inputValue(),'alice');assert.equal(await label('连接名').inputValue(),'alice');
  await button('取消').click();await button('新建连接').click();
  await importUrl('postgres://browser:'+password+'@127.0.0.1:'+port+'/postgres?sslmode=prefer&schema=public');
  const test=async()=>{await button('测试连接').click();await form.getByText('只读连接测试成功').waitFor();};
  await test();await button('保存连接').click();await form.waitFor({state:'hidden'});await button('编辑连接').click();
  const load=async()=>JSON.parse(await readFile(path.join(profile,'database-connections',saved.id+'.json'),'utf8'));
  const [saved]=await page.evaluate(async()=>(await window.reiPanel.database.request({kind:'list'})).profiles);
  const stored=await load();assert.ok(stored.secret && !stored.secret.includes(password));
  await importUrl('postgres://browser@127.0.0.1:'+port);
  assert.equal(await label('用户名').inputValue(),'browser');assert.equal(await label('库名').inputValue(),'postgres');
  assert.equal(await label('默认 Schema').inputValue(),'public');assert.equal(await form.getByRole('combobox',{name:/TLS 模式/}).inputValue(),'prefer');
  assert.equal(await label('数据库密码').inputValue(),'');
  await test();await form.screenshot({path:path.join(shots,'retained.png')});
  await button('保存连接').click();await form.waitFor({state:'hidden'});assert.equal((await load()).secret,stored.secret);
  await button('编辑连接').click();
  await label('数据库密码').fill('draft-only');await importUrl('postgres://localhost:'+port);
  assert.equal(await label('数据库密码').inputValue(),'');await button('取消').click();
  const check=async change=>page.evaluate(async({saved,change,password})=>{
    try{const result=await window.reiPanel.database.request({kind:'test',profile:{...saved,...change},password});return result.kind;}
    catch(e){return e.message;}
  },{saved,change,password});
  for(const schema of ['private_ops','missing_ops'])assert.match(await check({schema}),/不存在或当前账号没有访问权限/);
  assert.equal(await check({tls:'allow'}),'ok');
  assert.match(await check({tls:'require'}),/does not support SSL/);
  for(const file of [key,pem])docker('cp',file,container+':/tmp/'+path.basename(file));
  docker('exec',container,'sh','-ec','chown postgres:postgres /tmp/server.*; chmod 600 /tmp/server.key');
  sql("alter system set ssl_cert_file='/tmp/server.crt'");sql("alter system set ssl_key_file='/tmp/server.key'");
  sql("alter system set ssl='on'");sql('select pg_reload_conf()');
  assert.equal(await check({tls:'require'}),'ok');
  assert.equal(await check({tls:'verify-ca'}),'ok');
  assert.match(await check({tls:true}),/does not match certificate|not in the cert/i);
  assert.equal(await check({host:'localhost',tls:true}),'ok');
  docker('exec',container,'sh','-ec','(echo "hostnossl all browser all reject"; cat "$PGDATA/pg_hba.conf") >/tmp/pg_hba.new; cat /tmp/pg_hba.new > "$PGDATA/pg_hba.conf"');
  sql('select pg_reload_conf()');assert.equal(await check({tls:'allow'}),'ok');
  assert.match(await check({tls:false}),/reject/i);
  await button('编辑连接').click();await importUrl('postgres://browser@127.0.0.1:'+port+'/postgres?password=');
  assert.equal(await label('数据库密码').getAttribute('placeholder'),'保存时清除密码');
  await button('保存连接').click();await form.waitFor({state:'hidden'});assert.equal((await load()).secret,undefined);

  await writeFile(identity,'test identity');await writeFile(cert,'test certificate');await writeFile(oversize,Buffer.alloc(256*1024+1));
  await app.evaluate(({dialog},{identity,oversize})=>{
    const original=dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox=(window,options)=>{
      if(options.message==='允许 SSH 使用这些本机文件？' && [identity,oversize].some(file=>options.detail.endsWith(' · '+file)))return Promise.resolve({response:1});
      if(options.message==='一并保存同名的 OpenSSH 证书？' && options.detail.endsWith(identity+'-cert.pub'))return Promise.resolve({response:globalThis.fixtureCertChoice});
      return original(window,options);
    };
  },{identity,oversize});
  const saveKey=name=>page.evaluate(async identity=>window.reiPanel.terminal.storeSshKeys({target:'tester@fixture',auth:{method:'key',identity}}),name);
  await app.evaluate(()=>{globalThis.fixtureCertChoice=0;});
  const keyOnly=await saveKey(identity);assert.ok(!keyOnly.auth.certificate);assert.equal(await readFile(keyOnly.auth.identity,'utf8'),'test identity');
  await app.evaluate(()=>{globalThis.fixtureCertChoice=1;});
  const both=await saveKey(identity);assert.equal(await readFile(both.auth.certificate,'utf8'),'test certificate');
  await assert.rejects(saveKey(oversize),/256 KiB/);
  console.log('PASS: retained and explicit-clear database password, partial URL, draft credential isolation, schema access, TLS modes including allow/prefer fallback, optional SSH certificate and file limit.');
}finally{
  try{await app?.close();}finally{if(container)docker('rm','-f',container);await rm(root,{recursive:true,force:true});}
}
