import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function checkDockerLogChat({page,panel,editor,container,docker,image}) {
  const stopped=container+'-api';
  const port='listen tcp :8080: bind: address already in use';
  const config='missing required config /etc/api.yaml';
  const counts=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'log-diagnostics',reasoning:false}]}));return;}
    try {
      let raw='';for await(const data of req)raw+=data;
      assert.equal(req.headers.authorization,'Bearer log-fixture');
      const {messages,tools}=JSON.parse(raw);
      assert.deepEqual(tools.map(tool=>tool.function.name).sort(),['read_block_lines','search_block_output']);
      const context=JSON.parse(messages.find(m=>m.role==='user').content);
      assert.match(context.selectedText,/startup failed/);assert.match(context.environment,/workbench-test/);
      const local=context.environment.includes(stopped) ? stopped : container;
      assert.equal(context.container,docker('inspect','--format','{{.Id}}',local).slice(0,12));
      const cause=local===container ? port : config;
      assert.ok(!raw.includes(local===container ? config : port));
      const line=context.selectedLine-1;
      const tool=messages.findLast(m=>m.role==='tool');
      let delta;
      if(!tool) {
        assert.ok(!raw.includes(cause));
        delta={tool_calls:[{index:0,id:'read-log',type:'function',function:{name:'read_block_lines',
          arguments:JSON.stringify({start_line:line,end_line:line+1})}}]};
      } else {
        assert.ok(tool.content.includes(cause));
        const diagnosis=local===container?'服务无法绑定 8080 端口，地址已被占用。':'启动时缺少配置文件 /etc/api.yaml。';
        delta={content:diagnosis+' [日志原文](#log-L'+line+')'};
      }
      counts.push(local);
      const frame=(payload,reason)=>'data: '+JSON.stringify({choices:[{index:0,delta:payload,finish_reason:reason}]})+'\n\n';
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end(frame(delta,null)+frame({},tool?'stop':'tool_calls')+'data: [DONE]\n\n');
    } catch(e){console.error(e);res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  try {
    docker('create','--name',stopped,image,'sh','-c','echo "$1"; echo "startup failed"; exit 1','sh',config);
    docker('start',stopped);assert.equal(docker('wait',stopped),'1');
    docker('exec',container,'sh','-c','printf "%s\\n" "$1" "startup failed" > /proc/1/fd/2','sh',port);
    await page.evaluate(baseUrl=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'log-fixture'}),'http://127.0.0.1:'+server.address().port+'/v1');
    const shots=path.resolve('docs/plans/assets/macos-terminal/container-log-agent');
    await mkdir(shots,{recursive:true});
    for(const name of [container,stopped]){
      if(name===stopped) {
        await button(panel,'返回容器').click();
        await panel.getByLabel('筛选列表').fill(stopped);
        await button(panel.getByRole('article',{name:stopped,exact:true}),'日志').click();
      }
      await panel.getByLabel('筛选日志').fill('startup failed');
      await panel.locator('[data-line]').filter({hasText:'startup failed'}).click();
      if(name===container) await panel.screenshot({path:path.join(shots,'selection.png')});
      await button(panel,'问 Agent').click();
      const chat=page.getByRole('dialog',{name:'问容器日志',exact:true});
      const trust=page.getByRole('dialog',{name:'信任此容器日志？'});
      const before=counts.length;
      await button(chat,'发送').click();await trust.waitFor();
      assert.ok((await trust.innerText()).includes(name));
      assert.equal(counts.length,before);
      await button(trust,'取消').click();
      assert.equal(await chat.getByLabel('问题').inputValue(),'为什么失败？');
      await button(chat,'发送').click();await button(trust,'信任并继续').click();
      const link=chat.getByRole('button',{name:/日志第/});await link.waitFor();
      if(name===container) {
        docker('exec',container,'sh','-c','i=0; while [ "$i" -lt 310 ]; do echo tick-$i; i=$((i+1)); done >/proc/1/fd/1');
        await button(chat,'返回日志').click();
        await panel.getByLabel('容器日志').filter({hasText:'tick-309'}).waitFor();
        assert.ok(!(await panel.getByLabel('容器日志').innerText()).includes('startup failed'));
        await button(panel,'查看上次问答').click();await link.waitFor();
      }
      assert.equal(counts.length,before+2);await link.click();
      const original=chat.getByRole('region',{name:'日志原文'});
      assert.ok((await original.locator('[aria-current=location]').innerText()).includes(name===container?port:config));
      assert.ok((await original.innerText()).includes('startup failed'));
      assert.equal(counts.length,before+2);
      if(name===container)await chat.screenshot({path:path.join(shots,'citation.png')});
      await button(chat,'返回日志').click();
    }
    await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo original-draft');
    console.log('PASS: distinct containers, stopped service, trust cancellation, bounded tools, immutable cited context after 310 new lines and host draft');
  } finally {
    server.close();
    if(docker('ps','-aq','--filter','name=^/'+stopped+'$'))docker('rm',stopped);
  }
}
