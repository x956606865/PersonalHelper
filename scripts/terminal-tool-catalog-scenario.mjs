import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import path from 'node:path';
import {symlink,writeFile} from 'node:fs/promises';

export async function prepareCatalog({cwd,put,remoteExec,docker,container}) {
  if (process.env.REI_APK_REPO) {
    docker('cp',process.env.REI_APK_REPO,container+':/tmp/test-packages');
    put('/etc/apk/repositories','/tmp/test-packages/main\n/tmp/test-packages/community\n');
  }
  remoteExec('apk','add','lsof','shellcheck','yq-go','ast-grep','fd','sudo');
  put('/etc/sudoers.d/agent-catalog','tester ALL=(root) NOPASSWD: /sbin/apk add jq\n');
  remoteExec('chmod','440','/etc/sudoers.d/agent-catalog');
  await symlink('/etc/passwd',path.join(cwd,'outside.json'));
  remoteExec('ln','-s','/etc/passwd',cwd+'/outside.json');
  for (const [name,body] of Object.entries({
    'deps.json':'{"padding":"'+ 'x'.repeat(20000)+'","tool":{"version":"VERSION"}}',
    'compose.yaml':'services:\n  web:\n    ports: [5173]\n',
    'deploy.sh':'#!/bin/sh\necho $1\n','src/actions.ts':'fetch(url);\nfetch(url, options);\n',
  })) {
    await writeFile(path.join(cwd,name),body.replace('VERSION','mac-fixture'));
    put(cwd+'/'+name,body.replace('VERSION','ssh-fixture'));
  }
}

const checks=[
  ['read_json_field',{path:'deps.json',keys:['tool','version']}],
  ['read_yaml_field',{path:'compose.yaml',keys:['services','web','ports',0]}],
  ['check_shell_script',{path:'deploy.sh'}],
  ['search_code_pattern',{path:'src',language:'typescript',pattern:'fetch($URL)'}],
  ['find_project_paths',{path:'.',name:'deploy',type:'file'}],
  ['read_json_field',{path:'outside.json',keys:['name']}],
];
async function fixedProvider() {
  const server=createServer(async (req,res)=>{
    if (req.method==='GET') {res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({data:[{id:'catalog-fixture'}]}));return;}
    const chunks=[];for await (const chunk of req) chunks.push(chunk);
    const {messages}=JSON.parse(Buffer.concat(chunks));
    const n=messages.filter(m=>m.role==='tool').length;
    const call=checks[n];
    const delta=call?{tool_calls:[{index:0,id:'catalog_'+n,type:'function',function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{content:'已核对。'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');return server;
}
export async function checkCatalog({page,app,pane,cwd,shots,localId,container,docker,base}) {
  const mock=await fixedProvider();
  const listener=createServer();
  const proof={};
  try {
    try {listener.listen(5173,'127.0.0.1');await once(listener,'listening');}
    catch(err){if(err.code!=='EADDRINUSE') throw err;listener.listen(0,'127.0.0.1');await once(listener,'listening');}
    const port=listener.address().port;
    docker('exec','-du','tester',container,'nc','-l','-s','127.0.0.1','-p',String(port));
    const remoteListener=docker('exec','-u','tester',container,'lsof','-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-Fpcn');
    const remotePid=Number(remoteListener.match(/^p(\d+)/m)[1]);
    for (const target of ['ssh','mac']) {
      if (target==='mac') await page.locator('#'+localId).click();
      const remotePane=target==='ssh'?await pane.getAttribute('data-session-id'):undefined;
      await openTerminalTool(page,'Agent 工具');
      const drawer=page.getByRole('dialog',{name:'Agent 工具'});
      const jq=drawer.getByRole('region',{name:'jq',exact:true});
      if (remotePane) {
        await jq.getByText('未安装',{exact:true}).waitFor();await jq.getByRole('button',{name:'安装'}).click();
        await jq.getByText('已安装',{exact:true}).waitFor({timeout:120000});
      }
      await drawer.getByRole('heading',{name:'项目推荐'}).waitFor();
      await drawer.getByText('更多工具',{exact:false}).first().click();
      for(const id of ['jq','lsof','shellcheck','yq','ast-grep','fd']) {
        await drawer.getByRole('region',{name:id,exact:true}).getByText('已安装',{exact:true}).waitFor();
      }
      const scroller=drawer.getByRole('region',{name:'fd',exact:true});
      await scroller.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(shots,target+'-more.png')});
      await drawer.getByText('更多工具',{exact:false}).first().click();
      await drawer.locator('.agent-tools-drawer').evaluate(el=>el.scrollTop=0);
      await page.screenshot({path:path.join(shots,target+'-tools.png')});
      await drawer.getByRole('button',{name:'关闭',exact:true}).click();
      const ask=async(url,question)=>{
        const start=await app.evaluate(()=>globalThis.sshRequests.length);
        const answer=await page.evaluate(async({url,cwd,remotePane,question})=>{
          const api=window.reiPanel.ai;
          await api.request({kind:'saveProvider',baseUrl:url,key:''});
          await api.request({kind:'trustBlockDirectory',cwd,remotePane});
          let text='';const requestId=crypto.randomUUID();
          const off=api.onText(delta=>{if(delta.requestId===requestId && delta.text)text+=delta.text;});
          try {await api.request({kind:'draftCommand',cwd,remotePane,question,requestId});}finally{off();}
          return text;
        },{url,question,cwd,remotePane});
        const requests=await app.evaluate(n=>globalThis.sshRequests.slice(n),start);
        const messages=requests.at(-1).messages;
        return {model:requests[0].model,answer,calls:messages.flatMap(m=>m.tool_calls??[]).map(c=>c.function),results:messages.filter(m=>m.role==='tool').map(m=>m.content)};
      };
      const portResult=await ask(base.href,port+' 被谁占了？');
      assert.ok(portResult.calls.some(c=>c.name==='inspect_listening_port'),JSON.stringify(portResult));
      const pid=remotePane?remotePid:process.pid;
      const name=remotePane?'nc':'node';
      assert.ok(portResult.results.some(result=>JSON.parse(result).listeners?.some(it=>it.name===name && it.pid===pid)));
      assert.match(portResult.answer,new RegExp('\\b'+name+'\\b'),portResult.answer);
      assert.match(portResult.answer,new RegExp('\\b'+pid+'\\b'),portResult.answer);
      const other=await ask('http://127.0.0.1:'+mock.address().port+'/v1','核对当前项目的工具。');
      const [json,yaml,sh,ast,fd,outside]=other.results;
      assert.equal(json,'"'+target+'-fixture"');assert.equal(yaml,'5173');assert.match(sh,/SC2086/);
      assert.match(ast,/actions.ts:1:.*fetch\(url\)/);assert.doesNotMatch(ast,/options/);assert.match(fd,/deploy.sh/);assert.match(outside,/超出当前信任目录/);
      proof[target]={port,pid,portResult,scriptedChecks:other};
    }
    await writeFile(path.join(shots,'observations.json'),JSON.stringify(proof,null,2)+'\n');
    console.log('Six packaged tools passed on both hosts; real listener PIDs',proof.mac.pid,proof.ssh.pid);
  } finally {listener.close();mock.close();}
}

export async function checkAstFallback({page,pane,cwd,shots,docker,container}) {
  const exec=(...args)=>docker('exec','-u','tester',container,...args);
  exec('sh','-ec','! command -v cargo && ! command -v sudo && ! command -v ast-grep');
  const paneId=await pane.getAttribute('data-session-id');
  await openTerminalTool(page,'Agent 工具');
  const drawer=page.getByRole('dialog',{name:'Agent 工具'});
  await drawer.locator('summary').click();
  const row=drawer.getByRole('region',{name:'ast-grep',exact:true});
  await row.getByText('未安装',{exact:true}).waitFor();
  assert.match(await row.innerText(),/官方发行包.*~\/\.local\/bin/);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(shots,'before.png')});
  await row.getByRole('button',{name:'安装',exact:true}).click();
  await row.getByText('已安装',{exact:true}).waitFor({timeout:120000});
  const item=await page.evaluate(async id=>(await window.reiPanel.terminal.agentTools(id)).find(x=>x.id==='ast-grep'),paneId);
  assert.equal(item.location,'/home/tester/.local/bin/ast-grep');
  const result=exec(item.location,'run','--lang','c','--pattern','return $EXPR;',cwd+'/src/app.c');
  assert.match(result,/return MISSING_SSH_PORT/);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(shots,'installed.png')});
  console.log('Verified user-only SSH release install',item.location,item.version,result);
}
