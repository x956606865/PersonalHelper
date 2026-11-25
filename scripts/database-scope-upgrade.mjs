import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

export async function exercise(app,page,psql,remote){
  const dir=path.resolve('docs/plans/assets/database-scope-upgrade');
  await mkdir(dir,{recursive:true});
  const db=sql=>psql(remote,sql);
  db(`CREATE TABLE ops.orders(id int PRIMARY KEY,status text);
    INSERT INTO ops.orders VALUES (42,'pending'),(43,'pending');
    CREATE TABLE ops.payments(id int PRIMARY KEY,status text); INSERT INTO ops.payments VALUES (42,'paid');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders,ops.payments TO browser WITH GRANT OPTION`);
  const rows=()=>db('SELECT id,status,xmin FROM ops.orders ORDER BY id');
  const before=rows();
  const config=await startMcp(app,page);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const button=(panel,name)=>panel.getByRole('button',{name,exact:true});
  const card=id=>dialog.locator('#db-approval-'+id);
  await dialog.getByText('表写入策略',{exact:true}).click();
  await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await dialog.getByLabel('写入策略').selectOption('confirm');
  const client=new Client({name:'scope-upgrade-smoke',version:'1'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    async function call(name,args){
      const reply=await client.callTool({name,arguments:args});
      if(reply.isError)throw new Error(reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    }
    const orders={schema:'ops',name:'orders'},payments={schema:'ops',name:'payments'};
    const {id}=await call('request_access',{purpose:'排查订单 42 的付款状态',tables:[orders,payments]});
    await button(card(id),'批准任务权限').click();
    await button(card(id),'撤销授权').waitFor();
    const status=()=>call('access_status',{id}), initial=await status();
    const read=table=>call('read_rows',{id,table,filter:{column:'id',value:'42'}});
    const upgrade=table=>call('request_access',{id,purpose:'把订单 42 改成 ready',tables:[{...table,mode:'propose_update'}]});
    const propose=table=>call('propose_update',{id,table,key:[{column:'id',value:42}],changes:[{column:'status',value:'ready'}]});
    assert.deepEqual((await read(orders)).rows,[['42','pending']]);
    await assert.rejects(upgrade(payments),/禁止写入/);
    const first=await upgrade(orders);
    await assert.rejects(propose(orders),/仅有读取权限/);
    await button(card(first.extension.id),'拒绝追加').click();
    await card(first.extension.id).waitFor({state:'detached'});
    assert.deepEqual((await status()).approved,initial.approved);
    await assert.rejects(propose(orders),/仅有读取权限/);
    assert.deepEqual((await read(payments)).rows,[['42','paid']]);
    assert.equal(rows(),before);

    const retry=await upgrade(orders), scope=card(retry.extension.id);
    await scope.getByText('仅读取 → 可提议更新（逐条审批）',{exact:true}).waitFor();
    await scope.screenshot({path:path.join(dir,'upgrade.png')});
    await button(scope,'批准追加权限').click();await scope.waitFor({state:'detached'});
    const grant=await status();
    assert.deepEqual(grant.extensions.map(e=>e.status),['denied','approved']);
    assert.deepEqual(grant.initialApproved,initial.approved);
    assert.equal(grant.role,initial.role);assert.equal(grant.expires,initial.expires);
    assert.deepEqual(grant.approved.map(t=>[t.name,t.mode??'read']),[['orders','propose_update'],['payments','read']]);
    assert.equal(db("SELECT has_any_column_privilege('"+grant.role+"','ops.orders','UPDATE')"),'f');
    assert.equal(rows(),before);
    const refused=await propose(orders);
    await button(card(refused.proposal),'拒绝修改').click();await card(refused.proposal).waitFor({state:'detached'});
    assert.equal(rows(),before);
    const update=await propose(orders), review=card(update.proposal);
    await review.getByRole('cell',{name:'"pending"'}).waitFor();
    await review.getByRole('cell',{name:'"ready"'}).waitFor();
    await review.getByText(/^UPDATE ONLY/).waitFor();
    await review.screenshot({path:path.join(dir,'update.png')});
    assert.equal(rows(),before);
    await button(review,'批准此次更新').click();await review.waitFor({state:'detached'});
    assert.equal((await call('update_status',{id,proposal:update.proposal})).status,'committed');
    assert.deepEqual((await read(orders)).rows,[['42','ready']]);
    assert.equal(rows().split('\n')[1],before.split('\n')[1]);
    assert.equal(db("SELECT n_tup_upd FROM pg_stat_user_tables WHERE schemaname='ops' AND relname='orders'"),'1');
    assert.deepEqual((await read(payments)).rows,[['42','paid']]);
    await button(card(id),'查询记录').click();
    const audit=page.getByRole('dialog',{name:'查询记录'});
    await audit.getByText('追加权限 · 已拒绝').waitFor();await audit.getByText('追加权限 · 已批准').waitFor();
    assert.equal(await audit.getByText('已提交',{exact:true}).count(),1);
    await button(audit,'← 返回授权列表').click();
    await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
    console.log('PASS: one task, denied and approved scope upgrade, independent row review, one PostgreSQL update.');
  }finally{await client.close();}
}
