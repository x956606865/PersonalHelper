import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {Client as McpClient} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Client} from 'pg';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve(process.env.REI_ACCOUNT_UPDATE_SHOTS??'docs/plans/assets/database-mcp-update-connection');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const purpose='把 QA 订单 42 改为已取消';
const table={schema:'ops',name:'orders'};
export async function exercise(app,page,psql,remote,password){
  await mkdir(dir,{recursive:true});
  const admin=sql=>psql(remote,sql);
  admin(`CREATE TABLE ops.orders(id int PRIMARY KEY,status text,phone text);
    INSERT INTO ops.orders VALUES (42,'待处理','qa-private-42'),(43,'待处理','qa-private-43');
    GRANT SELECT(id,status,phone),UPDATE(status,phone) ON ops.orders TO browser`);
  assert.equal(admin("SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname='browser'"),'f');
  const updates=()=>Number(admin("SELECT n_tup_upd FROM pg_stat_user_tables WHERE relid='ops.orders'::regclass"));
  const status=()=>admin('SELECT status FROM ops.orders WHERE id=42');
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const mcp=new McpClient({name:'external-order-client',version:'1'});
  await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
  const calls=[];
  const call=async(name,args)=>{
    const result=await mcp.callTool({name,arguments:args});calls.push({name,success:!result.isError});return result;
  };
  const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
  const request={purpose,tables:[{...table,columns:['status']}]};
  let pg;
  try{
    assert.equal((await call('request_update_connection',request)).isError,true);
    await dialog.getByText('表写入策略',{exact:true}).click();
    await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
    await dialog.getByLabel('写入策略').selectOption('confirm');
    await dialog.getByLabel('写入策略').evaluate(el=>el.blur());
    await dialog.getByText('表写入策略',{exact:true}).click();
    const fields=await data('list_tables',{table,updateFields:true});
    assert.deepEqual(fields.tables,[{...table,columns:['status','phone']}]);
    const {id}=await data('request_update_connection',request);
    assert.equal((await call('get_reviewed_connection',{id})).isError,true);
    const card=dialog.getByRole('article').filter({hasText:purpose});
    await card.getByLabel('status',{exact:true}).waitFor();
    assert.equal(await card.getByRole('checkbox').count(),1);
    await card.getByLabel('status',{exact:true}).uncheck();assert.ok(await button(card,'授权账号读取并批准更新范围').isDisabled());
    await card.getByLabel('status',{exact:true}).check();
    await card.screenshot({path:path.join(dir,'scope.png')});
    const beforeScopeApproval=updates();assert.equal(beforeScopeApproval,0);
    await button(card,'授权账号读取并批准更新范围').click();
    await button(card,'撤销授权').waitFor();
    const grant=await data('access_status',{id});assert.equal(grant.status,'active');
    assert.equal(grant.account,'browser');assert.equal(grant.role,undefined);assert.deepEqual(grant.approved[0].updateColumns,['status']);
    const afterScopeApproval=updates();assert.equal(status(),'待处理');assert.equal(afterScopeApproval,0);
    const {uri}=await data('get_reviewed_connection',{id});
    const url=new URL(uri);assert.equal(url.hostname,'127.0.0.1');assert.notEqual(url.username,'browser');assert.notEqual(url.password,password);
    pg=new Client({connectionString:uri,application_name:'外部 QA 订单脚本'});pg.on('error',()=>{});await pg.connect();
    const sql='UPDATE ops.orders SET status=$1 WHERE id=$2';
    const pending=pg.query(sql,['已取消',42]);pending.catch(()=>{});
    const review=dialog.getByRole('article').filter({hasText:'审批单行更新'});
    await button(review,'批准此次更新').waitFor();await review.getByText('"待处理"',{exact:true}).waitFor();
    const beforeRowApproval=updates();assert.equal(status(),'待处理');assert.equal(beforeRowApproval,0);
    await review.screenshot({path:path.join(dir,'row.png')});
    await button(review,'批准此次更新').click();
    const {rowCount}=await pending;assert.equal(rowCount,1);assert.equal(status(),'已取消');
    const deniedSql='UPDATE ops.orders SET phone=$1 WHERE id=$2';
    await assert.rejects(pg.query(deniedSql,['不可写',42]),{code:'42501'});
    assert.equal(admin('SELECT phone FROM ops.orders WHERE id=42'),'qa-private-42');
    assert.equal(admin('SELECT status FROM ops.orders WHERE id=43'),'待处理');
    for(let n=0;n<20 && updates()===0;n++)await delay(100);
    assert.equal(updates(),1);
    const op=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
    assert.equal((await op({action:'state'})).updates.length,0);
    // Hold the row lock after approval to make disconnect-before-commit deterministic.
    const abandoned=new Client({connectionString:uri,application_name:'取消执行中的更新'});
    abandoned.on('error',()=>{});await abandoned.connect();
    const interrupted=assert.rejects(abandoned.query(sql,['不应提交',42]));
    await button(review,'批准此次更新').waitFor();
    const lock=spawn('docker',['exec','-i',remote,'psql','-XAtqw','-d','inventory','-U','postgres'],{stdio:['pipe','pipe','inherit']});
    const lockExit=once(lock,'exit');
    try{
      const locked=once(lock.stdout,'data');
      lock.stdin.write('BEGIN;SELECT id FROM ops.orders WHERE id=42 FOR UPDATE;\n');await locked;
      await button(review,'批准此次更新').click();
      for(let n=0;;n++){
        if(admin("SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'reiPanel MCP %' AND wait_event_type='Lock'")!=='0')break;
        assert.ok(n<30,'waiting for approved update to reach row lock');await delay(50);
      }
      await abandoned.end();await interrupted;
    }finally{lock.stdin.end('ROLLBACK;\n');await lockExit;}
    for(let n=0;;n++){
      const h=await op({action:'history',id});
      if(h.entries.some(e=>e.outcome==='failed' && e.error?.includes('已取消')))break;
      assert.ok(n<50,'waiting for rollback audit');await delay(80);
    }
    assert.equal(status(),'已取消');assert.equal((await op({action:'state'})).updates.length,0);
    const {entries}=await op({action:'history',id});
    const outcomes=entries.filter(e=>e.operation==='update').map(({sql,outcome,rows})=>({sql,outcome,rows}));
    assert.deepEqual(outcomes.filter(e=>e.outcome==='success'),[{sql,outcome:'success',rows:1}]);
    assert.ok(outcomes.some(e=>e.sql===deniedSql && e.outcome==='blocked'));
    await button(card,'撤销授权').click();await card.getByText('已撤销',{exact:true}).waitFor();
    assert.equal((await call('get_reviewed_connection',{id})).isError,true);
    const roleTable={schema:'ops',name:'Service checks'};
    const deniedRole=await data('request_access',{purpose:'核对角色签发失败的清理状态',tables:[roleTable]});
    await assert.rejects(op({action:'approve',id:deniedRole.id,tables:[roleTable],minutes:15}),/CREATEROLE/);
    await op({action:'deny',id:deniedRole.id});
    const record=(await op({action:'state'})).grants.find(g=>g.id===deniedRole.id);
    assert.equal(record.status,'denied');assert.equal(record.role,undefined);assert.equal(record.roleState,undefined);
    assert.equal(admin("SELECT count(*) FROM pg_roles WHERE rolname LIKE 'rei_mcp_%'"),'0');
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({executingDisconnect:'已回滚',afterDisconnect:status(),failedRoleCreated:false,failedRolePendingCleanup:false,purpose,account:grant.account,approved:grant.approved[0].updateColumns,
      beforeScopeApproval,afterScopeApproval,beforeRowApproval,serverUpdates:updates(),rowCount,order42:status(),deniedColumn:'phone',
      deniedCode:'42501',outcomes,calls},null,2)+'\n');
  }finally{await pg?.end();await mcp.close();}
  console.log('PASS: external MCP field-scoped DSN, separate row approval, one committed UPDATE, phone denied.');
}
