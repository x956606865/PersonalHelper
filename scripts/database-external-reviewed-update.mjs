import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client} from 'pg';

const sql='UPDATE ops.orders SET status=$1 WHERE id=$2';
const check='SELECT id,status FROM ops.orders WHERE id=$1';
const values=['已取消',42];
async function clientScript(){
  const c=new Client({connectionString:process.env.REI_FIXTURE_URI,application_name:'QA 订单修正'});
  await c.connect();
  try{
    let update;
    try{const r=await c.query(sql,values);update={command:r.command,rowCount:r.rowCount};}
    catch(e){update={code:e.code,message:e.message};}
    const {rows}=await c.query(check,[42]);console.log(JSON.stringify({update,rows}));
  }finally{await c.end();}
}
if(process.argv[2]==='client')await clientScript();

const button=(p,name)=>p.getByRole('button',{name,exact:true});
const dir=path.resolve('docs/plans/assets/database-external-reviewed-update');
export async function exercise(app,page,psql,local,remote){
  await mkdir(dir,{recursive:true});
  for(const server of [local,remote])psql(server,`CREATE TABLE ops.orders(id int PRIMARY KEY,status text);
    INSERT INTO ops.orders VALUES(42,'待重试'),(43,'待重试');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders TO browser WITH GRANT OPTION`);
  const snapshot=server=>psql(server,'SELECT id,status,xmin::text FROM ops.orders ORDER BY id');
  const original=snapshot(remote),other=snapshot(local);
  const count=()=>Number(psql(remote,"SELECT n_tup_upd FROM pg_stat_user_tables WHERE relid='ops.orders'::regclass"));
  const state=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
  const ai=page.getByRole('dialog',{name:'AI 数据库访问'});
  await button(page,'临时只读连接').click();await button(page,'创建临时连接').click();
  const draft=page.getByRole('dialog',{name:'创建临时只读连接'});
  await draft.getByText('表写入策略',{exact:true}).click();
  await draft.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await draft.getByLabel('写入策略').selectOption('confirm');
  await draft.getByLabel('ops.orders 的任务权限').waitFor();
  await draft.getByText('表写入策略',{exact:true}).click();
  const purpose='修正 QA 订单状态';
  await draft.getByLabel('用途').fill(purpose);await draft.getByLabel('ops.orders',{exact:true}).check();
  const mode=draft.getByLabel('ops.orders 的任务权限');
  assert.equal(await mode.inputValue(),'read');await mode.selectOption('propose_update');
  await button(draft,'签发审批更新连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  const grantCard=manager.getByRole('article').filter({hasText:purpose});
  async function copy(name,notice){
    await button(grantCard,name).click();await manager.getByText(notice,{exact:true}).waitFor();
    return app.evaluate(({clipboard})=>clipboard.readText());
  }
  const ro=await copy('复制只读连接串','已复制临时只读连接串');
  const uri=await copy('复制审批更新连接串','已复制审批更新连接串');assert.notEqual(uri,ro);
  const run=async connectionString=>JSON.parse((await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),'client'],
    {timeout:60000,env:{...process.env,REI_FIXTURE_URI:connectionString}})).stdout);
  const deniedReadonly=await run(ro);assert.match(deniedReadonly.update.message,/SELECT/);
  const card=ai.getByRole('article').filter({hasText:'审批单行更新'});
  const rejected=run(uri);rejected.catch(()=>{});
  await card.getByText('"待重试"',{exact:true}).waitFor();await card.getByText('"已取消"',{exact:true}).waitFor();
  assert.equal(snapshot(remote),original);assert.equal(count(),0);
  await card.screenshot({path:path.join(dir,'approval.png')});
  await button(card,'拒绝修改').click();const denial=await rejected;
  assert.equal(denial.update.code,'42501');assert.match(denial.update.message,/拒绝/);
  assert.deepEqual(denial.rows,[{id:42,status:'待重试'}]);assert.equal(snapshot(remote),original);assert.equal(count(),0);
  await button(ai,'关闭').click();
  const approved=run(uri);approved.catch(()=>{});await button(card,'批准此次更新').waitFor();assert.equal(count(),0);
  await button(card,'批准此次更新').click();const success=await approved;
  assert.deepEqual(success,{update:{command:'UPDATE',rowCount:1},rows:[{id:42,status:'已取消'}]});
  assert.equal(count(),1);assert.equal(snapshot(remote).split('\n')[1],original.split('\n')[1]);assert.equal(snapshot(local),other);
  const {grants}=await state({action:'state'}),grant=grants.find(g=>g.purpose===purpose);
  const {entries}=await state({action:'history',id:grant.id});
  const writes=entries.filter(e=>e.operation==='update'&&e.outcome==='success');
  assert.equal(writes.length,1);assert.equal(writes[0].session.application,'QA 订单修正');
  assert.equal(writes[0].sql,sql);assert.deepEqual(writes[0].params,['已取消','42']);
  await button(ai,'关闭').click();
  await button(grantCard,'查询记录').click();
  const log=page.getByRole('dialog',{name:'查询记录'});
  const committed=log.getByRole('article').filter({has:page.getByText('已提交',{exact:true})});
  await button(committed,'查看留档结果').click();await committed.getByRole('cell',{name:'已取消',exact:true}).waitFor();
  await committed.screenshot({path:path.join(dir,'committed.png')});
  await button(log,'关闭').click();
  const abandoned=new Client({connectionString:uri,application_name:'取消 QA 修正'});abandoned.on('error',()=>{});
  await abandoned.connect();
  try{
    await assert.rejects(abandoned.query("UPDATE ops.orders SET status='已取消'"),/主键/);
    await abandoned.query('BEGIN');
    await assert.rejects(abandoned.query(sql,values),/事务外/);
    await abandoned.query('ROLLBACK');
    const pending=assert.rejects(abandoned.query(sql,['退回',42]));
    await card.getByText('"退回"',{exact:true}).waitFor();
    await abandoned.end();await pending;await card.waitFor({state:'detached'});
    await button(ai,'关闭').click();
  }finally{await abandoned.end();}
  assert.equal(count(),1);
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({sql,denial,success,updatedRows:count(),neighborAndLocalUnchanged:true,
    readonlyUriRejected:true,disconnectedProposalClosed:true,explicitTransactionRejected:true,missingKeyRejected:true,committedEntries:writes.length,application:writes[0].session.application},null,2)+'\n');
  console.log('PASS: external pg UPDATE waits for approval; rejected then committed exactly once; rowCount and same-client readback verified.');
}
