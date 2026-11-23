import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {writeFile,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';

export async function verifyHistory({app,page,pane,run,cwd,localId,shots,port}) {
  const model='qwen3.8mlx', answers=[];
  const blocker=createServer(socket=>socket.end());
  blocker.listen(0,'127.0.0.1');await once(blocker,'listening');
  const tcp=blocker.address().port;
  const sshTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  await run("sh -c 'echo SSH_CHECK_FAILED; exit 8'",8);
  await page.locator('[id="'+localId+'"]').click();
  await writeFile(path.join(cwd,'service.cjs'),`const fs=require('node:fs'); fs.appendFileSync('starts',process.pid+'\\n');
    const server=require('node:http').createServer((req,res)=>res.end('healthy '+process.pid));
    server.on('error',err=>{console.error(err.code+' listen 127.0.0.1:'+process.argv[2]);process.exitCode=1;});
    server.listen(+process.argv[2],'127.0.0.1',()=>console.log('Listening on '+process.argv[2]));`);
  await app.evaluate(({dialog},dir)=>{const orig=dialog.showOpenDialog;dialog.showOpenDialog=async()=>{dialog.showOpenDialog=orig;return {canceled:false,filePaths:[dir]};};},cwd);
  const {id,projectId}=await page.evaluate(async command=>{
    const api=window.reiPanel;
    const take=r=>{if(!r.ok)throw Error(JSON.stringify(r.error));return r.value;};
    const project=take(await api.projects.create({id:crypto.randomUUID(),name:'运行记录验收'}));
    const dir=take(await api.services.chooseDirectory({projectId:project.id}));
    return take(await api.services.create({id:crypto.randomUUID(),projectId:project.id,name:'状态服务',directorySelectionId:dir.selectionId,
      startCommand:command,stopCommand:null,ports:[Number(command.split(' ').at(-1))],actions:[]}));
  },"exec '"+process.execPath+"' service.cjs "+tcp);
  const start=()=>page.evaluate(async serviceId=>{const r=await window.reiPanel.services.start({serviceId});if(!r.ok)throw Error(JSON.stringify(r.error));return r.value.run;},id);
  const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
  const ask=async (question,kind,trust=false)=>{
    const offset=await app.evaluate(()=>globalThis.sshRequests.length);
    await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
    const input=chat.getByRole('combobox',{name:'模型',exact:true});await input.fill(model);await input.press('Enter');
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(question);await chat.getByRole('button',{name:'发送'}).click();
    if(trust) await page.getByRole('button',{name:'信任并继续'}).click();
    const done=chat.getByRole('button',{name:'关闭',exact:true});
    await done.or(chat.getByRole('region',{name:'命令授权'})).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
    const rounds=await app.evaluate((_,n)=>globalThis.sshRequests.slice(n),offset);
    const r=rounds.at(-1);
    const calls=r.messages.flatMap(m=>m.tool_calls??[]).map(c=>({name:c.function.name,args:JSON.parse(c.function.arguments),result:r.messages.find(m=>m.tool_call_id===c.id)?.content}));
    const answer=await chat.locator('.chat-answer').last().innerText({timeout:5000}).catch(()=>'');
    answers.push({question,model:r.model,calls,answer});
    await writeFile(path.join(shots,'observations.json'),JSON.stringify({tcp,host:'tester@fixture:'+port,answers},null,2)+'\n');
    await chat.screenshot({path:path.join(shots,kind+'.png')});
    assert.ok(await done.isVisible(),JSON.stringify({answer,calls}));
    assert.equal(r.model,model);assert.ok(calls.some(c=>c.name==='search_runtime_history'));return {calls,answer};
  };
  try {
    const failed=await start();
    let stopped;
    for(let i=0;i<100;i++){
      stopped=await page.evaluate(async ({projectId,id})=>(await window.reiPanel.services.getRuntime({projectId})).value?.find(s=>s.serviceId===id)?.run,{projectId,id});
      if(stopped?.state==='exited') break;
      await delay(100);
    }
    assert.equal(stopped?.exitCode,1,JSON.stringify(stopped));
    await new Promise(resolve=>blocker.close(resolve));const live=await start();
    let body;for(let i=0;i<50;i++){try{body=await (await fetch('http://127.0.0.1:'+tcp)).text();break;}catch{await delay(100);}}
    assert.equal(body,'healthy '+live.pid);
    const local=await ask('刚才发生了什么，现在恢复了吗？','local');
    assert.match(local.answer,/EADDRINUSE|端口.*占用/i);assert.match(local.answer,/恢复|监听/);
    assert.ok(local.calls.some(c=>c.name==='observe_workspace_services' && c.result.includes(String(live.pid)) && c.result.includes('listening')));
    assert.ok(local.calls.some(c=>c.name==='search_runtime_history' && c.result.includes('EADDRINUSE') && c.result.includes(failed.runId)));
    assert.ok(!JSON.stringify(local.calls).includes('SSH_CHECK_FAILED'));
    const links=chat.getByRole('button',{name:/服务日志|当前状态/});
    const beforeClick=await app.evaluate(()=>globalThis.sshRequests.length);
    let sawError=false;
    for(let i=0;i<await links.count();i++){
      if(!await links.nth(i).isVisible()) continue;
      await links.nth(i).click();const panel=chat.getByRole('region',{name:'运行记录原文'}).last();
      if((await panel.innerText()).includes('EADDRINUSE')){sawError=true;await chat.screenshot({path:path.join(shots,'citation.png')});break;}
      await links.nth(i).click();
    }
    assert.ok(sawError,'没有能点开失败行的引用');assert.equal(await app.evaluate(()=>globalThis.sshRequests.length),beforeClick);
    await chat.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('[id="'+sshTab+'"]').click();
    const ssh=await ask('这个窗格刚才的检查为什么没通过？','ssh',true);
    assert.ok(ssh.calls.some(c=>c.name==='search_runtime_history' && c.result.includes('SSH_CHECK_FAILED')));
    assert.ok(!JSON.stringify(ssh.calls).includes('EADDRINUSE'));assert.match(ssh.answer,/SSH_CHECK_FAILED|退出.*8/);
    await chat.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('[id="'+localId+'"]').click();
    await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
    const systemQuestion='请读取本机 macOS 统一日志里 reiHistoryFixture 这个进程最近 7 分钟的记录。';
    const field=chat.getByRole('textbox',{name:'追问'}).or(chat.getByRole('textbox',{name:'描述你想做什么'}));
    await field.fill(systemQuestion);await field.press('Enter');
    const card=chat.getByRole('region',{name:'命令授权'});
    await card.waitFor({timeout:300000});
    const scope=await card.innerText();
    assert.match(scope,/macOS 统一日志/);assert.match(scope,/reiHistoryFixture/);assert.match(scope,/最近 7 分钟/);
    await chat.screenshot({path:path.join(shots,'system-log-scope.png')});
    await card.getByRole('button',{name:'拒绝',exact:true}).click();
    await chat.getByRole('textbox',{name:'追问'}).waitFor({timeout:300000});
    const logRequest=await app.evaluate(()=>globalThis.sshRequests.at(-1));
    const systemCall=logRequest.messages.flatMap(m=>m.tool_calls??[]).find(c=>c.function.name==='read_system_log');
    assert.ok(systemCall); const denied=logRequest.messages.find(m=>m.tool_call_id===systemCall.id);
    assert.match(denied.content,/未执行/);
    answers.push({question:systemQuestion,call:systemCall.function,scope,result:denied.content});
    const starts=(await readFile(path.join(cwd,'starts'),'utf8')).trim().split('\n');
    assert.equal(starts.length,2);
    await writeFile(path.join(shots,'observations.json'),JSON.stringify({tcp,host:'tester@fixture:'+port,starts,failed,live,independentHttp:body,citationFetches:0,answers},null,2)+'\n');
  }finally{blocker.close();await page.evaluate(serviceId=>window.reiPanel.services.stop({serviceId}),id);}
}
