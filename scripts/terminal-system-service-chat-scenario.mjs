import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifyServiceChat({page,qa,prod,config,shots}) {
  const unit='checkout-api.service',file='/etc/checkout-api/qa-node.conf',calls=[];
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const starts=h=>h.run('cat','/run/service-starts').split('\n').length;
  const prodPid=()=>prod.run('systemctl','show','-p','MainPID','--value',unit);
  const before=prodPid();
  assert.notEqual(before,'0');
  assert.deepEqual([starts(qa),starts(prod)],[1,1]);
  const model=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'journal-diagnostics',reasoning:false}]}));return;}
    try {
      let raw='';for await(const chunk of req)raw+=chunk;
      assert.equal(req.headers.authorization,'Bearer journal-fixture');
      assert.doesNotMatch(raw,/prod-node|prod-journal-marker/);
      const {messages,tools}=JSON.parse(raw);
      assert.deepEqual(tools.map(t=>t.function.name).sort(),['read_block_lines','search_block_output']);
      const ctx=JSON.parse(messages.find(m=>m.role==='user').content);
      assert.equal(ctx.question,'为什么启动失败');
      for(const expected of ['root@qa-node:'+qa.port,unit,'ActiveState=failed','Result=exit-code'])assert.ok(ctx.environment.includes(expected));
      const result=messages.findLast(m=>m.role==='tool');
      let delta;
      if(result){
        const match=/^(\d+): .*?(\/etc\/checkout-api\/[^:\s]+): No such file or directory/m.exec(result.content);
        assert.ok(match);assert.equal(match[2],file);
        delta={content:'QA 启动时读取配置文件 `'+match[2]+'` 失败，journal 显示该文件不存在。[日志原文](#log-L'+match[1]+')'};
      }else{
        delta={tool_calls:[{index:0,id:'journal-read',type:'function',function:{name:'read_block_lines',arguments:JSON.stringify({start_line:1,end_line:ctx.totalLines})}}]};
      }
      calls.push(result?'reply':'read_block_lines');
      const frame=(d,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},result?'stop':'tool_calls')+'data: [DONE]\n\n');
    }catch(error){console.error(error);res.writeHead(500).end();}
  });
  model.listen(0,'127.0.0.1');await once(model,'listening');
  try{
    await page.evaluate(url=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl:url,key:'journal-fixture'}),'http://127.0.0.1:'+model.address().port+'/v1');
    await page.evaluate(profiles=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify(profiles)),
      [qa,prod].map(h=>({name:h.alias,target:'root@'+h.alias,port:Number(h.port),config})));
    const panel=page.getByRole('dialog',{name:'系统服务',exact:true});
    for(const host of [prod,qa]){
      await openTerminalTool(page,'SSH 主机');await button(page,'连接 '+host.alias).click();
      const editor=page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'});
      await editor.fill('echo 草稿');
      await openTerminalTool(page,'系统服务');await panel.getByRole('searchbox').fill(unit);
      await panel.locator('.system-service-list button').filter({hasText:unit}).click();
      await panel.locator('pre').filter({hasText:host===qa?file:'prod-journal-marker'}).waitFor();
      if(host===prod)await button(panel,'关闭').click();
    }
    await panel.screenshot({path:shots+'/journal.png'});
    await button(panel,'问助手').click();
    const chat=page.getByRole('dialog',{name:'问系统服务日志'});
    await chat.getByRole('textbox',{name:'问题'}).fill('为什么启动失败');
    await button(chat,'发送').click();
    const trust=page.getByRole('dialog',{name:'信任此系统服务日志？'});
    await button(trust,'取消').click();
    assert.equal(await chat.getByRole('textbox',{name:'问题'}).inputValue(),'为什么启动失败');
    await button(chat,'发送').click();await trust.waitFor();assert.deepEqual(calls,[]);
    await button(trust,'信任并继续').click();
    await chat.getByRole('button',{name:/日志第/}).click();
    const cited=chat.getByRole('region',{name:'日志原文'}).locator('[aria-current=location]');
    assert.ok((await cited.innerText()).includes(file+': No such file or directory'));
    await cited.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await chat.screenshot({path:shots+'/analysis.png'});
    await button(chat,'返回日志').click();await panel.locator('pre').filter({hasText:file}).waitFor();
    await button(panel,'关闭').click();
    assert.equal(await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('textbox',{name:'命令编辑器'}).inputValue(),'echo 草稿');
    assert.deepEqual(calls,['read_block_lines','reply']);
    assert.deepEqual([starts(qa),starts(prod)],[1,1]);assert.equal(prodPid(),before);
    console.log(JSON.stringify({calls,file,qaStarts:starts(qa),prodStarts:starts(prod),productionPid:before}));
  }finally{model.close();}
}
