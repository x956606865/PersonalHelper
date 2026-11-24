import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

async function checkLogChat(page,panel,shots) {
  const calls=[];
  const model=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'pm2-diagnostics',reasoning:false}]}));return;}
    try {
      let raw='';for await(const chunk of req)raw+=chunk;
      assert.equal(req.headers.authorization,'Bearer pm2-fixture');
      const {messages,tools}=JSON.parse(raw);
      const context=JSON.parse(messages.find(m=>m.role==='user').content);
      assert.match(context.environment,/fixture.*ssh-pm2.*payments-api #0.*错误日志/);
      assert.deepEqual(tools.map(t=>t.function.name).sort(),['read_block_lines','search_block_output']);
      assert.doesNotMatch(raw,/MAC diagnostic|SSH listening/);
      const result=messages.findLast(m=>m.role==='tool');
      const line=context.selectedLine-1;
      if(result) assert.match(result.content,/SSH diagnostic: upstream timeout/);
      else assert.match(context.selectedText,/request failed/);
      const delta=result ? {content:'上游请求超时。[日志原文](#log-L'+line+')'} : {tool_calls:[{index:0,id:'read-pm2',type:'function',function:{name:'read_block_lines',arguments:JSON.stringify({start_line:line,end_line:line+1})}}]};
      calls.push(result?'reply':'read_block_lines');
      const frame=(d,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},result?'stop':'tool_calls')+'data: [DONE]\n\n');
    } catch(e){console.error(e);res.writeHead(500).end();}
  });
  model.listen(0,'127.0.0.1');await once(model,'listening');
  try {
    await page.evaluate(url=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:'pm2-fixture'}),'http://127.0.0.1:'+model.address().port+'/v1');
    await panel.getByRole('button',{name:'问助手'}).click();
    const chat=page.getByRole('dialog',{name:'问PM2 日志'});
    await chat.getByRole('button',{name:'发送'}).click();
    const trust=page.getByRole('dialog',{name:'信任此PM2 日志？'});
    await trust.waitFor();assert.deepEqual(calls,[]);
    await trust.getByRole('button',{name:'信任并继续'}).click();
    await chat.getByRole('button',{name:/日志第/}).click();
    const original=chat.getByRole('region',{name:'日志原文'});
    assert.match(await original.locator('[aria-current=location]').innerText(),/SSH diagnostic: upstream timeout/);
    assert.deepEqual(calls,['read_block_lines','reply']);
    await chat.screenshot({path:path.join(shots,'analysis.png')});
    await chat.getByRole('button',{name:'返回日志'}).click();
  } finally {model.close();}
}

export async function verifyActions({page,panel,root,macHome,sshHome,mac,ssh,put,remoteExec,service,sshTab,app,shots}) {
  const serviceScript=label=>`const http=require('node:http'),fs=require('node:fs');
const server=http.createServer((req,res)=>res.end('${label} '+process.pid));
server.listen(0,'127.0.0.1',()=>{
 fs.writeFileSync(process.env.PM2_HOME+'/test-port',String(server.address().port));
 console.log('${label} listening '+process.pid);
 console.error('${label} diagnostic: upstream timeout');
 console.error('request failed '+process.pid);
});`;
  const entry='service entry.cjs';
  await writeFile(path.join(root,entry),serviceScript('MAC'));put('/tmp/'+entry,serviceScript('SSH'));
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  async function start(cwd,home) {
    await button(panel,'启动服务').click();const form=page.getByRole('dialog',{name:'启动 PM2 服务'});
    assert.ok((await form.innerText()).includes(home));
    await form.getByLabel('进程名').fill(app);await form.getByLabel('工作目录').fill(cwd);await form.getByLabel('入口文件').fill(entry);
    const tabs=page.locator('.terminal-tab[role=tab]'), panes=page.locator('.terminal-pane');
    const before=[await tabs.count(),await panes.count()];
    for(const key of ['Meta+t','Meta+d','Meta+w'])await form.getByLabel('入口文件').press(key);
    assert.equal(await form.getByLabel('入口文件').inputValue(),entry);
    assert.deepEqual([await tabs.count(),await panes.count()],before);
    if(home===sshHome) await form.screenshot({path:path.join(shots,'start.png')});
    await button(form,'确认启动').click();
    try {await service.getByRole('cell',{name:'运行中'}).waitFor();}
    catch(e) {console.error((home===macHome ? mac : ssh)('logs','0','--nostream','--lines','15'));throw e;}
  }
  const read=cli=>{const entries=JSON.parse(cli('jlist'));assert.equal(entries.length,1);const [p]=entries;
    assert.equal(p.pm_id,0);assert.equal(p.name,app);return {pid:p.pid,restarts:p.pm2_env.restart_time,status:p.pm2_env.status};};
  await start(root,macHome);const local=read(mac);
  const macHttp=async()=>await(await fetch('http://127.0.0.1:'+await readFile(path.join(macHome,'test-port'),'utf8'))).text();
  assert.equal(await macHttp(),'MAC '+local.pid);
  await page.locator('[id="'+sshTab+'"]').click();await start('/tmp',sshHome);
  const before=read(ssh);assert.equal(before.restarts,0);await service.getByRole('button').click();
  const log=panel.getByLabel('进程日志');
  await log.filter({hasText:'SSH listening '+before.pid}).waitFor();
  async function confirmDialog(verb) {
    await button(panel,verb).click();
    const dialog=page.getByRole('dialog',{name:verb+' PM2 进程？'});await dialog.waitFor();
    const values=await dialog.locator('dd').allTextContents();
    assert.match(values[0],/tester@fixture/);assert.deepEqual(values.slice(1),[sshHome,app,'0']);
    return dialog;
  }
  let dialog=await confirmDialog('重启');await dialog.screenshot({path:path.join(shots,'restart.png')});
  assert.ok(await button(dialog,'取消').evaluate(el=>el===document.activeElement));
  await button(dialog,'取消').click();assert.deepEqual(read(mac),local);assert.deepEqual(read(ssh),before);
  dialog=await confirmDialog('重启');await button(dialog,'确认重启').click();
  await panel.getByText('#0 · 运行中 · 重启 1 次').waitFor();
  const after=read(ssh);assert.notEqual(after.pid,before.pid);assert.equal(after.restarts,1);assert.deepEqual(read(mac),local);
  const port=remoteExec('cat',sshHome+'/test-port');
  const remoteHttp=()=>remoteExec('wget','-qO-','http://127.0.0.1:'+port);
  assert.equal(remoteHttp(),'SSH '+after.pid);
  await button(panel,'标准输出').click();await log.filter({hasText:'SSH listening '+after.pid}).waitFor();
  assert.doesNotMatch(await log.innerText(),/diagnostic|request failed|MAC/);
  await button(panel,'错误日志').click();await log.filter({hasText:'request failed '+after.pid}).waitFor();
  assert.doesNotMatch(await log.innerText(),/SSH listening|MAC/);await panel.screenshot({path:path.join(shots,'errors.png')});
  await checkLogChat(page,panel,shots);
  dialog=await confirmDialog('停止');await button(dialog,'确认停止').click();
  await panel.getByText('#0 · 已停止 · 重启 1 次').waitFor();
  assert.deepEqual(read(ssh),{pid:0,restarts:1,status:'stopped'});
  assert.equal(remoteExec('sh','-c','wget -qO /dev/null "$1" && echo online || echo offline','--','http://127.0.0.1:'+port),'offline');
  assert.deepEqual(read(mac),local);assert.equal(await macHttp(),'MAC '+local.pid);
  console.log(JSON.stringify({local,before,after,remoteStopped:read(ssh),macHttp:await macHttp()}));
}
