import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';

export async function checkContainerAgent({page,pane,container,cwd,docker,shots}) {
  const inside='PORT_FROM_CONTAINER',outside='PORT_FROM_MAC';
  await writeFile(path.join(cwd,'port.txt'),outside);
  const exec=(...args)=>docker('exec',container,...args);
  exec('mkdir','-p',cwd);
  exec('sh','-c','echo "$2" > "$1/port.txt"; echo CONTAINER_PROJECT_RULE > "$1/AGENTS.md"; echo false > "$1/check.sh"','sh',cwd,inside);
  const command='echo verified >> approved.log';
  let requests=0;
  const server=createServer(async(req,res)=>{
    if(req.url==='/v1/models') {res.end(JSON.stringify({data:[{id:'container-fixture',reasoning:false}]}));return;}
    try {
      let body='';for await(const data of req) body+=data;
      assert.equal(req.headers.authorization,'Bearer container-test-key');
      assert.ok(body.includes('CONTAINER_PROJECT_RULE'));assert.ok(!body.includes(outside));
      const {messages}=JSON.parse(body);
      const block=messages.some(message=>message.role==='user' && message.content.includes('sh check.sh'));
      const result=messages.findLast(message=>message.role==='tool');
      let delta;
      if(!result) {
        const [name,args]=block ? ['read_file',{path:'port.txt'}] : ['run_command',{command}];
        delta={tool_calls:[{index:0,id:'c'+(++requests),type:'function',function:{name,arguments:JSON.stringify(args)}}]};
      } else {
        if(block) assert.ok(result.content.includes(inside),result.content);
        delta={content:block ? '容器文件中的值是 '+inside : '容器验证已完成。'};
      }
      const frame=(data,reason)=>'data: '+JSON.stringify({choices:[{index:0,delta:data,finish_reason:reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end(frame(delta,null)+frame({},delta.tool_calls ? 'tool_calls' : 'stop')+'data: [DONE]\n\n');
    } catch(error) {console.error(error);res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    await page.evaluate(baseUrl=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'container-test-key'}),'http://127.0.0.1:'+server.address().port+'/v1');
    const editor=pane.getByLabel('命令编辑器');
    const run=async(text,status)=>{
      await editor.fill(text);await editor.press('Enter');
      await pane.getByRole('group',{name:text,exact:true}).getByLabel('退出 '+status).waitFor();
    };
    await run('cd '+cwd,0);
    await editor.fill('cat port.t');await editor.press('Tab');
    await page.waitForFunction(()=>document.activeElement?.value?.trim()==='cat port.txt');
    await run('sh check.sh',1);
    await editor.fill('echo kept');await editor.press('Meta+ArrowUp');await page.keyboard.press('Enter');
    await pane.getByRole('menuitem',{name:'问这个命令块'}).click();
    const ask=page.getByRole('dialog',{name:'问这个命令块'});
    await ask.getByRole('textbox',{name:'问题'}).fill('读取 port.txt，解释为什么失败');
    await ask.getByRole('button',{name:'发送'}).click();
    const trust=page.getByRole('dialog',{name:'信任此容器目录？'});
    assert.ok((await trust.innerText()).includes(container));assert.ok((await trust.innerText()).includes(cwd));
    assert.equal(requests,0);
    await trust.getByRole('button',{name:'信任并继续'}).click();
    await ask.getByText('容器文件中的值是 '+inside,{exact:true}).waitFor();
    await ask.screenshot({path:path.join(shots,'block-answer.png')});
    await ask.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(await editor.inputValue(),'echo kept');
    await pane.getByRole('button',{name:'终端 Agent'}).click();
    const chat=page.getByRole('dialog',{name:'终端 Agent'});
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('运行验证并记录结果');
    await chat.getByRole('button',{name:'发送'}).click();
    const approve=chat.getByRole('button',{name:'运行命令',exact:true});
    await approve.waitFor();
    const location = await chat.locator('.repair-location').innerText();
    assert.ok(location.startsWith('容器 '+container) && location.endsWith(cwd),location);
    exec('test','!','-f',cwd+'/approved.log');
    await chat.screenshot({path:path.join(shots,'approval.png')});
    await approve.click();
    await chat.getByText('容器验证已完成。',{exact:true}).waitFor();
    assert.equal(exec('cat',cwd+'/approved.log'),'verified');assert.ok(!existsSync(path.join(cwd,'approved.log')));
    await chat.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(await editor.inputValue(),'echo kept');await editor.press('Control+r');
    await pane.getByLabel('搜索命令历史').fill('check.sh');
    await pane.getByRole('option',{name:'sh check.sh',exact:true}).waitFor();await page.keyboard.press('Escape');
    assert.equal(await editor.inputValue(),'echo kept');
    const bounds=await pane.boundingBox();
    await page.screenshot({clip:{x:bounds.x,y:bounds.y+bounds.height-240,width:bounds.width,height:240},path:path.join(shots,'terminal.png')});
    console.log('PASS: container blocks, trust, project rules, file evidence, approved execution, history and draft');
  } finally {server.close();}
}
