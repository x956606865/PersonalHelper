import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client} from 'pg';
import {Client as Mcp} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const shots=path.resolve(process.env.REI_DB_MULTI_MCP_DIR??'docs/plans/assets/database-multi-mcp');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const sql='SELECT environment FROM ops.environment_marker WHERE id=$1';

export async function exercise(app,page,psql,local,remote,qaName,prodName){
  await mkdir(shots,{recursive:true});
  for(const [db,marker] of [[local,'QA'],[remote,'PROD']]){
    psql(db,`CREATE TABLE ops.environment_marker(id int PRIMARY KEY,environment text);
      INSERT INTO ops.environment_marker VALUES (1,'${marker}'); GRANT SELECT ON ops.environment_marker TO browser`);
  }
  await button(page,'AI 访问').click();
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'}),mcpClients=[],pgClients=[];
  const state=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
  // Exercise the real copy buttons, while keeping both credentials off the system clipboard.
  await app.evaluate(({clipboard})=>{
    const original=clipboard.writeText;
    globalThis.restoreMultiClipboard=()=>{clipboard.writeText=original;delete globalThis.multiClipboard;};
    clipboard.writeText=s=>{globalThis.multiClipboard=s;};
  });
  async function start(){
    await dialog.getByRole('checkbox',{name:qaName+' · inventory'}).check();
    await dialog.getByRole('checkbox',{name:prodName+' · inventory'}).check();
    await button(dialog,'启用 MCP').click();
    await button(dialog,'复制客户端配置').click();await button(dialog,'已复制配置').waitFor();
    const servers=await app.evaluate(()=>JSON.parse(globalThis.multiClipboard).mcpServers);
    assert.deepEqual(Object.keys(servers),['rei-database']);
    const config=servers['rei-database'];
    const mcp=new Mcp({name:'inventory-client',version:'1'});mcpClients.push(mcp);
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call=(name,args)=>mcp.callTool({name,arguments:args});
    const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    return {config,call,data};
  }
  async function connect(env,id){
    const {uri}=await env.data('get_readonly_connection',{id});
    const pg=new Client({connectionString:uri,application_name:'同名库核对脚本'});
    pg.on('error',()=>{});pgClients.push(pg);await pg.connect();return {pg,uri};
  }
  async function history(id){
    const {entries}=await state({action:'history',id});
    const result=[];
    for(const entry of entries.filter(e=>e.operation==='query' && e.outcome==='success')){
      assert.equal(entry.sql,sql);
      const archived=await state({action:'result',id:entry.id});
      result.push({session:entry.session.id,marker:archived.result.rows[0][0]});
    }
    return result;
  }
  try{
    const client=await start();
    const {connections}=await client.data('list_connections',{});
    assert.equal(connections.length,2);
    const qa=connections.find(c=>c.name===qaName).connectionId,prod=connections.find(c=>c.name===prodName).connectionId;
    assert.notEqual(qa,prod);assert.equal((await state({action:'state'})).endpoints.length,0);
    const request={purpose:'核对订单环境'};
    assert.ok((await client.call('request_access',request)).isError);
    const qaId=(await client.data('request_access',{...request,connectionId:qa})).id;
    const prodId=(await client.data('request_access',{...request,connectionId:prod})).id;
    assert.ok((await client.call('get_readonly_connection',{id:qaId})).isError);
    const qaGrant=dialog.locator('#db-approval-'+qaId),prodGrant=dialog.locator('#db-approval-'+prodId);
    for(const [card,name] of [[qaGrant,qaName],[prodGrant,prodName]]){
      await card.waitFor();
      assert.deepEqual(await card.locator('.db-grant-target dd').allTextContents(),['未关联项目',name,'inventory']);
    }
    await button(qaGrant,'批准使用账号').click();await button(qaGrant,'撤销授权').waitFor();
    assert.equal((await client.data('access_status',{id:prodId})).status,'pending');
    assert.ok((await client.call('list_tables',{id:qaId,connectionId:prod})).isError);
    assert.ok((await client.call('query_sql',{id:qaId,connectionId:prod,sql:'SELECT 1'})).isError);
    await button(prodGrant,'批准使用账号').click();await button(prodGrant,'撤销授权').waitFor();
    const a=await connect(client,qaId),b=await connect(client,prodId);
    const read=async pg=>(await pg.query(sql,[1])).rows[0].environment;
    assert.equal(await read(a.pg),'QA');assert.equal(await read(b.pg),'PROD');
    await dialog.locator('.db-access-body').evaluate(el=>el.scrollTop=0);
    const list=dialog.getByRole('region',{name:'允许客户端申请的数据库'});
    const spacing=await list.evaluate(el=>{
      const box=el.getBoundingClientRect();
      const [first,second]=Array.from(el.querySelectorAll('label'),label=>label.getBoundingClientRect());
      return {rowHeight:first.height,rowGap:second.top-first.bottom,leftInset:first.left-box.left,rightInset:box.right-first.right,
        sectionGap:el.nextElementSibling.getBoundingClientRect().top-box.bottom};
    });
    assert.ok(spacing.rowHeight>=40 && spacing.rowGap>=6 && spacing.leftInset>=16 && spacing.rightInset>=16 && spacing.sectionGap>=18,JSON.stringify(spacing));
    await dialog.screenshot({path:path.join(shots,'both-running.png')});
    const ended=new Promise(resolve=>a.pg.once('end',resolve));
    await dialog.getByRole('checkbox',{name:qaName+' · inventory'}).uncheck();await ended;
    await qaGrant.getByText('已撤销',{exact:true}).waitFor();await prodGrant.getByText('已授权',{exact:true}).waitFor();
    await assert.rejects(a.pg.query(sql,[1]));
    const stale=new Client({connectionString:a.uri,connectionTimeoutMillis:2000});
    try{await assert.rejects(stale.connect());}finally{await stale.end();}
    assert.ok((await client.call('access_status',{id:qaId})).isError);
    assert.deepEqual((await client.data('list_connections',{})).connections.map(c=>c.connectionId),[prod]);
    assert.ok((await client.call('request_access',{...request,connectionId:qa})).isError);
    assert.equal((await client.data('access_status',{id:prodId})).status,'active');
    assert.equal(await read(b.pg),'PROD');
    const qaReads=await history(qaId),prodReads=await history(prodId);
    assert.deepEqual(qaReads.map(r=>r.marker),['QA']);assert.deepEqual(prodReads.map(r=>r.marker),['PROD','PROD']);
    assert.ok(prodReads[0].session);assert.equal(prodReads[0].session,prodReads[1].session);
    await dialog.locator('.db-access-body').evaluate(el=>el.scrollTop=0);
    await dialog.screenshot({path:path.join(shots,'qa-stopped.png')});
    await button(dialog,'关闭').click();
    return {config:client.config,qaId,prodId,oldProdUri:b.uri,report:{database:'inventory',spacing,qaReads,prodReads,
      mcpConnections:1,configEntries:1,ambiguousTargetRejected:true,discoveryOpenedDatabases:0,
      mismatchedTargetRejected:true,unsharedQaRejected:true,oldQaUriRejected:true,productionGrant:'active'}};
  }finally{
    await Promise.allSettled(pgClients.map(client=>client.end()));
    await Promise.allSettled(mcpClients.map(client=>client.close()));
    await app.evaluate(()=>{globalThis.restoreMultiClipboard();delete globalThis.restoreMultiClipboard;});
  }
}
export async function afterRestart(page,fixture,qaName,prodName){
  await button(page,'AI 访问').click();
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await dialog.getByLabel(qaName+' · inventory',{exact:true}).check();
  await dialog.getByLabel(prodName+' · inventory',{exact:true}).uncheck();
  await button(dialog,'启用 MCP').click();await button(dialog,'复制客户端配置').waitFor();
  const mcp=new Mcp({name:'previously-configured-client',version:'1'});
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(fixture.config.url),{requestInit:{headers:fixture.config.headers}}));
    const result=await mcp.callTool({name:'list_connections',arguments:{}});
    assert.deepEqual(JSON.parse(result.content[0].text).connections.map(c=>c.name),[qaName]);
    assert.ok((await mcp.callTool({name:'get_readonly_connection',arguments:{id:fixture.prodId}})).isError);
    const stale=new Client({connectionString:fixture.oldProdUri,connectionTimeoutMillis:2000});
    try{await assert.rejects(stale.connect());}finally{await stale.end();}
    await writeFile(path.join(shots,'verification.json'),JSON.stringify({...fixture.report,sameConfigAfterRestart:true,previousTaskAndUriRejected:true},null,2)+'\n');
    await button(dialog,'关闭').click();
  }finally{await mcp.close();}
  console.log('PASS: single MCP, runtime QA/PROD choice, independent grants, stable client configuration after restart.');
}
