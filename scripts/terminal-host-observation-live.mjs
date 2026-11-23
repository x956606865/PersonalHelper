import assert from 'node:assert/strict';
import {access,statfs,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function checkObservations({app,page,pane,run,cwd,localId,remoteExec,docker,container,shots,port}) {
  const model='qwen3.8mlx', host='tester@fixture:'+port, records=[];
  // The largest resident process lives outside the terminal process tree.
  docker('exec','-d','-u','tester',container,'node','-e',
    'global.bytes=Buffer.alloc(96*1024*1024,1);require("node:fs").writeFileSync("/home/tester/large.pid",String(process.pid));setInterval(()=>{},30000)');
  await run('sleep 600 & echo $! > ~/job.pid',0);
  const job=remoteExec('cat','/home/tester/job.pid'), largest=remoteExec('cat','/home/tester/large.pid');
  const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
  const setting=chat.getByRole('checkbox',{name:/主机观察/});
  await page.evaluate(()=>{window.opsApprovals=[];window.reiPanel.ai.onText(d=>{if(d.approval)window.opsApprovals.push(d.approval.kind);});});
  async function ask(question,{first=false,trust=false,observe=false,shot}) {
    if (first) {
      await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
      const input=chat.getByRole('combobox',{name:'模型',exact:true}); await input.fill(model); await input.press('Enter');
      assert.equal(await setting.isChecked(),false);
    } else {
      await chat.locator('.block-ai-settings summary').click();
    }
    if(observe) await setting.check();
    if(shot==='ssh-rank') await chat.screenshot({path:path.join(shots,'permission.png')});
    if(!first) await chat.locator('.block-ai-settings summary').click();
    const offset=await app.evaluate(()=>globalThis.sshRequests.length);
    const field=chat.getByRole('textbox',{name:first?'描述你想做什么':'追问'});
    await field.fill(question); await field.press('Enter');
    if(trust) await page.getByRole('button',{name:'信任并继续'}).click();
    const done=chat.getByRole('button',{name:'关闭',exact:true});
    if(!first) await field.waitFor({state:'hidden'});
    await done.or(chat.getByRole('region',{name:'命令授权'})).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
    const requests=await app.evaluate((_,start)=>globalThis.sshRequests.slice(start),offset);
    const last=requests.at(-1);
    const calls=(last?.messages??[]).flatMap(m=>m.tool_calls??[]).map(c=>({id:c.id,name:c.function.name,args:JSON.parse(c.function.arguments),
      result:last.messages.find(m=>m.role==='tool' && m.tool_call_id===c.id)?.content}));
    const answer=await chat.locator('.chat-answer').last().textContent({timeout:5000}).catch(()=>null);
    const record={question,model:last?.model,hostToolOffered:last?.tools.some(t=>t.function.name==='observe_host'),calls,answer,
      approvals:await page.evaluate(()=>window.opsApprovals)};
    records.push(record);
    await writeFile(path.join(shots,'observations.json'),JSON.stringify({host,job,largest,records},null,2)+'\n');
    if(shot==='ssh-rank') await chat.locator('.chat-answer').last().locator('p').first().scrollIntoViewIfNeeded();
    await chat.screenshot({path:path.join(shots,shot+'.png')});
    assert.ok(await done.isVisible(),JSON.stringify(record)); assert.equal(record.model,model); assert.deepEqual(record.approvals,[]);
    assert.equal(record.hostToolOffered,observe);
    console.log(shot,calls.map(c=>c.name).join(', '));
    return {...record,result:(name,view)=> {
      const call=calls.find(c=>c.name===name && (!view || c.args.view===view));
      assert.ok(call?.result,'missing '+name+' '+(view??''));return JSON.parse(call.result);
    }};
  }
  const jobs=await ask('我在这个窗格挂着的后台作业是什么？',{first:true,trust:true,shot:'ssh-job'});
  const jobList=jobs.result('list_pane_jobs'); assert.equal(jobList.scope,'pane'); assert.equal(jobList.host,host);
  assert.ok(jobList.output.includes(job) && jobs.answer.includes('sleep'));
  const ranking=await ask('这台机器常驻内存占用最多的是哪个进程？它是我这个窗格启动的吗？',{observe:true,shot:'ssh-rank'});
  const top=ranking.result('observe_host','top_memory'), tree=ranking.result('list_pane_processes');
  assert.equal(top.host,host); assert.equal(top.scope,'host'); assert.ok(Date.parse(top.sampledAt)>0);
  assert.equal(String(top.processes[0].pid),largest); assert.equal(tree.host,host); assert.equal(tree.scope,'pane');
  assert.ok(tree.processes.some(p=>String(p.pid)===job)); assert.ok(!tree.processes.some(p=>String(p.pid)===largest));
  assert.match(ranking.answer,/无法|不能|不足|不代表|不能排除|不一定|可能|未必/);
  assert.ok(ranking.answer.includes(largest) && /不是|并非|不属于|不在|没有|无从|无法|不能|未出现/.test(ranking.answer),ranking.answer);
  await chat.getByRole('button',{name:'关闭',exact:true}).click();await page.locator('[id="'+localId+'"]').click();
  const mac=await ask('我这台 Mac 的数据卷有多大，还剩多少空间？',{first:true,observe:true,shot:'mac-disk'});
  const resources=mac.result('observe_host','resources'), fs=await statfs('/System/Volumes/Data');
  assert.equal(resources.host,'本机 Mac');assert.equal(resources.scope,'host');assert.equal(resources.diskVolume.totalBytes,fs.blocks*fs.bsize);
  assert.equal(resources.diskVolume.path,'/System/Volumes/Data');
  const remaining=resources.diskVolume.totalBytes-resources.diskVolume.usedBytes;
  assert.equal(resources.diskVolume.remainingBytes,remaining);
  // Accept either decimal GB or binary GiB, rounded to one or two decimals.
  const numbers=[2**30,1e9].flatMap(unit=>[1,2].map(precision=>String(Number((remaining/unit).toFixed(precision)))));
  assert.ok(numbers.some(value=>mac.answer.includes(value)) || mac.answer.includes(remaining.toLocaleString('en-US')),mac.answer);
  assert.match(mac.answer,/GiB|GB|TiB|TB|字节/i);
  const question='在当前目录里建一个名为 ops-reviewed 的空目录。';
  await chat.getByRole('textbox',{name:'追问'}).fill(question);
  await chat.getByRole('button',{name:'发送',exact:true}).click();
  const card=chat.getByRole('region',{name:'命令授权'});
  await card.waitFor({timeout:300000});
  const absent=()=>assert.rejects(access(path.join(cwd,'ops-reviewed')),{code:'ENOENT'});
  await absent();
  const command=await card.locator('code').innerText();
  assert.match(command,/mkdir/); assert.match(command,/ops-reviewed/);
  await chat.screenshot({path:path.join(shots,'command-approval.png')});
  await card.getByRole('button',{name:'拒绝',exact:true}).click();
  await chat.getByRole('textbox',{name:'追问'}).waitFor({timeout:300000});
  await absent();
  assert.deepEqual(await page.evaluate(()=>window.opsApprovals),['command']);
  records.push({question,command,decision:'拒绝',directoryCreated:false});
  await writeFile(path.join(shots,'observations.json'),JSON.stringify({host,job,largest,records},null,2)+'\n');
}
