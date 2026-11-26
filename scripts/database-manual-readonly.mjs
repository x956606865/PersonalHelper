import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from 'pg';

const dir=path.resolve('docs/plans/assets/database-manual-readonly');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote){
  await mkdir(dir,{recursive:true});
  const purpose='核对 QA 订单状态';
  const privateValue='fixture-private-phone';
  psql(remote,`CREATE TABLE ops.orders(order_no integer PRIMARY KEY,status text,phone text);
    INSERT INTO ops.orders VALUES(42,'等待发货','${privateValue}');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders TO browser WITH GRANT OPTION`);
  const roles=()=>psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname LIKE 'rei_mcp_%'");
  const operation=op=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),op);
  const report={};
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  const draft=page.getByRole('dialog',{name:'创建临时只读连接'});
  await button(manager,'创建临时连接').click();
  await draft.getByLabel('用途').fill(purpose);
  await draft.getByLabel('ops.orders',{exact:true}).check();
  await draft.getByLabel('ops.orders 的读取范围').selectOption('columns');
  await draft.getByLabel('order_no',{exact:true}).check();
  await draft.getByLabel('status',{exact:true}).check();
  await draft.getByLabel('授权时长').selectOption('60');
  assert.equal(roles(),'0');
  await draft.screenshot({path:path.join(dir,'scope.png')});
  await button(draft,'签发只读连接').click();
  const card=manager.locator('article').filter({hasText:purpose});
  await button(card,'复制只读连接串').click();
  const uri=await app.evaluate(({clipboard})=>clipboard.readText());
  assert.ok(new URL(uri).hostname==='127.0.0.1');
  const state=await operation({action:'state'});
  assert.equal(state.endpoint,undefined);
  assert.equal(state.grants.length,1);
  const grant=state.grants[0];
  assert.deepEqual(grant.approved,[{schema:'ops',name:'orders',columns:['order_no','status'],mode:'read'}]);
  assert.equal(grant.expires-grant.decided,3600000);
  assert.equal(roles(),'1');
  report.grant={connection:grant.connection,database:grant.database,purpose,approved:grant.approved,minutes:60,source:grant.source};
  await manager.screenshot({path:path.join(dir,'issued.png')});
  await button(manager,'关闭').click();
  const client=new Client({connectionString:uri});client.on('error',()=>{});
  try{
    await client.connect();
    report.rows=(await client.query('SELECT order_no,status FROM ops.orders WHERE order_no=$1',[42])).rows;
    assert.deepEqual(report.rows,[{order_no:42,status:'等待发货'}]);
    for(const sql of ['SELECT phone FROM ops.orders','SELECT * FROM ops.orders']){
      await assert.rejects(client.query(sql),/permission denied/i);
    }
    await button(page,'临时只读连接').click();
    const ended=new Promise(resolve=>client.once('end',resolve));
    await button(card,'撤销授权').click();
    await card.getByText(/角色 · 已清理/).waitFor();
    await ended;
    await assert.rejects(client.query('SELECT status FROM ops.orders'));
    const fresh=new Client({connectionString:uri,connectionTimeoutMillis:2000});
    try{await assert.rejects(fresh.connect(),/ECONNREFUSED/);}finally{await fresh.end();}
    assert.equal(roles(),'0');
    await button(card,'查询记录').click();
    const log=page.getByRole('dialog',{name:'查询记录'});
    const row=log.locator('article').filter({hasText:/查询 #\d+ ·/});
    await button(row,'查看留档结果').click();
    await row.getByRole('cell',{name:'等待发货'}).waitFor();
    await row.scrollIntoViewIfNeeded();
    await log.screenshot({path:path.join(dir,'archive.png')});
    const {entries}=await operation({action:'history',id:grant.id});
    report.audit=entries.map(({sql,params,rows,outcome,error})=>({sql,params,rows,outcome,error}));
    assert.equal(entries.filter(e=>e.sql.includes('phone')&&e.error).length,1);
    assert.equal(entries.filter(e=>e.sql.includes('SELECT *')&&e.error).length,1);
    assert.ok(!JSON.stringify(report).includes(privateValue));
    Object.assign(report,{mcpEnabled:false,oldClientRejected:true,newClientRejected:true,roleRemoved:true});
    await writeFile(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await button(log,'关闭').click();
    console.log('PASS: manually issued a column-scoped URI with MCP off, verified external reads, revocation and archived rows.');
  }finally{await client.end();}
}
