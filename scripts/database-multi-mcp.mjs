import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client} from 'pg';
import {Client as Mcp} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const shots=path.resolve('docs/plans/assets/database-multi-mcp');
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
  async function start(name){
    await dialog.getByLabel('MCP 数据库连接').selectOption({label:name+' · inventory'});
    await button(dialog,'启用 MCP').click();
    const card=dialog.getByRole('region',{name:name+' 的 MCP'});
    await button(card,'复制客户端配置').click();await button(card,'已复制配置').waitFor();
    const servers=await app.evaluate(()=>JSON.parse(globalThis.multiClipboard).mcpServers);
    const [[key,config]]=Object.entries(servers);
    const mcp=new Mcp({name:'inventory-client',version:'1'});
    mcpClients.push(mcp);
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    assert.equal(mcp.getServerVersion().title,name+' · inventory');
    const call=(name,args)=>mcp.callTool({name,arguments:args});
    const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    return {key,config,call,data,card};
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
    const qa=await start(qaName),prod=await start(prodName);
    assert.notEqual(qa.config.url,prod.config.url);assert.notEqual(qa.key,prod.key);
    assert.notEqual(qa.config.headers.Authorization,prod.config.headers.Authorization);
    const request={purpose:'核对订单环境'};
    const qaId=(await qa.data('request_access',request)).id,prodId=(await prod.data('request_access',request)).id;
    const qaGrant=dialog.locator('#db-approval-'+qaId),prodGrant=dialog.locator('#db-approval-'+prodId);
    await qaGrant.getByText(/QA · inventory/).waitFor();await prodGrant.getByText(/生产（测试库） · inventory/).waitFor();
    await button(qaGrant,'批准使用账号').click();await button(qaGrant,'撤销授权').waitFor();
    assert.equal((await prod.data('access_status',{id:prodId})).status,'pending');
    assert.ok((await prod.call('access_status',{id:qaId})).isError);
    await button(prodGrant,'批准使用账号').click();await button(prodGrant,'撤销授权').waitFor();
    const a=await connect(qa,qaId),b=await connect(prod,prodId);
    const read=async pg=>(await pg.query(sql,[1])).rows[0].environment;
    assert.equal(await read(a.pg),'QA');assert.equal(await read(b.pg),'PROD');
    await dialog.locator('.db-access-body').evaluate(el=>el.scrollTop=0);
    await dialog.screenshot({path:path.join(shots,'both-running.png')});
    const ended=new Promise(resolve=>a.pg.once('end',resolve));
    await button(qa.card,'停止 MCP').click();await ended;
    await qaGrant.getByText('已撤销',{exact:true}).waitFor();await prodGrant.getByText('已授权',{exact:true}).waitFor();
    await assert.rejects(a.pg.query(sql,[1]));
    const stale=new Client({connectionString:a.uri,connectionTimeoutMillis:2000});
    try{await assert.rejects(stale.connect());}finally{await stale.end();}
    await assert.rejects(qa.data('access_status',{id:qaId}));
    assert.equal((await prod.data('access_status',{id:prodId})).status,'active');
    assert.equal(await read(b.pg),'PROD');
    const qaReads=await history(qaId),prodReads=await history(prodId);
    assert.deepEqual(qaReads.map(r=>r.marker),['QA']);assert.deepEqual(prodReads.map(r=>r.marker),['PROD','PROD']);
    assert.ok(prodReads[0].session);assert.equal(prodReads[0].session,prodReads[1].session);
    await dialog.locator('.db-access-body').evaluate(el=>el.scrollTop=0);
    await dialog.screenshot({path:path.join(shots,'qa-stopped.png')});
    await writeFile(path.join(shots,'verification.json'),JSON.stringify({database:'inventory',qaReads,prodReads,
      serverTitles:[qaName+' · inventory',prodName+' · inventory'],distinctConfigKeys:true,distinctEndpoints:true,distinctTokens:true,crossEndpointGrantRejected:true,
      qaMcpStopped:true,qaOriginalClientDisconnected:true,oldQaUriRejected:true,productionGrant:'active'},null,2)+'\n');
    await button(dialog,'关闭').click();
  }finally{
    await Promise.allSettled(pgClients.map(client=>client.end()));
    await Promise.allSettled(mcpClients.map(client=>client.close()));
    await app.evaluate(()=>{globalThis.restoreMultiClipboard();delete globalThis.restoreMultiClipboard;});
  }
  console.log('PASS: two isolated inventory MCP endpoints; stopping QA keeps the same production pg session and separate archived results.');
}
