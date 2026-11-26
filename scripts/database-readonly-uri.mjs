import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Client as PgClient} from 'pg';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

export async function exercise(app,page,psql,remote){
  const dir=path.resolve('docs/plans/assets/database-readonly-uri');await mkdir(dir,{recursive:true});
  psql(remote,`CREATE TABLE ops.orders(id int PRIMARY KEY,status text);
    INSERT INTO ops.orders VALUES(42,'等待复核');
    INSERT INTO ops.orders SELECT n,'样本' FROM generate_series(100,200) n;
    CREATE TABLE ops.payments(id int PRIMARY KEY);
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.payments TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page);
  const mcp=new Client({name:'pg-client-test',version:'1'});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const button=(panel,name)=>panel.getByRole('button',{name,exact:true});
  async function tool(name,args){
    const reply=await mcp.callTool({name,arguments:args});
    if(reply.isError)throw Error(reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  }
  let node;
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const {id}=await tool('request_access',{purpose:'通过临时连接核对 QA 订单 42',tables:[{schema:'ops',name:'orders'}]});
    const card=dialog.locator('#db-approval-'+id);
    await assert.rejects(tool('get_readonly_connection',{id}),/有效/);
    await button(card,'批准任务权限').click();await button(card,'复制只读连接串').waitFor();
    const {uri}=await tool('get_readonly_connection',{id});
    const url=new URL(uri);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/inventory');
    // Intercept only this copy, keeping temporary credentials off the operator's clipboard.
    await app.evaluate(({clipboard})=>{globalThis.uriOriginal=clipboard.writeText;clipboard.writeText=value=>{globalThis.testReadonlyUri=value;};});
    try{
      await button(card,'复制只读连接串').click();await dialog.getByText('已复制临时只读连接串').waitFor();
      assert.ok(await app.evaluate((_,expected)=>globalThis.testReadonlyUri===expected,uri));
    }finally{await app.evaluate(({clipboard})=>{clipboard.writeText=globalThis.uriOriginal;delete globalThis.testReadonlyUri;delete globalThis.uriOriginal;});}
    await card.screenshot({path:path.join(dir,'grant.png')});
    const env={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGDATABASE:'inventory',PGUSER:url.username,PGPASSWORD:url.password,PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'4'};
    const cli=sql=>promisify(execFile)('psql',['-XAtw','-v','ON_ERROR_STOP=1','-c',sql],{env,timeout:12000});
    const simple='SELECT id,status FROM ops.orders WHERE id=42', parameterized='SELECT id,status FROM ops.orders WHERE id=$1';
    const forbidden='SELECT id FROM ops.payments', write="UPDATE ops.orders SET status='ready' WHERE id=42";
    assert.equal((await cli(simple)).stdout.trim(),'42|等待复核');
    await assert.rejects(cli(forbidden),/未获授权/);await assert.rejects(cli(write),/SELECT/);
    const wrong=new PgClient({connectionString:uri.replace(url.password,'invalid-test-password'),connectionTimeoutMillis:3500});
    try{await assert.rejects(wrong.connect());}finally{await wrong.end();}
    node=new PgClient({connectionString:uri,connectionTimeoutMillis:4000,query_timeout:8000});node.on('error',()=>{});
    await node.connect();const disconnected=new Promise(resolve=>node.once('end',resolve));
    await assert.rejects(node.query(forbidden),/未获授权/);await assert.rejects(node.query(write),/SELECT/);
    assert.deepEqual((await node.query(parameterized,[42])).rows,[{id:42,status:'等待复核'}]);
    assert.equal((await node.query('SELECT id FROM ops.orders')).rowCount,102);
    assert.equal((await node.query('SELECT id FROM ops.orders ORDER BY id LIMIT 100')).rowCount,100);
    assert.equal(psql(remote,'SELECT status FROM ops.orders WHERE id=42'),'等待复核');
    await button(card,'撤销授权').click();await card.getByText('已撤销',{exact:true}).waitFor();
    await Promise.race([disconnected,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('已连接的 pg 未断开')),4000);timer.unref();})]);
    await assert.rejects(node.query(simple));await assert.rejects(cli(simple));
    await assert.rejects(tool('get_readonly_connection',{id}),/有效/);
    psql(remote,"UPDATE ops.orders SET status='已归档' WHERE id=42");
    await button(card,'查询记录').click();const history=page.getByRole('dialog',{name:'查询记录'});
    const entry=history.locator('article').filter({has:page.getByText(parameterized,{exact:true})}).filter({hasText:'1 行'}).first();
    await button(entry,'查看留档结果').click();await entry.getByRole('cell',{name:'等待复核'}).waitFor();
    await entry.screenshot({path:path.join(dir,'audit.png')});
    await button(history,'← 返回授权列表').click();
    const short=await tool('request_access',{purpose:'验证连接到期',tables:[{schema:'ops',name:'orders'}]});
    // Shorten only the approved lease timer in this isolated app so the expiry callback runs while idle.
    await app.evaluate(()=>{
      const original=setTimeout;
      globalThis.restoreLeaseTimer=()=>{globalThis.setTimeout=original;};
      globalThis.setTimeout=(fn,ms,...args)=>original(fn,ms>14*60000&&ms<=15*60000?2500:ms,...args);
    });
    const shortCard=dialog.locator('#db-approval-'+short.id);
    try{
      await button(shortCard,'批准任务权限').click();await button(shortCard,'撤销授权').waitFor();
    }finally{await app.evaluate(()=>{globalThis.restoreLeaseTimer();delete globalThis.restoreLeaseTimer;});}
    const shortUri=(await tool('get_readonly_connection',{id:short.id})).uri;
    const idle=new PgClient({connectionString:shortUri,connectionTimeoutMillis:2000});
    idle.on('error',()=>{});
    try{
      await idle.connect();const ended=new Promise(resolve=>idle.once('end',resolve));
      await shortCard.getByText('已过期',{exact:true}).waitFor();
      await Promise.race([ended,new Promise((_,reject)=>{setTimeout(()=>reject(Error('到期后客户端仍在线')),4000).unref();})]);
      await assert.rejects(idle.query(simple));await assert.rejects(tool('get_readonly_connection',{id:short.id}),/有效/);
      const stale=new PgClient({connectionString:shortUri,connectionTimeoutMillis:1800});
      try{await assert.rejects(stale.connect());}finally{await stale.end();}
    }finally{await idle.end();}
    await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
    console.log('PASS: authorized psql and parameterized pg read QA rows, both deny unapproved reads and writes, revoke disconnects client and old URI, archived result retained.');
  }finally{await node?.end();await mcp.close();}
}
