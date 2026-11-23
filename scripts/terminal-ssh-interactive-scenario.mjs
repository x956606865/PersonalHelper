import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile,access,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function checkSshWizard({page,put,remoteExec,cwd,shots,port}) {
  put(cwd+'/scaffold.mjs',await readFile(new URL('./fixtures/local-scaffold.mjs',import.meta.url)));
  remoteExec('chown','-R','tester:tester',cwd);
  const starts=()=>remoteExec('sh','-c','cat /home/tester/wizard-starts 2>/dev/null || :').split('\n').filter(Boolean);
  const command='REI_WIZARD_STARTS="$HOME/wizard-starts" node scaffold.mjs';
  const name='demo-ssh', manifest=name+'/package.json';
  const tools=[], outcomes=[];
  const server=createServer(async(req,res)=>{
    try {
      if(req.url.endsWith('/models')) return res.end(JSON.stringify({data:[{id:'ssh-wizard-test'}]}));
      let body='';
      for await(const chunk of req) body+=chunk;
      const {messages}=JSON.parse(body);
      const results=messages.filter(m=>m.role==='tool');
      const call=(tool,args)=>{
        tools.push(tool);
        return {tool_calls:[{index:0,id:'step_'+tools.length,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}]};
      };
      let delta;
      if (!results.length) delta=call('run_command',{command,interactive:true});
      else if (results[0].content.includes('中断')) {
        assert.match(results[0].content,/Ctrl\+C.*退出 130/);
        outcomes.push('interrupted');
        delta={content:'向导已被中断。'};
      } else if(results.length===1) {
        assert.match(results[0].content,/退出 0/);
        delta=call('list_directory',{path:'.'});
      } else if(results.length===2) {
        assert.ok(results[1].content.split('\n').includes(name));
        delta=call('read_file',{path:manifest});
      } else {
        const actual=JSON.parse(remoteExec('cat',cwd+'/'+manifest));
        assert.equal(actual.template,'TypeScript'); assert.equal(actual.name,name);
        assert.deepEqual(JSON.parse(results[2].content),actual); outcomes.push(actual.buildId);
        delta={content:'已读取远端 demo-ssh/package.json，模板为 TypeScript。'};
      }
      const event=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end(event(delta,null)+event({},delta.tool_calls?'tool_calls':'stop')+'data: [DONE]\n\n');
    } catch(e) {console.error(e);res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  try {
    await page.evaluate(baseUrl=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'fixture'}),'http://127.0.0.1:'+server.address().port+'/v1');
    const id=await page.locator('.terminal-pane[data-focused=true]:visible').getAttribute('data-session-id');
    const origin=page.locator('.terminal-pane[data-session-id="'+id+'"]');
    const editor=origin.getByRole('textbox',{name:'命令编辑器'});
    const draft='printf draft';
    await editor.fill(draft); await editor.press('ArrowLeft');
    await origin.getByRole('button',{name:'终端 Agent',exact:true}).click();
    const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('运行远端项目的脚手架，我来选模板和项目名。');
    await chat.getByRole('button',{name:'发送'}).click(); await page.getByRole('button',{name:'信任并继续'}).click();
    for (const interrupt of [false,true]) {
      const card=chat.getByRole('region',{name:'命令授权'});
      await card.getByText(command,{exact:true}).waitFor();
      assert.match(await card.innerText(),new RegExp('tester@fixture:'+port));
      assert.ok((await card.innerText()).includes(cwd)); assert.equal(starts().length,Number(interrupt));
      assert.equal(await card.getByRole('button',{name:'运行命令',exact:true}).count(),0);
      if (!interrupt) await chat.screenshot({path:path.join(shots,'approval.png')});
      await card.getByRole('button',{name:'在新窗格运行'}).click();
      const child=page.locator('.terminal-pane[data-focused=true]:visible');
      const row=text=>child.locator('.xterm-rows > div').filter({hasText:text});
      await row('选择模板').waitFor();
      assert.notEqual(await child.getAttribute('data-session-id'),id);
      assert.equal(starts().length,Number(interrupt)+1);
      await page.keyboard.press('ArrowDown'); await row(/❯\s*TypeScript/).waitFor(); await page.keyboard.press('Enter');
      const entry=child.getByRole('textbox',{name:'项目名称：'});
      await entry.waitFor(); await page.keyboard.type(interrupt?'aborted-app':name);
      assert.equal(await entry.inputValue(),interrupt?'aborted-app':name);
      assert.equal(await editor.inputValue(),draft);
      assert.equal(await editor.evaluate(el=>el.selectionStart),draft.length-1);
      if (!interrupt) await page.screenshot({path:path.join(shots,'wizard.png')});
      await page.keyboard.press(interrupt?'Control+c':'Enter');
      await origin.getByRole('button',{name:'Agent 已完成'}).click();
      await chat.getByText(interrupt?'向导已被中断。':'已读取远端 demo-ssh/package.json，模板为 TypeScript。',{exact:true}).waitFor();
      await chat.screenshot({path:path.join(shots,interrupt?'interrupted.png':'completed.png')});
      assert.equal(starts().length,Number(interrupt)+1);
      if (!interrupt) {
        const follow=chat.getByRole('textbox',{name:'追问'});
        await follow.fill('再运行一次。'); await follow.press('Enter');
      }
    }
    assert.equal(outcomes.length,2); assert.equal(outcomes[1],'interrupted');
    assert.equal(new Set(starts()).size,2);
    assert.deepEqual(tools,['run_command','list_directory','read_file','run_command']);
    remoteExec('test','!','-e',cwd+'/aborted-app');
    await assert.rejects(access(path.join(cwd,name)),{code:'ENOENT'});
    await chat.getByRole('button',{name:'关闭',exact:true}).click();
    await editor.focus(); await page.keyboard.type('X'); assert.equal(await editor.inputValue(),'printf drafXt');
    const evidence={host:'tester@fixture',command,tools,starts:starts(),outcomes,originalDraft:draft,caret:draft.length-1};
    await writeFile(path.join(shots,'observations.json'),JSON.stringify(evidence,null,2)+'\n');
    console.log(JSON.stringify(evidence));
  } finally {server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));}
}
