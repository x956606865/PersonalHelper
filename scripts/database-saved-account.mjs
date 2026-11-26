import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {Client as Pg} from 'pg';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-saved-account');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const op=(page,operation)=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
export async function exercise(app,page,psql,local,port,password){
  psql(local,`CREATE TABLE ops.orders(id int primary key,status text,phone text);
    INSERT INTO ops.orders VALUES(42,'等待发货','private-qa-42'),(43,'仅管理员','private-qa-43');
    ALTER TABLE ops.orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY orders_42 ON ops.orders FOR SELECT TO browser USING (id=42);
    GRANT SELECT(id,status) ON ops.orders TO browser;
    CREATE VIEW ops.order_status AS SELECT id,status FROM ops.orders WHERE id=42;
    GRANT SELECT ON ops.order_status TO browser`);
  assert.equal(psql(local,"SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname='browser'"),'f');
  const roles=()=>psql(local,'SELECT rolname FROM pg_roles ORDER BY rolname');
  const before=roles();
  const direct=new Pg({host:'127.0.0.1',port:Number(port),database:'inventory',user:'browser',password,application_name:'值班直连'});
  const sql='SELECT id,status FROM ops.orders ORDER BY id';
  const mcp=new Client({name:'qa-read-client',version:'1'});
  let external;
  try{
    await direct.connect();
    assert.deepEqual((await direct.query(sql)).rows,[{id:42,status:'等待发货'}]);
    const pid=(await direct.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await button(page.getByRole('navigation',{name:'数据库连接'}),'本机开发库').click();
    await page.getByRole('heading',{name:'本机开发库',exact:true}).waitFor();
    const config=await startMcp(app,page);
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    async function tool(name,args){
      const r=await mcp.callTool({name,arguments:args});
      if(r.isError)throw new Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    }
    const tools=(await mcp.listTools()).tools.map(t=>t.name);
    for(const name of ['propose_update','request_update_connection','get_reviewed_connection'])assert.ok(!tools.includes(name));
    const {id}=await tool('request_access',{purpose:'核对值班订单的发货状态'});
    await assert.rejects(tool('get_readonly_connection',{id}),/有效/);
    await assert.rejects(tool('list_tables',{}),/获批/);
    const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
    const card=dialog.locator('#db-approval-'+id);
    await button(card,'批准使用账号').waitFor();
    await card.screenshot({path:path.join(dir,'approval.png')});
    await button(card,'批准使用账号').click();
    await button(card,'撤销授权').waitFor();
    const table={schema:'ops',name:'orders'};
    assert.deepEqual((await tool('list_tables',{id,table})).columns,['id','status']);
    const {rows,queryRef}=await tool('query_sql',{id,sql});
    assert.deepEqual(rows,[['42','等待发货']]);
    assert.deepEqual((await tool('read_query_result',{id,queryRef})).rows,rows);
    assert.deepEqual((await tool('read_rows',{id,table})).rows,rows);
    assert.deepEqual((await tool('describe_table',{id,table})).rows.map(r=>r[0]),['id','status']);
    await assert.rejects(tool('query_sql',{id,sql:'SELECT phone FROM ops.orders'}),/permission denied/);
    const {uri}=await tool('get_readonly_connection',{id});
    const url=new URL(uri);
    assert.notEqual(url.username,'browser');assert.notEqual(url.password,password);
    external=new Pg({connectionString:uri,application_name:'订单脚本'});external.on('error',()=>{});
    await external.connect();
    assert.deepEqual((await external.query(sql)).rows,(await direct.query(sql)).rows);
    await assert.rejects(external.query('SELECT * FROM ops.orders'),{code:'42501'});
    await assert.rejects(external.query("UPDATE ops.orders SET status='已发货'"),/SELECT/);
    assert.equal((await external.query('SELECT status FROM ops.order_status')).rows[0].status,'等待发货');
    psql(local,'REVOKE SELECT ON ops.order_status FROM browser');
    await assert.rejects(external.query('SELECT status FROM ops.order_status'),/未获授权|permission denied/);
    const ended=new Promise(resolve=>external.once('end',resolve));
    await button(card,'撤销授权').click();await ended;
    await card.getByText('已撤销',{exact:true}).waitFor();
    await assert.rejects(external.query(sql));
    const fresh=new Pg({connectionString:uri,connectionTimeoutMillis:2500});
    try{await assert.rejects(fresh.connect());}finally{await fresh.end();}
    await assert.rejects(tool('get_readonly_connection',{id}),/有效/);
    assert.equal((await direct.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,pid);
    assert.deepEqual((await direct.query(sql)).rows,[{id:42,status:'等待发货'}]);
    assert.equal(roles(),before);
    const {entries}=await op(page,{action:'history',id});
    const archived=entries.filter(e=>e.operation==='query' && e.sql===sql && e.outcome==='success');
    assert.equal(archived.length,2);
    for(const e of archived){
      assert.equal(e.role,'browser');
      assert.deepEqual((await op(page,{action:'result',id:e.id})).result.rows,rows);
    }
    assert.equal(entries.filter(e=>e.sql.includes('phone')&&e.error).length,1);
    assert.ok(!JSON.stringify(entries).includes('private-qa'));
    const grant=(await op(page,{action:'state'})).grants.find(g=>g.id===id);
    assert.equal(grant.role,undefined);assert.equal(grant.roleState,undefined);
    await button(card,'查询记录').click();
    const log=page.getByRole('dialog',{name:'查询记录'});
    const item=log.getByRole('article').filter({hasText:'查询 #'+queryRef+' ·'});
    await button(item,'查看留档结果').click();
    await item.getByRole('cell',{name:'等待发货'}).waitFor();
    await page.setViewportSize({width:1280,height:1120});await item.evaluate(el=>el.scrollIntoView({block:'center'}));
    await log.screenshot({path:path.join(dir,'audit.png')});
    await button(log,'关闭').click();
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({account:'browser',canCreateRoles:false,rolesUnchanged:true,
      mcpAndExternalRows:rows,deniedColumn:'phone',rowPolicy:'id=42',serverPrivilegeRevocationObserved:true,
      queryRefs:archived.map(e=>e.id),directPidBeforeAndAfter:pid,grantStatus:grant.status,oldAndNewGatewaySessionsRejected:true},null,2)+'\n');
  }finally{await external?.end();await direct.end();await mcp.close();}
}
