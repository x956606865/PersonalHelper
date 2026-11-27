import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';

export const fixture=(project,image)=>`name: ${project}
services:
  api:
    image: ${image}
    command: ["sh", "-c", "echo API_START; while [ ! -f /tmp/finish-startup ]; do echo API_LOADING; sleep 1; done; echo CONFIG_MISSING >&2; exit 7"]
  db:
    image: ${image}
    command: ["sh", "-c", "while :; do echo DB_HEARTBEAT; sleep 1; done"]
`;

export async function verify({page,panel,button,docker,inventory,before,file,shots}){
  const original=await readFile(file,'utf8');
  const api=before.api.id, db=before.db.id;
  const drafts=panel.getByLabel('api 镜像标签',{exact:true});
  const logs=panel.getByLabel('容器日志',{exact:true});
  const inspect=name=>docker('inspect','--format','{{.Name}}',name).slice(1);
  const name=inspect(api);
  await button(panel,'查看 api 运行详情').click();
  await drafts.fill('next-rc');
  await button(panel,'查看日志').click();
  await logs.getByText(/API_START/).waitFor();
  assert.doesNotMatch(await logs.innerText(),/CONFIG_MISSING|DB_HEARTBEAT/);
  docker('exec',api,'touch','/tmp/finish-startup');
  assert.equal(docker('wait',api),'7');
  await logs.getByText(/CONFIG_MISSING/).waitFor();
  assert.doesNotMatch(await logs.innerText(),/DB_HEARTBEAT/);
  await button(panel,'返回服务画布').click();
  const node=button(panel,'查看 api 运行详情');
  await node.getByText('已退出 · 退出码 7',{exact:true}).waitFor();
  assert.equal(await node.getAttribute('aria-pressed'),'true');
  assert.equal(await drafts.inputValue(),'next-rc');
  await button(panel,'查看日志').click();
  await panel.getByRole('textbox',{name:'筛选日志'}).fill('CONFIG_MISSING');
  const line=logs.locator('[data-line]');
  await line.filter({hasText:'CONFIG_MISSING'}).waitFor();
  assert.equal(await line.count(),1);
  await line.click();const selection=await line.innerText();
  await panel.screenshot({path:shots+'/filtered.png'});

  // Exercise the normal trust, selection and model request path with a loopback provider.
  const requests=[];
  const reply='api 缺少启动配置，日志记录了 CONFIG_MISSING。';
  const server=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){
      res.end(JSON.stringify({data:[{id:'compose-test',reasoning:false}]}));return;
    }
    if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
    let payload='';for await(const chunk of req)payload+=chunk;
    const {messages}=JSON.parse(payload);
    requests.push(JSON.parse(messages.find(m=>m.role==='user').content));
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(frame({content:reply},null)+frame({},'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    await page.evaluate(baseUrl=>window.reiPanel.ai.request({kind:'saveProvider',baseUrl,key:'local-test'}),'http://127.0.0.1:'+server.address().port+'/v1');
    await button(panel,'问 Agent').click();
    const chat=page.getByRole('dialog',{name:'问容器日志',exact:true});
    await button(chat,'发送').click();
    const trust=page.getByRole('dialog',{name:'信任此容器日志？'});
    await trust.waitFor();assert.equal(requests.length,0);
    await button(trust,'信任并继续').click();
    await chat.getByText(reply,{exact:true}).waitFor();
    assert.equal(requests.length,1);
    assert.equal(requests[0].container,api);
    assert.equal(requests[0].selectedText,selection);
    assert.ok(requests[0].environment.includes(name));
    assert.doesNotMatch(JSON.stringify(requests[0]),/DB_HEARTBEAT/);
    await chat.screenshot({path:shots+'/agent.png'});
    await button(chat,'返回日志').click();
    await button(panel,'返回服务画布').click();
    assert.equal(await node.getAttribute('aria-pressed'),'true');
    assert.equal(await drafts.inputValue(),'next-rc');
    assert.ok(await button(panel,'保存').isEnabled());
    await drafts.scrollIntoViewIfNeeded();await panel.screenshot({path:shots+'/returned.png'});
  }finally{server.close();}
  assert.equal(await readFile(file,'utf8'),original);
  const after=inventory();
  assert.deepEqual(after.api,{...before.api,running:false});assert.deepEqual(after.db,before.db);
  const dbLog=docker('logs',db);assert.match(dbLog,/DB_HEARTBEAT/);assert.doesNotMatch(dbLog,/CONFIG_MISSING/);
  await writeFile(shots+'/verification.json',JSON.stringify({before,after,apiExit:7,dbLog,selectedLine:selection,
    agent:{requests:requests.length,container:requests[0].container,environment:requests[0].environment},draft:await drafts.inputValue()},null,2)+'\n');
  console.log('PASS: live update and isolated exited api logs, filtered selection sent to test provider, original Compose selection and unsaved tag, zero container restarts.');
}
