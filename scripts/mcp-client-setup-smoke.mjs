import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {withCodexTools} from './codex-mcp-tools.mjs';
import {mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseToml} from 'smol-toml';
import {parse as parseJsonc} from 'jsonc-parser';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {ListRootsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {pathToFileURL} from 'node:url';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {_electron} from 'playwright-core';
import electron from 'electron';

const root=await realpath(await mkdtemp(path.join(tmpdir(),'rei-repo-mcp-')));
const home=path.join(root,'home'),codex=path.join(home,'codex'),profile=path.join(root,'app');
const front=path.join(root,'frontend'),back=path.join(root,'backend'),outside=path.join(root,'other');
const codexUser=path.join(codex,'config.toml'),cursorUser=path.join(home,'.cursor','mcp.json');
const configPath=(repo,client)=>client==='codex'?path.join(repo,'.codex/config.toml'):path.join(repo,'.cursor/mcp.json');
const shots=path.resolve(process.env.REI_TEST_SCREENSHOTS || 'docs/plans/assets/shared-project-mcp');
const editorShots=path.resolve(process.env.REI_TEST_EDITOR_SCREENSHOTS || 'docs/plans/assets/mcp-editors');
const grantShot=path.resolve('docs/plans/assets/mcp-editors/antigravity-global.png');
const claudeDir=path.join(home,'claude-profile');
function hasCli(command) {
  return spawnSync(command,['--version'],{stdio:'ignore'}).error?.code !== 'ENOENT';
}
const editors=[
  {key:'antigravity',label:'Antigravity',user:path.join(home,'.gemini/config/mcp_config.json'),local:'.agents/mcp_config.json',servers:'mcpServers'},
  {key:'vscode',label:'VS Code',user:path.join(home,'Library/Application Support/Code/User/mcp.json'),local:'.vscode/mcp.json',servers:'servers'},
  {key:'claude',label:'Claude Code',user:path.join(claudeDir,'.claude.json'),local:'.mcp.json',servers:'mcpServers'},
];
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
async function connect(entry,cwd,roots) {
  const client=new Client({name:'repo-smoke',version:'1.0'},roots?{capabilities:{roots:{listChanged:true}}}:{});
  if(roots)client.setRequestHandler(ListRootsRequestSchema,async()=>({roots:roots.map(dir=>({uri:pathToFileURL(dir).href}))}));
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
  await withCodexTools(repo,env,async openChat=>{
    const tools=await openChat();
    assert.equal((await tools(server,{allowUnavailable:!expected})).has(tool),expected,'Unexpected Codex tools for '+server);
  });
}

try{
  await Promise.all([front,back,outside,codex,path.dirname(cursorUser),profile,shots,editorShots].map(dir=>mkdir(dir,{recursive:true})));
  for(const dir of [front,back,outside])execFileSync('git',['init','-q',dir]);
  await Promise.all([writeFile(codexUser,codexOriginal+oldCodex),writeFile(cursorUser,JSON.stringify(cursorOriginal,null,2)),
    writeFile(path.join(profile,'navigation.json'),'["projects","database"]')]);
  const packaged=process.argv.includes('--packaged');
  app=await _electron.launch({executablePath:packaged?path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'):electron,
    args:[...(packaged?[]:['.']),'--core-user-data='+profile,'--use-mock-keychain'],env:desktopEnv});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);
  await app.evaluate((_,paths)=>{process.env.HOME=paths.home;process.env.USERPROFILE=paths.home;process.env.CODEX_HOME=paths.codex;process.env.CLAUDE_CONFIG_DIR=paths.claudeDir;},{home,codex,claudeDir});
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
  const duplicate=await create('订单前端副本',front);
  await app.evaluate(({clipboard})=>{let copied='';clipboard.writeText=s=>{copied=s};clipboard.readText=()=>copied;});
  await page.evaluate(id=>window.reiPanel.projectAgent.copyConfig(id),duplicate);
  const retired=await app.evaluate(({clipboard})=>Object.values(JSON.parse(clipboard.readText()).mcpServers)[0]);
  const archive=async id=>page.evaluate(async id=>{
    const projects=window.reiPanel.projects,p=await projects.get({id});
    const r=await projects.setArchived({id,expectedRevision:p.value.revision,archived:true});
    if(!r.ok)throw Error(r.error.message);
  },id);
  const oldName=name(duplicate),oldLocal=configPath(front,'codex');
  const privateDir=path.join(profile,'mcp-client-bindings');
  const binding=path.join(privateDir,createHash('sha256').update(JSON.stringify([front,oldName,'codex'])).digest('hex')+'.json');
  await mkdir(path.dirname(oldLocal),{recursive:true});await mkdir(privateDir,{recursive:true});
  const previous='# ReiPanel MCP '+oldName+' begin\n[mcp_servers.'+oldName+']\ncommand="node"\nargs='+JSON.stringify([path.join(privateDir,'mcp-repository-bridge.cjs'),binding])+'\n# ReiPanel MCP '+oldName+' end\n';
  await writeFile(oldLocal,'# 仓库设置\n'+previous);await writeFile(binding,'{}');
  const credentials=path.join(profile,'project-agent.sqlite'),backup=path.join(root,'before-archive.sqlite');
  execFileSync('sqlite3',[credentials,"VACUUM INTO '"+backup.replaceAll("'","''")+"'"]);
  await archive(duplicate);
  for(let i=0;i<60 && (await readFile(oldLocal,'utf8')).includes(oldName);i++)await delay(50);
  assert.equal(await readFile(oldLocal,'utf8'),'# 仓库设置\n');
  await assert.rejects(stat(binding),{code:'ENOENT'});
  assert.equal((await fetch(retired.url,{method:'POST',headers:retired.headers})).status,401);
  // An old installation can still have a stale managed block following an earlier archive.
  await writeFile(oldLocal,'# 仓库设置\n'+previous);
  const button=name=>page.getByRole('button',{name,exact:true});
  const modal=page.getByRole('dialog',{name:'连接 AI 客户端'});
  await button('项目').click();await page.locator('.project-card-head').filter({hasText:'订单前端'}).click();
  await button('注入项目 Agent').click();await button('连接 AI 客户端').click();
  await modal.getByText(codexUser,{exact:true}).waitFor();
  await modal.getByText(/将替换旧项目连接.*rei-project-123456789abc/).waitFor();
  await page.screenshot({path:path.join(shots,'frontend-migration.png')});
  await writeFile(codexUser,codexOriginal+oldCodex+'# 外部编辑\n');
  await button('迁移到共享连接').click();await modal.getByRole('alert').getByText(/已变化/).waitFor();
  await button('重新读取').click();await button('迁移到共享连接').click();await button('完成').waitFor();
  await modal.getByText(/重新打开项目会话/).waitFor();
  await modal.screenshot({path:path.join(shots,'shared-installed.png')});
  assert.equal(await readFile(oldLocal,'utf8'),'# 仓库设置\n');
  const sharedEntries=new Map();
  const opts=modal.getByRole('combobox',{name:'AI 客户端'});
  for(const editor of editors){
    await mkdir(path.dirname(editor.user),{recursive:true});
    const extra={notes:'保留用户设置',[editor.servers]:{other:{command:'echo',args:['demo']}}};
    const comment=editor.key==='vscode'?'// 保留 VS Code 注释\n':'';
    // Protect unrelated fields and catch an editor changing the file after preview.
    await writeFile(editor.user,comment+JSON.stringify(extra,null,2));
    await opts.selectOption(editor.key);
    await modal.getByText(editor.user,{exact:true}).waitFor();
    if(editor.key==='antigravity')await modal.screenshot({path:grantShot});
    await writeFile(editor.user,comment+JSON.stringify({...extra,theme:'local'},null,2));
    await button(editor.key==='antigravity'?'授权当前项目':'添加到 '+editor.label).click();
    await modal.getByRole('alert').getByText(/已变化/).waitFor();
    await button('重新读取').click();
    await button(editor.key==='antigravity'?'授权当前项目':'添加到 '+editor.label).click();
    await button('完成').waitFor();
    const raw=await readFile(editor.user,'utf8');
    const parsed=parseJsonc(raw);
    assert.equal(parsed.theme,'local');assert.deepEqual(parsed[editor.servers].other,extra[editor.servers].other);
    if(comment)assert.ok(raw.startsWith(comment));
    assert.doesNotMatch(raw,/Bearer |Authorization/);
    const entry=parsed[editor.servers]['rei-project'];
    if(editor.key==='vscode')assert.equal(entry.type,'stdio');
    if(editor.key==='antigravity')await modal.screenshot({path:path.join(editorShots,'antigravity.png')});
    sharedEntries.set(editor.key,entry);
    const reread=await page.evaluate(({id,client})=>window.reiPanel.projectAgent.setupClient(id,{client,action:'inspect'}),{id:frontId,client:editor.key});
    assert.equal(reread.status,'configured');
    if(editor.key==='antigravity' && hasCli('agy'))assert.match(execFileSync('agy',['mcp','list'],{cwd:front,env,encoding:'utf8'}),/rei-project\s+stdio/);
    if(editor.key==='claude' && hasCli('claude'))assert.match(execFileSync('claude',['mcp','get','rei-project'],{cwd:front,env:{...env,CLAUDE_CONFIG_DIR:claudeDir},encoding:'utf8'}),/Connected|已连接/i);
  }
  await button('完成').click();await button('取消').click();
  const serviceConfig=async(id,client)=>{
    await page.evaluate(async({id,client})=>{
      const setup=input=>window.reiPanel.projectAgent.setupClient(id,input);
      const preview=await setup({action:'inspect',client});
      if(preview.status!=='configured')await setup({action:'install',client,revision:preview.revision});
    },{id,client});
  };
  await serviceConfig(frontId,'cursor');
  assert.deepEqual(Object.keys(parseToml(await readFile(codexUser,'utf8')).mcp_servers).sort(),['other','rei-database','rei-project']);
  assert.equal(parseToml(await readFile(codexUser,'utf8')).mcp_servers.other.url,unrelated);
  assert.ok((await readFile(codexUser,'utf8')).includes('# 外部编辑'));
  assert.equal(parseJsonc(await readFile(cursorUser,'utf8')).mcpServers.other.url,unrelated);
  await page.evaluate(async()=>{await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'start',profiles:[]}});});
  await button('数据库').click();await button('AI 访问').click();
  const cred=page.getByRole('group',{name:'默认客户端',exact:true});
  await cred.getByRole('button',{name:'连接 AI 客户端'}).click();
  await modal.getByRole('combobox',{name:'目标仓库'}).selectOption(backId);
  await modal.getByText(configPath(back,'codex'),{exact:true}).waitFor();
  await button('迁移并接入仓库').click();await button('完成').waitFor();
  await modal.getByRole('combobox',{name:'AI 客户端'}).selectOption('cursor');
  await modal.getByText(configPath(back,'cursor'),{exact:true}).waitFor();
  await button('迁移并接入仓库').click();await button('完成').waitFor();
  await win.evaluate(w=>w.setContentSize(960,620));await page.waitForFunction(()=>innerWidth===960);
  await button('完成').focus();await page.screenshot({path:path.join(shots,'backend-database.png')});
  for(const editor of editors){
    await opts.selectOption(editor.key);
    const local=path.join(back,editor.local);
    await modal.getByText(local,{exact:true}).waitFor();
    await button('添加到 '+editor.label).click();
    await button('完成').waitFor();
    const entry=parseJsonc(await readFile(local,'utf8'))[editor.servers]['rei-database'];
    assert.doesNotMatch(JSON.stringify(entry),/Bearer |Authorization/);
    const peer=await connect(entry,back);
    assert.ok((await peer.listTools()).tools.some(t=>t.name==='list_connections'));
    if(editor.key==='antigravity'){
      const outsideDb=await connect(entry,front);
      assert.deepEqual((await outsideDb.listTools()).tools,[]);
    } else await assert.rejects(connect(entry,front));
    if(editor.key==='vscode')await modal.screenshot({path:path.join(editorShots,'vscode-database.png')});
  }
  const globalEntry=sharedEntries.get('antigravity');
  const globalPeer=await connect(globalEntry,'/',[]);
  const allowed=async()=> (await globalPeer.listTools()).tools.find(t=>t.name==='search_documents').inputSchema;
  assert.deepEqual((await allowed()).properties.projectId.enum,[frontId]);
  assert.ok((await allowed()).required.includes('projectId'));
  const globalSearch=projectId=>globalPeer.callTool({name:'search_documents',arguments:{projectId}});
  await assert.rejects(globalSearch(undefined),/projectId/);
  await assert.rejects(globalSearch(backId),/未授权/);
  assert.equal(JSON.parse((await globalSearch(frontId)).content[0].text).items[0].title,'订单前端开发说明');
  await serviceConfig(backId,'antigravity');
  assert.deepEqual(new Set((await allowed()).properties.projectId.enum),new Set([frontId,backId]));
  assert.equal(JSON.parse((await globalSearch(backId)).content[0].text).items[0].title,'订单后端开发说明');
  const multi=await connect(globalEntry,outside,[front,back]);
  assert.ok(!(await multi.callTool({name:'search_documents',arguments:{projectId:backId}})).isError);
  assert.deepEqual(effective(front),['other','rei-project']);
  assert.deepEqual(effective(back),['other','rei-database','rei-project']);
  assert.deepEqual(effective(outside),['other','rei-project']);
  await codexTool(front,'rei-project','search_documents');
  await codexTool(outside,'rei-project','search_documents',false);
  await codexTool(back,'rei-database','list_connections');
  const codexEntry=parseToml(await readFile(codexUser,'utf8')).mcp_servers['rei-project'];
  const cursorEntry=parseJsonc(await readFile(cursorUser,'utf8')).mcpServers['rei-project'];
  for(const [repo,id,title] of [[front,frontId,'订单前端开发说明'],[back,backId,'订单后端开发说明']]){
    for(const entry of [codexEntry,cursorEntry,sharedEntries.get('vscode'),sharedEntries.get('claude')]){
      assert.doesNotMatch(JSON.stringify(entry),/Bearer |Authorization/);
      assert.equal((await stat(path.join(entry.args[1],id+'.json'))).mode&0o777,0o600);
      const peer=await connect(entry,repo);
      const listed=(await peer.listTools()).tools.find(t=>t.name==='search_documents');
      assert.deepEqual(listed.inputSchema.properties.projectId.enum,[id]);
      const result=await peer.callTool({name:'search_documents',arguments:{projectId:id}});
      assert.ok(!result.isError);assert.deepEqual(JSON.parse(result.content[0].text).items.map(r=>r.title),[title]);
      await assert.rejects(peer.callTool({name:'search_documents',arguments:{projectId:id===frontId?backId:frontId}}),/projectId/);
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
  const nestedClient=await connect(codexEntry,nested);
  assert.ok(!(await nestedClient.callTool({name:'search_documents',arguments:{projectId:nestedId}})).isError);
  await assert.rejects(connect(backServers['rei-database'],nested));
  await codexTool(nested,'rei-project','search_documents');

  await codexTool(nested,'rei-database','list_connections',false);
  await assert.rejects(globalSearch(nestedId),/未授权/);
  await serviceConfig(nestedId,'antigravity');
  assert.ok(!(await globalSearch(nestedId)).isError);
  await archive(nestedId);
  await assert.rejects(globalSearch(nestedId),/未授权/);
  await assert.rejects(nestedClient.callTool({name:'search_documents',arguments:{projectId:nestedId}}));
  // Simulate an upgrade from the previous version, which kept the archived project's credential.
  await Promise.allSettled(clients.splice(0).map(c=>c.close()));await app.close();app=undefined;
  execFileSync('sqlite3',[credentials,"ATTACH '"+backup.replaceAll("'","''")+"' AS older; INSERT INTO credentials SELECT * FROM older.credentials WHERE project_id='"+duplicate+"'"]);
  await writeFile(oldLocal,'# 仓库设置\n'+previous);await writeFile(binding,'{}');
  app=await _electron.launch({executablePath:packaged?path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'):electron,
    args:[...(packaged?[]:['.']),'--core-user-data='+profile,'--use-mock-keychain'],env:desktopEnv});
  const reopened=await app.firstWindow();
  await reopened.waitForFunction(()=>Boolean(window.reiPanel?.projectAgent));
  assert.equal((await reopened.evaluate(id=>window.reiPanel.projectAgent.status(id),duplicate)).enabled,false);
  assert.equal((await fetch(retired.url,{method:'POST',headers:retired.headers})).status,401);
  assert.equal(await readFile(oldLocal,'utf8'),'# 仓库设置\n');
  await assert.rejects(stat(binding),{code:'ENOENT'});
  const restored=await connect(codexEntry,front);
  assert.ok(!(await restored.callTool({name:'search_documents',arguments:{projectId:frontId}})).isError);
  const reopenedGlobal=await connect(globalEntry,'/');
  assert.ok(!(await reopenedGlobal.callTool({name:'search_documents',arguments:{projectId:frontId}})).isError);
  await reopened.evaluate(id=>window.reiPanel.projectAgent.disable(id),backId);
  await assert.rejects(reopenedGlobal.callTool({name:'search_documents',arguments:{projectId:backId}}),/未授权/);
  console.log('PASS Antigravity global MCP from /, tool schemas, explicit grants, dispatch, revocation and restart.');
  console.log('PASS archived duplicate relinquishes repository and credentials; one shared entry, projectId isolation; trusted Codex chooses frontend/backend repositories; Cursor repo configs; authenticated stdio project and DB tools; old global migration; private credentials and stale previews.');
}finally{await Promise.allSettled(clients.map(c=>c.close()));await app?.close();await rm(root,{recursive:true,force:true});}
