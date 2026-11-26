import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Client as Pg} from 'pg';
import {startMcp} from './database-agent-access.mjs';

const assets=path.resolve('docs/plans/assets/database-client-credentials');
const button=(area,name)=>area.getByRole('button',{name,exact:true});
const query='SELECT origin FROM ops."Service checks" WHERE id=$1';

export async function seedLegacy(profile){
  await mkdir(profile,{recursive:true});
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,token=randomBytes(32).toString('hex');
  await new Promise(resolve=>server.close(resolve));
  execFileSync('sqlite3',[path.join(profile,'database-agent-access.sqlite')],{input:
    `CREATE TABLE mcp_config(id INTEGER PRIMARY KEY,port INTEGER NOT NULL,token TEXT NOT NULL);
     INSERT INTO mcp_config VALUES(1,${port},'${token}');`});
  return {port,token};
}

export async function connect(config){
  const client=new Client({name:'same-sdk-name',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
  return client;
}
export async function call(client,name,args){
  const reply=await client.callTool({name,arguments:args});
  assert.ok(!reply.isError,reply.content[0]?.text);
  return JSON.parse(reply.content[0].text);
}
export async function issue(app,panel,name,configure){
  await button(panel,'新增客户端').click();
  await panel.getByRole('textbox',{name:'客户端名称'}).fill(name);
  if(configure)await configure(panel.locator('.db-credential-form'));
  await button(panel,'新增').click();
  const row=panel.getByRole('group',{name,exact:true});
  await row.waitFor();
  await app.evaluate(({clipboard})=>{
    globalThis.originalClipboardWriter=clipboard.writeText;
    clipboard.writeText=text=>{globalThis.copiedMcpConfig=text;};
  });
  try{
    await button(row,'复制配置').click();
    await button(row,'已复制配置').waitFor();
    return await app.evaluate(()=>Object.values(JSON.parse(globalThis.copiedMcpConfig).mcpServers)[0]);
  }finally{
    await app.evaluate(({clipboard})=>{clipboard.writeText=globalThis.originalClipboardWriter;delete globalThis.copiedMcpConfig;delete globalThis.originalClipboardWriter;});
  }
}
const deniedStatus=async config=>(await fetch(config.url,{method:'POST',headers:config.headers})).status;
export async function exercise(app,page,legacy){
  await mkdir(assets,{recursive:true});
  const base=await startMcp(app,page,['订单 · QA · inventory']);
  assert.ok(base.headers.Authorization==='Bearer '+legacy.token && new URL(base.url).port===String(legacy.port),'legacy config changed');
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'}),entries=[];
  const names=['桌面助手','本地脚本'];
  const report={legacyAddressAndTokenPreserved:true,clients:[]};
  try{
    for(const name of names){
      const config=await issue(app,panel,name);
      assert.equal(config.url,base.url);
      const client=await connect(config);
      const entry={name,config,client};entries.push(entry);
      const {connections}=await call(client,'list_connections',{projectName:'订单',name:'QA'});
      assert.equal(connections.length,1);
      entry.connectionId=connections[0].connectionId;
      const grant=await call(client,'request_access',{connectionId:entry.connectionId,purpose:'核对订单 QA 的服务来源'});
      entry.id=grant.id;
      entry.card=panel.locator('#db-approval-'+grant.id);
      await entry.card.getByText('MCP 客户端 · '+name,{exact:true}).waitFor();
      assert.deepEqual(await entry.card.locator('.db-grant-target dd').allTextContents(),['订单','QA','inventory']);
      await entry.card.screenshot({path:path.join(assets,name==='桌面助手'?'desktop-approval.png':'script-approval.png')});
    }
    const [desktop,script]=entries;
    assert.equal(desktop.connectionId,script.connectionId);
    assert.ok(desktop.config.headers.Authorization!==script.config.headers.Authorization);
    for(const entry of entries){
      await button(entry.card,'批准使用账号').click();
      await entry.card.getByText('已授权',{exact:true}).waitFor();
      const {uri}=await call(entry.client,'get_readonly_connection',{id:entry.id});
      entry.uri=uri;
      entry.pg=new Pg({connectionString:uri,application_name:'same-pg-name',connectionTimeoutMillis:3000});
      entry.pg.on('error',()=>{});
      await entry.pg.connect();
      assert.deepEqual((await entry.pg.query(query,[1])).rows,[{origin:'REMOTE'}]);
    }
    assert.ok(desktop.uri!==script.uri);
    const take=await script.client.callTool({name:'get_readonly_connection',arguments:{id:desktop.id}});
    assert.ok(take.isError);assert.match(take.content[0].text,/未知的访问申请/);
    const row=panel.getByRole('group',{name:'本地脚本',exact:true});
    const ended=new Promise(resolve=>script.pg.once('end',resolve));
    await button(row,'停用').click();await button(row,'确认停用').click();
    await row.getByText('已停用',{exact:true}).waitFor();
    await script.card.getByText('已撤销',{exact:true}).waitFor();
    await panel.getByRole('region',{name:'本地 MCP'}).screenshot({path:path.join(assets,'clients.png')});
    const timeout=AbortSignal.timeout(5000);
    await Promise.race([ended,new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('session still open')),{once:true}))]);
    report.disabledTokenHttpStatus=await deniedStatus(script.config);
    assert.equal(report.disabledTokenHttpStatus,403);
    await assert.rejects(script.pg.query(query,[2]));
    const retry=new Pg({connectionString:script.uri,connectionTimeoutMillis:3000});
    try{await assert.rejects(retry.connect());}finally{await retry.end();}
    assert.deepEqual((await desktop.pg.query(query,[2])).rows,[{origin:'REMOTE'}]);
    assert.equal((await call(desktop.client,'access_status',{id:desktop.id})).status,'active');
    Object.assign(report,{addressShared:true,tokensDistinct:true,otherClientGrantDenied:true,disabledSessionClosed:true,disabledUriReconnectRejected:true});
    for(const entry of entries){
      await button(entry.card,'查询记录').click();
      const history=page.getByRole('dialog',{name:'查询记录'});
      await history.getByText('MCP 客户端 · '+entry.name,{exact:true}).waitFor();
      const audits=await page.evaluate(async id=>{
        const response=await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'history',id}});
        return response.entries.filter(e=>e.operation==='query').map(e=>({query:e.sql,session:e.session.id,outcome:e.outcome,params:e.params}));
      },entry.id);
      assert.equal(audits.length,entry===desktop?2:1);
      assert.equal(new Set(audits.map(a=>a.session)).size,1);
      assert.ok(audits.every(a=>a.query===query && a.outcome==='success'));
      await button(history,'查看留档结果').first().click();await history.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
      await history.screenshot({path:path.join(assets,entry===desktop?'desktop-history.png':'script-history.png')});
      report.clients.push({source:entry.name,project:'订单',connection:'QA',database:'inventory',audits,archivedResult:'REMOTE'});
      await button(history,'← 返回授权列表').click();
    }
    await button(panel,'关闭').click();
    return {report,desktop:desktop.config,script:script.config};
  }finally{for(const e of entries){await e.pg?.end();await e.client.close();}}
}
export async function afterRestart(app,page,{report,desktop,script}){
  const base=await startMcp(app,page,['订单 · QA · inventory']);
  assert.equal(base.url,script.url);
  assert.equal(await deniedStatus(script),403);
  const client=await connect(desktop);
  try{assert.equal((await call(client,'list_connections',{name:'QA',projectName:'订单'})).connections.length,1);}
  finally{await client.close();}
  report.disablePersistedAfterRestart=true;
  await writeFile(path.join(assets,'verification.json'),JSON.stringify(report,null,2)+'\n');
  await button(page.getByRole('dialog',{name:'AI 数据库访问'}),'关闭').click();
  console.log('PASS: named MCP credentials, grant ownership, selective session revocation, persisted disable and per-client SQL history');
}
