import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import {withCodexTools} from './codex-mcp-tools.mjs';
import { once,EventEmitter } from 'node:events';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parse } from 'smol-toml';

// Optional --postgres acceptance uses a disposable cluster and never connects to a configured database.
export async function startRoutingFixture(root) {
  const cluster = path.join(root,'pg');
  const socket = await mkdtemp('/tmp/rei-agent-db-');
  const env = {...process.env,LC_ALL:'C'};
  const probe = createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const {port} = probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const password = randomUUID();
  let started = false;
  const close = async () => {
    if (started) execFileSync('pg_ctl',['-D',cluster,'-m','fast','-w','stop'],{env});
    await rm(socket,{recursive:true,force:true});
  };
  const sql = (database,input) => execFileSync('psql',['-Xq','-v','ON_ERROR_STOP=1','-h',socket,'-p',String(port),'-U','fixture_admin',database],{input,env});
  try {
    execFileSync('initdb',['-D',cluster,'-U','fixture_admin','--encoding=UTF8','--auth-local=trust','--auth-host=scram-sha-256'],{env});
    execFileSync('pg_ctl',['-D',cluster,'-l',path.join(root,'pg.log'),'-o','-h 127.0.0.1 -p '+port+' -k '+socket,'-w','start'],{env});
    started = true;
    sql('postgres',"CREATE ROLE reviewer LOGIN PASSWORD '"+password+"'; CREATE DATABASE orders_qa; CREATE DATABASE orders_dev;");
    for (const database of ['orders_qa','orders_dev']) {
      sql(database,"CREATE TABLE public.environment_marker(id integer PRIMARY KEY,label text); INSERT INTO public.environment_marker VALUES (1,'"+database+"'); GRANT SELECT,UPDATE(label) ON public.environment_marker TO reviewer;");
    }
    sql('orders_qa',`CREATE SCHEMA sales;
      CREATE TABLE sales.orders(order_id integer, customer_id integer, created_at timestamp, status text, currency text, net_amount numeric, tax_amount numeric, total_amount numeric);
      CREATE TABLE sales.customers(customer_id integer, display_name text, joined_at date);
      CREATE VIEW sales.order_totals AS SELECT order_id,total_amount FROM sales.orders;
      GRANT USAGE ON SCHEMA sales TO reviewer; GRANT SELECT ON ALL TABLES IN SCHEMA sales TO reviewer;`);
    return {port,password,sql,close};
  } catch (error) { await close(); throw error; }
}

export async function verifyDatabaseRouting(page, app, directory, projectId, profiles) {
  await symlink(path.resolve('node_modules'),path.join(directory,'node_modules'),'dir');
  await writeFile(path.join(directory,'check-environment.mjs'),[
    "import pg from 'pg';",
    "const client = new pg.Client({connectionString:process.env.DATABASE_URL});",
    "await client.connect();",
    "try { console.log((await client.query('SELECT label FROM public.environment_marker')).rows[0].label); } finally { await client.end(); }",
  ].join('\n'));
  const ipc = operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const mcp = new Client({name:'environment-routing-acceptance',version:'1'});
  assert.equal((await ipc({action:'state'})).endpoint,undefined);
  try {
    const global=process.argv.includes('--antigravity');
    if(global)await app.evaluate((_,home)=>{process.env.HOME=home;},path.dirname(directory));
    const install=()=>page.evaluate(async ({id,client})=>{
      const agent=window.reiPanel.projectAgent;
      const preview=await agent.setupClient(id,{client,action:'inspect'});
      return (await agent.setupClient(id,{client,action:'install',revision:preview.revision})).file;
    },{id:projectId,client:global?'antigravity':'codex'});
    const file=await install();
    const raw=await readFile(file,'utf8');
    const servers=global?JSON.parse(raw).mcpServers:parse(raw).mcp_servers;
    assert.deepEqual(Object.keys(servers),['rei-project']);
    const entry=servers['rei-project'];
    await mcp.connect(new StdioClientTransport({command:entry.command,args:entry.args,env:{...process.env,...entry.env},cwd:global?'/':directory,stderr:'pipe'}));
    const names=async()=>new Set((await mcp.listTools()).tools.map(tool=>tool.name));
    assert.equal(mcp.getServerCapabilities().tools.listChanged,true);
    const changes=new EventEmitter();
    mcp.setNotificationHandler(ToolListChangedNotificationSchema,()=>{changes.emit('refresh');});
    const nextList=()=>once(changes,'refresh',{signal:AbortSignal.timeout(6000)}).then(names);
    const dbOnly=await names();
    assert.ok(dbOnly.has('request_access') && dbOnly.has('request_update_connection'));
    assert.ok(!dbOnly.has('save_document') && !dbOnly.has('save_project_api'));
    const withProject=args=>global?{...args,projectId}:args;
    for(const excluded of profiles.slice(2))assert.equal((await mcp.callTool({name:'request_access',arguments:withProject({connectionId:excluded.id,purpose:'测试连接范围'})})).isError,true);
    const call = async (name,args) => {
      const reply=await mcp.callTool({name,arguments:withProject(args)});
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    const evidence=path.resolve(process.env.REI_TEST_DB_SCREENSHOTS || 'docs/plans/assets/database-project-review');
    await mkdir(evidence,{recursive:true});
    const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
    const dialog=name=>page.getByRole('dialog',{name,exact:true});
    const {connections} = await call('list_connections',{projectId});
    assert.deepEqual(new Set(connections.map(c=>c.connectionId)),new Set(profiles.slice(0,2).map(c=>c.id)));
    const rules=await readFile(path.join(directory,'AGENTS.md'),'utf8');
    const routes=rules.split(/\r?\n/).filter(line=>line.startsWith('- {"name":')).map(line=>JSON.parse(line.slice(2)));
    for (const db of ['orders_qa','orders_dev']) {
      const route=routes.find(r=>r.database===db);
      const matches=connections.filter(c=>c.name===route.name && c.database===db && c.connectionId===route.connectionId);
      assert.equal(matches.length,1);
      const {id}=await call('request_access',{connectionId:matches[0].connectionId,purpose:'核对 '+db+' 环境标记'});
      assert.equal((await call('access_status',{id})).status,'active');
      const sql='SELECT label FROM public.environment_marker';
      assert.equal((await ipc({action:'state'})).grants.find(g=>g.id===id).projectReadonly,true);
      assert.match(JSON.stringify(await call('query_sql',{id,sql})),new RegExp(db));
      if(db==='orders_qa'){
        assert.equal(await dialog('AI 数据库访问').count(),0);
        await button(page.locator('.rail'),'数据库').click();
        await button(page,'临时授权总览').click();
        await button(dialog('临时授权总览'),'核对 orders_qa 环境标记').click();
        await button(dialog('授权详情'),'查看读取范围').click();
        const scope=dialog('账号读取范围');
        await scope.getByRole('navigation',{name:'可读对象'}).getByRole('button',{name:'sales orders',exact:true}).click();
        await scope.getByRole('listitem').filter({hasText:'customer_id'}).waitFor();
        await scope.screenshot({path:path.join(evidence,'read-scope.png'),animations:'disabled'});
        await scope.getByRole('searchbox').fill('net_amount');
        assert.equal(await scope.getByRole('navigation').getByRole('button').count(),1);
        await button(scope,'刷新读取范围').click();
        await scope.getByRole('listitem').filter({hasText:'net_amount'}).waitFor();
        await page.keyboard.press('Escape');
        await button(dialog('授权详情'),'关闭').click();
      }
      const {run}=await call('request_script_run',{id,cwd:directory,script:'check-environment.mjs',args:[]});
      assert.equal((await call('script_run_status',{id,run})).status,'pending');
      await ipc({action:'approveScript',id:run,revision:1});
      let result;
      for (let i=0;i<120;i++) {
        result=await call('script_run_status',{id,run});
        if (!['running','pending'].includes(result.status)) break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(result.exitCode,0,result.stderr);
      assert.equal(result.stdout.trim(),db);
      if(db==='orders_qa'){
        const table={schema:'public',name:'environment_marker'};
        const state=await ipc({action:'state'});
        const endpoint=state.endpoints.find(ep=>ep.profile===matches[0].connectionId);
        await ipc({action:'writePolicy',target:endpoint.target,table,confirm:true});
        const update=await call('request_update_connection',{id,purpose:'验证逐条审批',tables:[{...table,columns:['label']}]});
        const edit={id:update.id,table,key:[{column:'id',value:1}],changes:[{column:'label',value:'reviewed'}]};
        for(const grantId of [id,update.id])assert.equal((await mcp.callTool({name:'propose_update',arguments:withProject({...edit,id:grantId})})).isError,true);
        const approval=dialog('AI 数据库访问');
        await approval.locator('#db-approval-'+update.id).waitFor();
        assert.equal(await approval.getByRole('combobox',{name:'查看连接'}).inputValue(),matches[0].connectionId);
        assert.equal(await button(approval,'启用 MCP').count(),0);
        assert.equal(await approval.getByRole('region',{name:'允许客户端申请的数据库'}).count(),0);
        await approval.screenshot({path:path.join(evidence,'review-connection.png'),animations:'disabled'});
        await ipc({action:'approveUpdateScope',id:update.id,tables:update.requestedUpdates,minutes:15});
        const proposal=await call('propose_update',edit);
        assert.equal(proposal.status,'pending');
        assert.match(JSON.stringify(await call('query_sql',{id,sql})),/orders_qa/);
        await ipc({action:'approveUpdate',id:proposal.proposal,revision:proposal.revision});
        assert.equal((await call('update_status',{id:update.id,proposal:proposal.proposal})).status,'committed');
        assert.match(JSON.stringify(await call('query_sql',{id,sql})),/reviewed/);
        await call('release_access',{id:update.id});
      }
      assert.equal((await call('release_access',{id})).status,'released');
    }
    const review=dialog('AI 数据库访问');
    if(await review.isVisible())await button(review,'关闭').click();
    await button(page,'临时授权总览').click();
    const overview=dialog('临时授权总览');
    await button(overview,'核对 orders_dev 环境标记').waitFor();
    await overview.screenshot({path:path.join(evidence,'overview.png'),animations:'disabled'});
    await button(overview,'关闭').click();
    await button(page.locator('.rail'),'表格').click();
    await page.getByRole('button',{name:/数据库临时授权/}).click();
    const grid=page.getByRole('table',{name:'全部临时授权'});
    await button(grid,'核对 orders_dev 环境标记').waitFor();
    await page.screenshot({path:path.join(evidence,'tables.png'),animations:'disabled'});
    await page.getByRole('searchbox',{name:'搜索用途'}).fill('orders_dev 环境');
    assert.equal(await grid.locator('tbody tr').count(),1);
    await button(grid,'核对 orders_dev 环境标记').click();
    await dialog('授权详情').getByText('已归还',{exact:false}).first().waitFor();
    await button(dialog('授权详情'),'关闭').click();
    assert.deepEqual(await page.evaluate(async()=>{
      const t=window.reiPanel.tables;
      const item=(await t.list()).value.find(s=>s.name==='数据库临时授权');
      const doc=(await t.get(item.id)).value;
      const results=await Promise.all([t.updateMeta({tableId:item.id,name:'改名'}),t.remove(item.id),t.undo(item.id),
        t.apply(item.id,{kind:'row.delete',rowId:doc.rows[0].id})]);
      return results.map(r=>r.ok?'allowed':r.error.message);
    }),Array(4).fill('系统表由工作台维护，只能读取。'));
    const apply=options=>page.evaluate(async({projectId,options})=>{
      const agent=window.reiPanel.projectAgent;
      const diff=await agent.preview(projectId,options);
      await agent.apply(projectId,options,diff.hash);
    },{projectId,options});
    const {id}=await call('request_access',{connectionId:profiles[0].id,purpose:'验证停用会撤销授权'});
    assert.equal((await call('access_status',{id})).status,'active');
    for(const [documents,manageApis,includeDatabase] of [[false,true,false],[true,false,false],[true,false,true],[false,true,true],[true,true,true],[true,true,false]]){
      const [exposed]=await Promise.all([nextList(),apply({documents,manageApis,includeDatabase})]);
      assert.equal(exposed.has('save_document'),documents);
      assert.equal(exposed.has('save_project_api'),manageApis);
      assert.equal(exposed.has('request_access'),includeDatabase);
    }
    assert.equal((await ipc({action:'state'})).grants.find(g=>g.id===id).status,'revoked');
    if(!global && process.argv.includes('--codex')){
      await withCodexTools(directory,{...process.env,CODEX_HOME:path.dirname(file)},async openChat=>{
        const existingChat=await openChat();
        assert.ok(!(await existingChat('rei-project')).has('list_connections'));
        const [updated]=await Promise.all([nextList(),apply({documents:true,manageApis:true,includeDatabase:true})]);
        assert.ok(updated.has('request_access'));
        const freshChat=await openChat();
        const tools=await freshChat('rei-project');
        assert.ok(tools.has('request_access') && tools.has('list_connections') && tools.has('save_document'));
        console.log('PASS same Codex app server discovers newly enabled database tools in a fresh chat.');
      },process.env.REI_TEST_CODEX_BIN);
    }
    const [empty]=await Promise.all([nextList(),apply({documents:false,manageApis:false,includeDatabase:false})]);
    assert.equal(empty.size,0);
    assert.equal(await page.evaluate(async id=>(await window.reiPanel.projectAgent.status(id)).enabled,projectId),false);
    const [restored]=await Promise.all([nextList(),apply({documents:false,manageApis:false,includeDatabase:true,connectionIds:profiles.slice(0,2).map(p=>p.id)})]);
    if(global){
      assert.equal(restored.size,0);
      const [authorized]=await Promise.all([nextList(),install()]);
      assert.ok(authorized.has('request_access'));
    }else assert.ok(restored.has('request_access'));
    assert.equal((await ipc({action:'state'})).endpoint,undefined);
    console.log('PASS PostgreSQL QA and Dev: automatic read grants, approved script runs and individually confirmed updates, distinct database markers, both grants released.');
  } finally { await mcp.close(); }
}
