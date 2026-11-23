import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function checkPaneAgent({page,app,pane,editor,cwd,localId,remoteExec,shots,port,paneJobs}) {
  const remoteTab=await page.getByRole('tab',{selected:true}).getAttribute('id');
  const question='当前终端正在跑哪些程序？',task='在这个项目运行验证脚本';
  const command='sh agent-check.sh';
  const records=[];
  const server=createServer(async(req,res)=>{
    if(req.url.endsWith('/models')) {res.end(JSON.stringify({data:[{id:'pane-agent-test'}]}));return;}
    let body='';for await(const chunk of req)body+=chunk;
    const {messages,tools}=JSON.parse(body);
    const user=messages.filter(m=>m.role==='user').at(-1).content;
    const listing=user.includes(question);
    const explain=user.includes('怎么查看后台作业');
    const jobs=user.includes('直接运行查看一下');
    const toolName=jobs?'list_pane_jobs':listing?'list_pane_processes':'run_command';
    const result=messages.filter(m=>m.role==='tool').at(-1);
    let delta;
    if (explain) delta={content:'可以用 jobs -l 查看本窗格的后台作业。'};
    else if (!result) {
      const args=listing || jobs ? {} : {command};
      delta={tool_calls:[{index:0,id:'tool_'+records.length,type:'function',function:{name:toolName,arguments:JSON.stringify(args)}}]};
    } else if (jobs) {
      const output=result.content.startsWith('{') ? JSON.parse(result.content).output : result.content;
      delta={content:output || '当前没有后台作业。'};
    }
    else if (listing) delta={content:'当前窗格进程：'+JSON.parse(result.content).processes.map(r=>r.name+' ('+r.pid+')').join('、')};
    else delta={content:result.content.includes('退出 0')?'验证已完成。':'已取消。'};
    records.push({user,tools:tools.map(t=>t.function.name),result:result?.content,tool:delta.tool_calls?.[0].function.name});
    const event=(d,r)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason:r}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(event(delta,null)+event({},result || explain?'stop':'tool_calls')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    await page.evaluate(baseUrl=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'fixture'}),'http://127.0.0.1:'+server.address().port+'/v1');
    await writeFile(path.join(cwd,'agent-check.sh'),'echo local >> agent-runs\n');
    remoteExec('chown','-R','tester:tester',cwd);
    remoteExec('sh','-c','echo "echo remote >> agent-runs" > "$1/agent-check.sh"','--',cwd);
    const getRuns=async remote=>remote ? remoteExec('sh','-c','test ! -f "$1" || cat "$1"','--',cwd+'/agent-runs') :
      (await readFile(path.join(cwd,'agent-runs'),'utf8').catch(()=>'' )).trim();
    for (const remote of [false,true]) {
      await page.locator('[id="'+(remote?remoteTab:localId)+'"]').click();
      if (paneJobs) {
        const start='sleep 163 & echo $! > job.pid';
        await editor.fill(start); await editor.press('Enter');
        await pane.getByRole('group',{name:start,exact:true}).getByLabel('退出 0').waitFor();
        const pid=(remote?remoteExec('cat',cwd+'/job.pid'):await readFile(path.join(cwd,'job.pid'),'utf8')).trim();
        const openChat=async (message)=>{
          await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
          const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
          const first=chat.getByRole('textbox',{name:'描述你想做什么'});
          await first.fill(message); await chat.getByRole('button',{name:'发送'}).click(); return chat;
        };
        const draft='echo keep-draft';
        await editor.fill(draft); await editor.press('ArrowLeft');
        const chat=await openChat('怎么查看后台作业？');
        if(remote) await page.getByRole('dialog',{name:'信任此 SSH 目录？'}).getByRole('button',{name:'信任并继续'}).click();
        const follow=chat.getByRole('textbox',{name:'追问'});
        const index=records.length;
        await follow.fill('你直接运行查看一下'); await follow.press('Enter');
        await chat.locator('.chat-answer').getByText(new RegExp(pid+'.*running.*sleep 163')).waitFor();
        const calls=records.slice(index).filter(r=>r.tool==='list_pane_jobs');
        assert.equal(calls.length,1); assert.ok(calls[0].tools.includes('run_command'));
        if(remote) await chat.screenshot({path:path.join(shots,'ssh-jobs.png')});
        await follow.fill(task); await follow.press('Enter');
        const approve=chat.getByRole('button',{name:'运行命令',exact:true});
        await approve.waitFor(); assert.equal(await getRuns(remote),'');
        await approve.click(); await chat.getByText('验证已完成。',{exact:true}).waitFor();
        assert.equal(await getRuns(remote),remote?'remote':'local');
        await chat.getByRole('button',{name:'关闭',exact:true}).click();
        assert.equal(await editor.inputValue(),draft);
        assert.equal(await editor.evaluate(el=>el.selectionStart),draft.length-1);
        await editor.fill('kill '+pid+'; wait '+pid); await editor.press('Enter');
        await pane.getByRole('group',{name:'kill '+pid+'; wait '+pid,exact:true}).waitFor();
        const empty=await openChat('你直接运行查看一下后台作业');
        await empty.getByText('当前没有后台作业。',{exact:true}).waitFor();
        await empty.getByRole('button',{name:'关闭',exact:true}).click();
        await editor.fill('sleep 60'); await editor.press('Enter');
        await pane.getByRole('group',{name:'sleep 60',exact:true}).waitFor();
        const busy=await openChat('你直接运行查看一下后台作业');
        await busy.getByText(/原窗格的 zsh 当前无法应答/).waitFor();
        await busy.getByRole('button',{name:'关闭',exact:true}).click();
        await pane.getByRole('textbox',{name:'终端输入'}).press('Control+c');
        await editor.waitFor();
        console.log(JSON.stringify({remote,pid,busy:true,jobsCalls:calls.length,empty:true,approvedRuns:await getRuns(remote)}));
        continue;
      }
      const bg="sh -c 'sleep 180 & echo $! > child.pid; wait'";
      await editor.fill(bg);await editor.press('Enter');
      await pane.getByRole('group',{name:bg,exact:true}).waitFor();
      await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
      const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
      const rules=chat.getByRole('group',{name:'全局规则来源'});
      if (remote) {
        const model=chat.getByRole('combobox',{name:'模型',exact:true});
        const effort=chat.getByRole('combobox',{name:'思考强度'});
        await effort.selectOption('medium');
        const host=rules.getByLabel('SSH 主机'), mac=rules.getByLabel('我的 Mac');
        assert.ok(await host.isChecked());
        await host.focus(); await host.press('ArrowRight'); assert.ok(await mac.isChecked());
        await mac.press('ArrowLeft'); assert.ok(await host.isChecked());
        await host.press('Tab');
        assert.ok(await chat.getByRole('textbox',{name:'描述你想做什么'}).evaluate(el=>el===document.activeElement));
        const controls=[model,effort,rules.locator(':scope > div')];
        const positions=()=>Promise.all(controls.map(el=>el.boundingBox()));
        const wide=await positions();
        assert.ok(wide.every(box=>Math.abs(wide[0].y-box.y)<=1 && box.height===32),JSON.stringify(wide));
        await chat.screenshot({path:path.join(shots,'ssh-settings.png')});
        const original=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
        try {
          await page.setViewportSize({width:460,height:740});
          const [m,e,r]=await positions();
          assert.ok(e.y>=m.y+m.height && e.y===r.y && e.x+e.width<=r.x && r.x+r.width<=460);
          await chat.screenshot({path:path.join(shots,'ssh-settings-narrow.png')});
        } finally { await page.setViewportSize(original); }
      } else assert.equal(await rules.count(),0);
      await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(question);
      const before=records.length;
      await chat.getByRole('button',{name:'发送'}).click();
      if(remote) {
        const trust=page.getByRole('dialog',{name:'信任此 SSH 目录？'});
        await trust.waitFor();assert.equal(records.length,before);
        await trust.getByRole('button',{name:'信任并继续'}).click();
      }
      await chat.getByRole('textbox',{name:'追问'}).waitFor();
      const pid=Number(remote?remoteExec('cat',cwd+'/child.pid'):await readFile(path.join(cwd,'child.pid'),'utf8'));
      const received=records.slice(before);
      assert.ok(received[0].tools.includes('list_pane_processes') && received[0].tools.includes('run_command'));
      const list=JSON.parse(received.at(-1).result).processes;
      assert.ok(list.some(r=>r.pid===pid && r.name.includes('sleep')),JSON.stringify(list));
      assert.ok(list.length<=8,JSON.stringify(list));
      await chat.getByText(new RegExp('sleep.*'+pid)).waitFor();
      await chat.screenshot({path:path.join(shots,remote?'remote-question.png':'local-question.png')});
      const follow=chat.getByRole('textbox',{name:'追问'});
      await follow.fill(task);await follow.press('Enter');
      const approve=chat.getByRole('button',{name:'运行命令',exact:true});
      await approve.waitFor();assert.equal(await getRuns(remote),'');
      if(remote) await chat.getByText('SSH tester@fixture:'+port,{exact:false}).last().waitFor();
      await chat.getByRole('button',{name:'拒绝',exact:true}).click();
      await follow.waitFor();assert.equal(await getRuns(remote),'');
      await follow.fill('现在运行验证脚本');await follow.press('Enter');
      await approve.waitFor();assert.equal(await getRuns(remote),'');
      if(remote) await chat.screenshot({path:path.join(shots,'remote-approval.png')});
      await approve.click();await chat.getByText('验证已完成。',{exact:true}).waitFor();
      assert.equal(await getRuns(remote),remote?'remote':'local');
      await chat.getByRole('button',{name:'关闭',exact:true}).click();
      await pane.getByRole('textbox',{name:'终端输入'}).press('Control+c');await editor.waitFor();
      console.log(JSON.stringify({remote,pid,processes:list,approvedRuns:await getRuns(remote)}));
    }
    assert.equal(await getRuns(false),'local');
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
