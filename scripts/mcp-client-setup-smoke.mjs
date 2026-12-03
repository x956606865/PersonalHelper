import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseToml} from 'smol-toml';
import {parse as parseJsonc} from 'jsonc-parser';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {_electron} from 'playwright-core';
import electron from 'electron';

const root=await realpath(await mkdtemp(path.join(tmpdir(),'rei-repo-mcp-')));
const home=path.join(root,'home'),codex=path.join(home,'codex'),profile=path.join(root,'app');
const front=path.join(root,'frontend'),back=path.join(root,'backend'),outside=path.join(root,'other');
const codexUser=path.join(codex,'config.toml'),cursorUser=path.join(home,'.cursor','mcp.json');
const configPath=(repo,client)=>client==='codex'?path.join(repo,'.codex/config.toml'):path.join(repo,'.cursor/mcp.json');
const shots=path.resolve('docs/plans/assets/repo-mcp-client');
const env={...process.env,HOME:home,CODEX_HOME:codex,USERPROFILE:home};
const unrelated='http://127.0.0.1:1234/other',legacy='Bearer synthetic-migration-fixture';
const oldNames=['rei-project-123456789abc','rei-database'];
const codexOriginal='# 保留其他连接\n[mcp_servers.other]\nurl = '+JSON.stringify(unrelated)+'\n'+[front,back,outside].map(dir=>
  '[projects.'+JSON.stringify(dir)+']\ntrust_level="trusted"\n').join('');
const oldCodex=oldNames.map(name=>`# ReiPanel MCP ${name} begin\n[mcp_servers.${name}]\nurl="http://127.0.0.1:1234/mcp"\nhttp_headers={Authorization="${legacy}"}\n# ReiPanel MCP ${name} end\n`).join('');
const cursorOriginal={mcpServers:{other:{url:unrelated}}};
for(const name of oldNames)cursorOriginal.mcpServers[name]={url:'http://127.0.0.1:1234/mcp',headers:{Authorization:legacy}};
const desktopEnv={...process.env};delete desktopEnv.ELECTRON_RUN_AS_NODE;
const clients=[];let app;
async function connect(entry,cwd) {
  const client=new Client({name:'repo-smoke',version:'1.0'});
  const configEnv={...desktopEnv,...entry.env,HOME:home,CODEX_HOME:codex};
  if(configEnv.REI_MCP_WORKSPACE==='${workspaceFolder}')configEnv.REI_MCP_WORKSPACE=cwd;
  await client.connect(new StdioClientTransport({command:entry.command,args:entry.args,env:configEnv,cwd,stderr:'pipe'}));
  clients.push(client);return client;
}
function effective(repo){
  return JSON.parse(execFileSync('codex',['mcp','list','--json'],{env,cwd:repo,stdio:['ignore','pipe','pipe'],encoding:'utf8'}))
    .filter(item=>item.enabled).map(item=>item.name).sort();
}

async function codexTool(repo,server,tool,expected=true) {
  const child=spawn('codex',['app-server','--stdio'],{cwd:repo,env,stdio:['pipe','pipe','pipe']});
  child.stderr.resume();
  let next=0;
  const pending=new Map();
  const input=createInterface({input:child.stdout});
  input.on('line',line=>{
    const message=JSON.parse(line), waiter=pending.get(message.id);
    if(waiter){pending.delete(message.id);waiter(message);}
  });
  const send=(method,params)=>new Promise((resolve,reject)=>{
    const id=++next;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Codex app-server timeout: '+method));},35000);
    pending.set(id,r=>{clearTimeout(timer);r.error?reject(Error(method+': '+r.error.message)):resolve(r.result);});
    child.stdin.write(JSON.stringify({id,method,params})+'\n');
  });
  try{
    await send('initialize',{clientInfo:{name:'repo_acceptance',title:'ReiPanel',version:'1.0'},capabilities:{experimentalApi:true}});
    child.stdin.write(JSON.stringify({method:'initialized'})+'\n');
    const {thread}=await send('thread/start',{cwd:repo,ephemeral:true,approvalPolicy:'never'});
    const status=await send('mcpServerStatus/list',{threadId:thread.id,serverName:server,detail:'toolsAndAuthOnly'});
    const actual=status.data.find(x=>x.name===server);
    assert.equal(Boolean(actual && Object.hasOwn(actual.tools ?? {},tool)),expected,'Unexpected Codex tools for '+server+' '+(actual?.toolsError??''));
  }finally{input.close();child.kill();}
}

try{
  await Promise.all([front,back,outside,codex,path.dirname(cursorUser),profile,shots].map(dir=>mkdir(dir,{recursive:true})));
  for(const dir of [front,back,outside])execFileSync('git',['init','-q',dir]);
  await Promise.all([writeFile(codexUser,codexOriginal+oldCodex),writeFile(cursorUser,JSON.stringify(cursorOriginal,null,2)),
    writeFile(path.join(profile,'navigation.json'),'["projects","database"]')]);
  const packaged=process.argv.includes('--packaged');
  app=await _electron.launch({executablePath:packaged?path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'):electron,
    args:[...(packaged?[]:['.']),'--core-user-data='+profile,'--use-mock-keychain'],env:desktopEnv});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);
  await app.evaluate((_,paths)=>{process.env.HOME=paths.home;process.env.USERPROFILE=paths.home;process.env.CODEX_HOME=paths.codex;},{home,codex});
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1100,740));
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  async function create(name,repo){
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},repo);
    return page.evaluate(async name=>{
      const api=window.reiPanel,take=r=>{if(!r.ok)throw Error(r.error.message);return r.value;};
      const project=take(await api.projects.create({id:crypto.randomUUID(),name,category:'software'}));
      const picked=take(await api.projectDirectory.choose({projectId:project.id}));
      take(await api.projectDirectory.set({id:project.id,expectedRevision:project.revision,selectionId:picked.selectionId}));
      take(await api.projectContent.createDocument({id:crypto.randomUUID(),projectId:project.id,title:name+'开发说明',markdown:name}));
      await api.projectAgent.enable(project.id);return project.id;
    },name);
  }
  const frontId=await create('订单前端',front),backId=await create('订单后端',back);
  const name=id=>'rei-project-'+id.replaceAll('-','').slice(0,12);
  const button=name=>page.getByRole('button',{name,exact:true});
  const modal=page.getByRole('dialog',{name:'连接 AI 客户端'});
  await button('项目').click();await page.locator('.project-card-head').filter({hasText:'订单前端'}).click();
  await button('注入项目 Agent').click();await button('连接 AI 客户端').click();
  await modal.getByText(configPath(front,'codex'),{exact:true}).waitFor();
  await modal.getByText(/rei-project-123456789abc、rei-database/).waitFor();
  await page.screenshot({path:path.join(shots,'frontend-migration.png')});
  await writeFile(codexUser,codexOriginal+oldCodex+'# 外部编辑\n');
  await button('迁移并接入仓库').click();await modal.getByRole('alert').getByText(/已变化/).waitFor();
  await button('重新读取').click();await button('迁移并接入仓库').click();await button('完成').waitFor();
  await modal.getByText(/在 Codex 中信任此仓库/).waitFor();
  await button('完成').click();await button('取消').click();
  const serviceConfig=async(id,client)=>{
    await page.evaluate(async({id,client})=>{
      const setup=input=>window.reiPanel.projectAgent.setupClient(id,input);
      const preview=await setup({action:'inspect',client});
      if(preview.status!=='configured')await setup({action:'install',client,revision:preview.revision});
    },{id,client});
  };
  await serviceConfig(frontId,'cursor');await serviceConfig(backId,'codex');await serviceConfig(backId,'cursor');
  assert.deepEqual(Object.keys(parseToml(await readFile(codexUser,'utf8')).mcp_servers),['other']);
  assert.equal(parseToml(await readFile(codexUser,'utf8')).mcp_servers.other.url,unrelated);
  assert.ok((await readFile(codexUser,'utf8')).includes('# 外部编辑'));
  assert.deepEqual(parseJsonc(await readFile(cursorUser,'utf8')).mcpServers,{other:{url:unrelated}});
  await page.evaluate(async()=>{await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'start',profiles:[]}});});
  await button('数据库').click();await button('AI 访问').click();
  const cred=page.getByRole('group',{name:'默认客户端',exact:true});
  await cred.getByRole('button',{name:'连接 AI 客户端'}).click();
  await modal.getByRole('combobox',{name:'目标仓库'}).selectOption(backId);
  await modal.getByText(configPath(back,'codex'),{exact:true}).waitFor();
  await button('添加到 Codex').click();await button('完成').waitFor();
  await modal.getByRole('combobox',{name:'AI 客户端'}).selectOption('cursor');
  await modal.getByText(configPath(back,'cursor'),{exact:true}).waitFor();
  await button('添加到 Cursor').click();await button('完成').waitFor();
  await win.evaluate(w=>w.setContentSize(960,620));await page.waitForFunction(()=>innerWidth===960);
  await button('完成').focus();await page.screenshot({path:path.join(shots,'backend-database.png')});
  assert.deepEqual(effective(front),['other',name(frontId)].sort());
  assert.deepEqual(effective(back),['other','rei-database',name(backId)].sort());
  assert.deepEqual(effective(outside),['other']);
  await codexTool(front,name(frontId),'search_documents');
  await codexTool(back,'rei-database','list_connections');
  for(const [repo,id,title] of [[front,frontId,'订单前端开发说明'],[back,backId,'订单后端开发说明']]){
    for(const clientName of ['codex','cursor']){
      const content=await readFile(configPath(repo,clientName),'utf8');
      assert.doesNotMatch(content,/Bearer |Authorization|http_headers/);
      const entries=clientName==='codex'?parseToml(content).mcp_servers:parseJsonc(content).mcpServers;
      assert.deepEqual(Object.keys(entries).sort(),(repo===back?[name(id),'rei-database']:[name(id)]).sort());
      const entry=entries[name(id)];
      assert.ok(!path.resolve(entry.args[1]).startsWith(repo+path.sep));
      assert.equal((await stat(entry.args[1])).mode&0o777,0o600);
      const peer=await connect(entry,repo);
      const result=await peer.callTool({name:'search_documents',arguments:{}});
      assert.ok(!result.isError);assert.deepEqual(JSON.parse(result.content[0].text).items.map(r=>r.title),[title]);
      if(repo===back){
        const db=await connect(entries['rei-database'],back);
        assert.ok((await db.listTools()).tools.some(t=>t.name==='list_connections'));
        if(clientName==='codex')await assert.rejects(connect(entry,front));
      }
    }
  }
  const nested=path.join(back,'web');
  await mkdir(nested);
  const nestedId=await create('嵌套前端',nested);
  const backFile=configPath(back,'codex');
  const backSettings=await readFile(backFile,'utf8');
  await writeFile(backFile,backSettings+'\n[mcp_servers.rei-project-abcdef123456]\nurl="http://127.0.0.1:1234/mcp"\n');
  await assert.rejects(serviceConfig(nestedId,'codex'),/上级目录/);
  await writeFile(backFile,backSettings);
  await serviceConfig(nestedId,'codex');
  const backServers=parseToml(backSettings).mcp_servers;
  await assert.rejects(connect(backServers[name(backId)],nested));
  await assert.rejects(connect(backServers['rei-database'],nested));
  await codexTool(nested,name(nestedId),'search_documents');
  await codexTool(nested,name(backId),'save_project_api',false);
  await codexTool(nested,'rei-database','list_connections',false);
  console.log('PASS trusted Codex chooses frontend/backend repositories; Cursor repo configs; authenticated stdio project and DB tools; old global migration; private credentials and stale previews.');
}finally{await Promise.allSettled(clients.map(c=>c.close()));await app?.close();await rm(root,{recursive:true,force:true});}
