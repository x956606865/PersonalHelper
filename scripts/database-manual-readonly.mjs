import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from 'pg';

const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote,{expiry=false,renewal=0,interruptSsh}={}){
  const dir=path.resolve(renewal===60?'docs/plans/assets/database-manual-renewal/hour':renewal?'docs/plans/assets/database-manual-renewal':interruptSsh?'docs/plans/assets/database-manual-role-cleanup':expiry?'docs/plans/assets/database-manual-expiry':'docs/plans/assets/database-manual-readonly');
  const minutes=expiry||renewal?15:60;
  await mkdir(dir,{recursive:true});
  const purpose='核对 QA 订单状态';
  const privateValue='fixture-private-phone';
  psql(remote,`CREATE TABLE ops.orders(order_no integer PRIMARY KEY,status text,phone text);
    INSERT INTO ops.orders VALUES(42,'等待发货','${privateValue}');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders TO browser WITH GRANT OPTION`);
  if(expiry)psql(remote,`ALTER TABLE ops.orders ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION ops.wait_for_expiry_test() RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock_shared(42733); RETURN true; END $$;
    CREATE POLICY wait_for_reader ON ops.orders FOR SELECT USING (ops.wait_for_expiry_test())`);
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
  await draft.getByLabel('授权时长').selectOption(String(minutes));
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
  assert.equal(grant.expires-grant.decided,minutes*60000);
  assert.equal(roles(),'1');
  report.grant={connection:grant.connection,database:grant.database,purpose,approved:grant.approved,minutes,source:grant.source};
  await manager.screenshot({path:path.join(dir,'issued.png')});
  await button(manager,'关闭').click();
  const client=new Client({connectionString:uri,...(renewal?{application_name:'QA 订单核对'}:{})});client.on('error',()=>{});
  try{
    await client.connect();
    report.rows=(await client.query('SELECT order_no,status FROM ops.orders WHERE order_no=$1',[42])).rows;
    assert.deepEqual(report.rows,[{order_no:42,status:'等待发货'}]);
    for(const sql of ['SELECT phone FROM ops.orders','SELECT * FROM ops.orders']){
      await assert.rejects(client.query(sql),/permission denied/i);
    }
    if(renewal){
      await (await import('./database-manual-renewal.mjs')).verify({app,page,psql,remote,client,uri,grant,operation,dir,minutes:renewal});
      return;
    }
    if(expiry){
      const {verifyExpiry}=await import('./database-manual-expiry.mjs');
      report.expiry=await verifyExpiry({uri,client,psql,remote,grant});
    }
    if(interruptSsh){
      const ended=new Promise(resolve=>client.once('end',resolve));
      interruptSsh();
      await ended;
    }
    await button(page,'临时只读连接').click();
    if(interruptSsh)await card.getByText('已撤销',{exact:true}).waitFor();
    else if(expiry)await card.getByText('已过期',{exact:true}).waitFor();
    else{
      const ended=new Promise(resolve=>client.once('end',resolve));
      await button(card,'撤销授权').click();
      await ended;
    }
    await card.getByText(/角色 · 待清理/).waitFor();
    if(expiry)await manager.screenshot({path:path.join(dir,'expired.png')});
    await assert.rejects(client.query('SELECT status FROM ops.orders'));
    const fresh=new Client({connectionString:uri,connectionTimeoutMillis:2000});
    try{await assert.rejects(fresh.connect(),/ECONNREFUSED/);}finally{await fresh.end();}
    assert.equal(roles(),'1');
    if(interruptSsh){
      // Reconnect the original database through MCP. Starting it used to drop pending roles.
      await button(manager,'关闭').click();
      await button(page,'AI 访问').click();
      const access=page.getByRole('dialog',{name:'AI 数据库访问'});
      await button(access,'启用 MCP').click();
      await button(access,'停止 MCP').waitFor();
      await access.getByText(grant.connection+' · '+grant.database,{exact:true}).waitFor();
      assert.equal(roles(),'1');
      await button(access,'停止 MCP').click();await button(access,'关闭').click();
      await button(page,'临时只读连接').click();
      await card.getByText(/角色 · 待清理/).waitFor();
      await manager.screenshot({path:path.join(dir,'pending.png')});
    }
    await button(card,'清理角色').click();
    await card.getByText(/角色 · 已清理/).waitFor();
    assert.equal(roles(),'0');
    if(interruptSsh)await manager.screenshot({path:path.join(dir,'cleaned.png')});
    await button(card,'查询记录').click();
    const log=page.getByRole('dialog',{name:'查询记录'});
    const row=log.locator('article').filter({hasText:/查询 #\d+ ·/});
    await button(row,'查看留档结果').click();
    await row.getByRole('cell',{name:'等待发货'}).waitFor();
    await row.scrollIntoViewIfNeeded();
    await log.screenshot({path:path.join(dir,'archive.png')});
    const {entries}=await operation({action:'history',id:grant.id});
    if(expiry){
      const interrupted=entries.filter(e=>e.sql===report.expiry.sql && e.operation==='query');
      assert.equal(interrupted.length,1);
      assert.match(interrupted[0].error,/授权已结束/);
      assert.equal(interrupted[0].outcome,'failed');
      const saved=(await operation({action:'state'})).grants.find(g=>g.id===grant.id);
      assert.equal(saved.status,'expired');assert.equal(saved.roleState,'removed');
      report.expiry.endedAt=new Date(saved.ended).toISOString();
    }
    report.audit=entries.map(({operation,sql,params,rows,outcome,error})=>({operation,sql,params,rows,outcome,error}));
    assert.equal(entries.filter(e=>e.sql.includes('phone')&&e.error).length,1);
    assert.equal(entries.filter(e=>e.sql.includes('SELECT *')&&e.error).length,1);
    assert.ok(!JSON.stringify(report).includes(privateValue));
    Object.assign(report,{mcpEnabledAtIssue:false,roleRetainedAfterDisconnect:true,roleRemovedByUser:true,...(interruptSsh?{sshInterrupted:true,roleRetainedAfterMcpReconnect:true}:{}),oldClientRejected:true,newClientRejected:true,roleRemoved:true});
    await writeFile(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await button(log,'关闭').click();
    if(expiry)console.log('PASS: natural 15-minute expiry, locked query interrupted, idle psql disconnected, expired card and archive verified.');
    else console.log('PASS: manually issued a column-scoped URI with MCP off, verified external reads, revocation and archived rows.');
  }finally{await client.end();}
}
