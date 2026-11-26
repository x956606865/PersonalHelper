import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const assets=path.resolve(process.env.REI_DB_UPDATE_SHOTS??'docs/plans/assets/database-agent-update');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const table=name=>({schema:'ops',name});
const field=(column,value)=>({column,value});
const ipc=(page,operation)=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);

export async function exercise(app,page,psql,local,remote){
  await mkdir(assets,{recursive:true});
  for(const server of [local,remote])psql(server,`CREATE TABLE ops.orders(id integer PRIMARY KEY,status text CHECK(status <> 'invalid'));
    INSERT INTO ops.orders VALUES(42,'pending'),(43,'pending');
    CREATE TABLE ops.billing(id integer PRIMARY KEY,status text); INSERT INTO ops.billing VALUES(42,'open');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders,ops.billing TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const client=new Client({name:'single-row-approval-smoke',version:'1'});
  const snapshot=(server,name='orders')=>psql(server,'SELECT id,status,xmin::text FROM ops.'+name+' ORDER BY id');
  const original=snapshot(remote),other=snapshot(local),billing=snapshot(remote,'billing');
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call=(name,args)=>client.callTool({name,arguments:args});
    const read=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    await dialog.getByText('表写入策略',{exact:true}).click();
    await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
    await dialog.getByLabel('写入策略').selectOption('confirm');
    await page.waitForFunction(async()=>(await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}})).policies.some(p=>p.table.name==='orders'&&p.confirm));
    const {id}=await read('request_access',{purpose:'修正 QA 测试订单状态',tables:[{...table('orders'),mode:'propose_update'},table('billing')]});
    await button(dialog,'批准任务权限').click();await button(dialog,'撤销授权').waitFor();
    const {role}=await read('access_status',{id});
    const args={id,table:table('orders'),key:[field('id',42)],changes:[field('status','ready')]};
    const propose=()=>read('propose_update',args);
    assert.match((await call('propose_update',{...args,table:table('billing')})).content[0].text,/禁止写入/);
    assert.equal((await call('query_sql',{id,sql:"UPDATE ops.orders SET status='ready' WHERE id=42"})).isError,true);
    assert.match((await call('propose_update',{...args,key:[field('status','pending')]})).content[0].text,/主键/);
    const rejected=await propose();assert.equal(snapshot(remote),original);
    const card=dialog.locator('.db-update-card');
    await card.getByText('"pending"',{exact:true}).waitFor();
    await button(card,'拒绝修改').click();await card.waitFor({state:'detached'});
    assert.equal(snapshot(remote),original);assert.equal((await read('update_status',{id,proposal:rejected.proposal})).status,'closed');
    const invalid=await read('propose_update',{...args,changes:[field('status','invalid')]});
    await button(card,'批准此次更新').click();await card.waitFor({state:'detached'});
    await dialog.getByText(/已回滚.*check constraint/).waitFor();
    assert.equal((await read('update_status',{id,proposal:invalid.proposal})).status,'closed');
    assert.equal(snapshot(remote),original);
    const pending=await propose();await card.waitFor();
    assert.equal(psql(remote,`SELECT has_any_column_privilege('${role}','ops.orders','UPDATE')`),'f');
    await card.screenshot({path:path.join(assets,'approval.png')});
    psql(remote,"UPDATE ops.orders SET status='reviewing' WHERE id=42");
    const edited=snapshot(remote);
    await button(card,'批准此次更新').click();await card.getByText('原值已变化，请核对后重新批准。').waitFor();
    assert.equal(snapshot(remote),edited);assert.equal((await read('update_status',{id,proposal:pending.proposal})).revision,2);
    await assert.rejects(ipc(page,{action:'approveUpdate',id:pending.proposal,revision:1}),/已处理或已过期/);
    await card.getByText('"reviewing"',{exact:true}).waitFor();await card.screenshot({path:path.join(assets,'changed.png')});
    await button(card,'批准此次更新').click();await card.waitFor({state:'detached'});
    const committed=snapshot(remote);assert.match(committed,/^42\|ready\|/);assert.equal(committed.split('\n')[1],original.split('\n')[1]);
    await assert.rejects(ipc(page,{action:'approveUpdate',id:pending.proposal,revision:2}),/已处理或已过期/);
    assert.equal(snapshot(remote),committed);assert.equal(snapshot(local),other);assert.equal(snapshot(remote,'billing'),billing);
    assert.equal(psql(remote,`SELECT has_any_column_privilege('${role}','ops.orders','UPDATE')`),'f');
    assert.equal((await read('update_status',{id,proposal:pending.proposal})).status,'committed');
    await button(dialog,'查询记录').click();const history=page.getByRole('dialog',{name:'查询记录'});
    const entry=history.locator('article').filter({has:page.getByText('已提交',{exact:true})});
    await button(entry,'查看留档结果').click();await entry.getByRole('cell',{name:'ready',exact:true}).waitFor();
    await entry.screenshot({path:path.join(assets,'committed.png')});
    assert.equal(await history.getByText('未执行 · 用户拒绝',{exact:true}).count(),1);
    await button(history,'关闭').click();
  }finally{await client.close();}
}

export async function afterRestart(page){
  await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:'远端预发布库',exact:true}).click();
  await button(page,'AI 访问').click();await button(page,'启用 MCP').click();await button(page,'复制客户端配置').waitFor();
  await page.getByText('表写入策略',{exact:true}).click();await page.getByLabel('写入策略').waitFor();
  const state=await ipc(page,{action:'state'});
  assert.equal(state.policies.find(p=>p.table.name==='orders').confirm,true);
  assert.equal(state.policies.find(p=>p.table.name==='billing').confirm,false);
  assert.equal(state.updates.length,0);
  const audit=await ipc(page,{action:'history',id:state.grants[0].id});
  assert.equal(audit.entries.filter(e=>e.decision==='已提交').length,1);
  await button(page,'停止 MCP').click();await button(page,'启用 MCP').waitFor();await button(page,'关闭').click();
  await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:'本机开发库',exact:true}).click();
  await button(page,'AI 访问').click();await button(page,'启用 MCP').click();await button(page,'复制客户端配置').waitFor();
  await page.getByText('表写入策略',{exact:true}).click();await page.getByLabel('写入策略').waitFor();
  const local=await ipc(page,{action:'state'});assert.equal(local.policies.find(p=>p.table.name==='orders').confirm,false);
  await button(page,'停止 MCP').click();await button(page,'启用 MCP').waitFor();await button(page,'关闭').click();
  console.log('PASS: single-row approval, rejection, rollback, refreshed original, single-use decision, scoped policy and persisted audit');
}
