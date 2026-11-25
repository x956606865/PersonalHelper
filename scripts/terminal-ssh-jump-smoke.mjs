import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const root=await mkdtemp('/private/tmp/rei-jump-'),config=root+'/ssh_config';
const identity=alias=>root+'/'+alias+' client key';
const network='rei-jump-'+randomUUID(),containers=[];
const shots=path.resolve('docs/plans/assets/macos-terminal/ssh-jump');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const cwd='/srv/ops',files={bastion:'ROLE=BASTION_ONLY',target:'ROLE=PRIVATE_QA'};
let app,page,model,createdNetwork=false;
function host(alias,gateway){
  const id=docker('run','-d','--hostname',alias,...(gateway?['-p','127.0.0.1::22']:['--network',network,'--network-alias','qa-api']),
    'reipanel-ssh-smoke:local','sh','-ec','ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=no -o AllowTcpForwarding=yes');
  containers.push(id);
  const run=(...args)=>docker('exec',id,...args);
  const user=gateway?'gateway':'tester',password=randomUUID();
  if(gateway){docker('network','connect',network,id);run('adduser','-D','-s','/bin/sh',user);}
  execFileSync('docker',['exec','-i',id,'chpasswd'],{input:user+':'+password+'\n'});
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',identity(alias)]);
  const home='/home/'+user;run('mkdir','-p',home+'/.ssh');
  execFileSync('docker',['exec','-i',id,'sh','-ec','cat > "$1/.ssh/authorized_keys"; chmod 700 "$1/.ssh"; chmod 600 "$1/.ssh/authorized_keys"; chown -R "$2:$2" "$1/.ssh"','--',home,user],{input:readFileSync(identity(alias)+'.pub')});
  run('mkdir','-p',cwd);run('sh','-c','echo "$1" > /srv/ops/app.conf','--',gateway?files.bastion:files.target);
  const key=run('sh','-ec','for i in $(seq 1 50); do test -s /etc/ssh/ssh_host_ed25519_key.pub && break; sleep .1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  return {id,user,password,port:gateway?docker('port',id,'22/tcp').split(':').pop():undefined,key,alias};
}
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
  await permitFixtureSshFiles(app,[config,identity('bastion'),identity('qa-api')]);page=await app.firstWindow();page.setDefaultTimeout(18000);
  await page.emulateMedia({reducedMotion:'reduce'});await button(page,'终端').click();
}
async function quit(){
  if(!app)return;
  const closed=app.close();await button(page,'停止并退出').click({timeout:1800}).catch(()=>{});await closed;app=undefined;
}
async function add(h,jump){
  await button(page,'新增连接').click();
  const f=name=>page.getByLabel(name,{exact:true});
  await f('连接名称').fill(h.alias);await f('主机地址或 SSH 别名').fill(h.alias);
  if(h.port)await f('端口').fill(h.port);
  await f('账号').fill(h.user);await f('密码').fill(h.password);
  if(jump)await f('经由跳板机').selectOption({label:'bastion · gateway@bastion:'+jump.port});
  await page.locator('.ssh-advanced summary').click();await f('配置文件路径').fill(config);
  await button(page,'保存连接').click();await button(page,'连接 '+h.alias).waitFor();
}
try{
  await mkdir(shots,{recursive:true});docker('network','create','--internal',network);createdNetwork=true;
  const bastion=host('bastion',true),target=host('qa-api',false);
  assert.equal(docker('port',target.id),'');
  await writeFile(root+'/known_hosts','[127.0.0.1]:'+bastion.port+' '+bastion.key+'\nqa-api '+target.key+'\n');
  await writeFile(config,'Host bastion\n HostName 127.0.0.1\nHost *\n UserKnownHostsFile '+root+'/known_hosts\n StrictHostKeyChecking yes\n');
  await launch();await openTerminalTool(page,'SSH 主机');await add(bastion);await add(target,bastion);
  await quit();await launch();await openTerminalTool(page,'SSH 主机');
  await button(page,'编辑 qa-api').click();
  assert.ok((await page.getByLabel('经由跳板机',{exact:true}).locator('option:checked').innerText()).includes('bastion'));
  await page.getByRole('dialog').screenshot({path:shots+'/route.png'});await button(page,'取消').click();
  await page.getByText(/经由 bastion/).waitFor();await page.getByRole('dialog').screenshot({path:shots+'/profiles.png'});
  await button(page,'连接 qa-api').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const command='cd /srv/ops && hostname && cat app.conf';
  await editor.fill(command);await editor.press('Enter');
  await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
  await pane.getByText('qa-api',{exact:true}).first().waitFor();
  await pane.getByText(files.target,{exact:true}).first().waitFor();await editor.fill('echo 草稿');
  await openTerminalTool(page,'SSH 文件传输');await button(page,'app.conf').click();await button(page,'编辑文本').click();
  const file=page.getByRole('dialog',{name:'编辑远端文件'});
  await file.getByText('tester@qa-api',{exact:true}).waitFor();const field=file.getByRole('textbox',{name:'文件内容'});
  await field.waitFor();assert.equal(await field.inputValue(),files.target+'\n');await button(file,'取消').click();await button(page,'关闭').click();

  const calls=[];
  model=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'jump-fixture',reasoning:false}]}));return;}
    try{
      let raw='';for await(const chunk of req)raw+=chunk;
      assert.ok(!raw.includes(files.bastion));assert.equal(req.headers.authorization,'Bearer jump-fixture');
      const {messages,tools}=JSON.parse(raw);assert.ok(tools.some(t=>t.function.name==='read_file'));
      const result=messages.findLast(m=>m.role==='tool');
      if(result){assert.ok(result.content.includes(files.target));assert.ok(messages.some(m=>m.tool_calls?.some(t=>t.function.name==='read_file' && JSON.parse(t.function.arguments).path==='app.conf')));}
      calls.push(result?'answer':'read_file');
      const delta=result?{content:'当前配置为 '+files.target+'。'}:{tool_calls:[{index:0,id:'read-jump',type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'app.conf'})}}]};
      const frame=(d,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},result?'stop':'tool_calls')+'data: [DONE]\n\n');
    }catch(e){console.error(e);res.writeHead(500).end();}
  });
  model.listen(0,'127.0.0.1');await once(model,'listening');
  await page.evaluate(url=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:'jump-fixture'}),'http://127.0.0.1:'+model.address().port+'/v1');
  await button(pane,'终端 Agent').click();const chat=page.getByRole('dialog',{name:'终端 Agent'});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('读取当前目录 app.conf，告诉我 ROLE 的值。');await button(chat,'发送').click();
  const trust=page.getByRole('dialog',{name:'信任此 SSH 目录？'});
  assert.ok((await trust.innerText()).includes('tester@qa-api · /srv/ops'));assert.deepEqual(calls,[]);
  await button(trust,'信任并继续').click();
  await chat.locator('.block-ai-response').getByText('当前配置为 '+files.target+'。',{exact:true}).waitFor();
  await chat.screenshot({path:shots+'/agent.png'});await button(chat,'关闭').click();assert.equal(await editor.inputValue(),'echo 草稿');
  assert.deepEqual(calls,['read_file','answer']);
  const reconnect=async label=>{await openTerminalTool(page,'SSH 主机');await button(page,'连接 qa-api').click();
    await pane.getByText(label,{exact:true}).waitFor();};
  async function useKey(h){
    await openTerminalTool(page,'SSH 主机');await button(page,'编辑 '+h.alias).click();
    await page.getByRole('radio',{name:'密钥 / 证书'}).check();await page.getByLabel('私钥文件',{exact:true}).fill(identity(h.alias));
    await button(page,'保存连接').click();await button(page,'连接 qa-api').click();
    const cmd='cat /srv/ops/app.conf';await editor.fill(cmd);await editor.press('Enter');
    await pane.getByRole('group',{name:cmd,exact:true}).getByLabel('退出 0').waitFor();
    await pane.getByText(files.target,{exact:true}).first().waitFor();
  }
  await useKey(bastion);await useKey(target);
  docker('stop','-t','0',target.id);
  await reconnect('跳板机 gateway@bastion:'+bastion.port+' 无法连接目标 · tester@qa-api');
  docker('stop','-t','0',bastion.id);
  await reconnect('无法连接跳板机 · gateway@bastion:'+bastion.port);
  await pane.screenshot({path:shots+'/jump-failure.png'});
  console.log(JSON.stringify({privatePorts:0,users:[bastion.user,target.user],shellHost:target.alias,file:files.target,calls,authPairs:['password/password','key/password','key/key'],failedHops:['target','bastion']}));
}catch(e){if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2500));throw e;}
finally{
  model?.close();try{await quit();}finally{for(const id of containers)docker('rm','-f',id);if(createdNetwork)docker('network','rm',network);await rm(root,{recursive:true,force:true});}
}
