import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Pool} from 'pg';

const run=promisify(execFile);
const sql='SELECT order_no,status FROM ops.archive_orders WHERE order_no=$1';
const purpose='复核预发布订单';
const dir=path.resolve('docs/plans/assets/database-session-archive');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const operation=(page,op)=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),op);
const executions=(psql,remote)=>Number(psql(remote,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
  WHERE query LIKE 'SELECT "order_no", "status" FROM "ops"."archive_orders" WHERE %'`));
const orders=[
  {client:'psql',order:'577481',status:'待放行'},
  {client:'订单查询池',order:'577482',status:'已发货'},
  {client:'psql',order:'577483',status:'已签收'},
];

export async function record(app,page,psql,remote){
  const bin=process.env.REI_PSQL??'psql';
  const version=(await run(bin,['--version'])).stdout.trim();
  assert.ok(Number(version.match(/PostgreSQL\) (\d+)/)?.[1])>=16,'REI_PSQL 需指向支持反斜杠 bind 的 psql 16+');
  psql(remote,`REVOKE SELECT ON public.pg_stat_statements,public.pg_stat_statements_info FROM PUBLIC;
    CREATE TABLE ops.archive_orders(order_no integer PRIMARY KEY,status text);
    INSERT INTO ops.archive_orders VALUES(577481,'待放行'),(577482,'已发货'),(577483,'已签收');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.archive_orders TO browser WITH GRANT OPTION`);
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'创建临时连接').click();
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  await form.getByLabel('用途').fill(purpose);
  await form.getByLabel('ops.archive_orders',{exact:true}).check();
  await button(form,'签发只读连接').click();
  await button(manager,'复制只读连接串').click();
  const uri=await app.evaluate(({clipboard})=>clipboard.readText());
  const url=new URL(uri);
  async function cli({order,status}){
    const proc=run(bin,['-XAtqw','-v','ON_ERROR_STOP=1','-f','-'],{timeout:10000,env:{...process.env,PGHOST:url.hostname,
      PGPORT:url.port,PGDATABASE:'inventory',PGUSER:url.username,PGPASSWORD:url.password,PGAPPNAME:'psql',PGSSLMODE:'disable'}});
    proc.child.stdin.end(sql+'\n\\bind '+order+'\n\\g\n');
    assert.equal((await proc).stdout.trim(),order+'|'+status);
  }
  assert.equal(executions(psql,remote),0);
  await cli(orders[0]);
  const pool=new Pool({connectionString:uri,application_name:orders[1].client,max:1});
  try{
    const data=await pool.query(sql,[orders[1].order]);
    assert.deepEqual(data.rows,[{order_no:Number(orders[1].order),status:orders[1].status}]);
  }finally{await pool.end();}
  await cli(orders[2]);
  const {grants}=await operation(page,{action:'state'});
  const grant=grants.find(g=>g.purpose===purpose);
  const {entries}=await operation(page,{action:'history',id:grant.id});
  const queries=entries.filter(entry=>entry.operation==='query');
  assert.equal(queries.length,3);
  assert.equal(new Set(queries.map(entry=>entry.session?.id)).size,3);
  const records=orders.map(order=>{
    const query=queries.find(q=>q.params[0]===order.order);
    assert.equal(query.sql,sql);
    assert.equal(query.session.application,order.client);
    assert.ok(query.session.connected>0 && query.session.connected<=query.started);
    return {...order,sessionId:query.session.id,queryRef:query.id};
  });
  assert.equal(executions(psql,remote),3);
  psql(remote,"UPDATE ops.archive_orders SET status='回查前已更新'");
  await button(manager,'关闭').click();
  return {records,version,grantId:grant.id};
}

export async function verify(page,psql,remote,{records,version,grantId}){
  await mkdir(dir,{recursive:true});
  assert.equal(executions(psql,remote),3);
  await button(page,'临时授权总览').click();
  await button(page.getByRole('dialog',{name:'临时授权总览'}),purpose).click();
  const detail=page.getByRole('dialog',{name:'授权详情'});
  await detail.getByText('0 个连接').waitFor();
  const filter=detail.getByRole('combobox',{name:'按客户端会话筛选'});
  assert.equal(await filter.locator('option').count(),4);
  for(const record of records){
    const {client,order,status,sessionId}=record;
    const option=filter.locator('option').filter({hasText:client+' · '+sessionId.slice(0,8)});
    assert.equal(await option.getAttribute('value'),sessionId);
    await filter.selectOption(sessionId);
    const queries=detail.getByRole('article').filter({hasText:/查询 #\d+ ·/});
    assert.equal(await queries.count(),1);
    await queries.getByText(sql,{exact:true}).waitFor();
    await queries.getByText('参数 '+JSON.stringify([order]),{exact:true}).waitFor();
    await button(queries,'查看留档结果').click();
    const result=queries.getByRole('table',{name:'留档结果'});
    await result.getByRole('cell',{name:status,exact:true}).waitFor();
    assert.deepEqual(await result.getByRole('columnheader').allTextContents(),['order_no','status']);
    assert.deepEqual(await result.getByRole('cell').allTextContents(),[order,status]);
    await detail.screenshot({path:path.join(dir,'order-'+order+'.png')});
  }
  await filter.selectOption('');
  assert.equal(await detail.getByRole('article').filter({hasText:/查询 #\d+ ·/}).count(),3);
  assert.equal(executions(psql,remote),3);
  const {entries}=await operation(page,{action:'history',id:grantId});
  assert.equal(entries.filter(e=>e.operation==='query').length,3);
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({version,sql,records,serverCalls:{before:0,afterQueries:3,
    afterRestart:3,afterViewingArchives:3},currentStatus:'回查前已更新'},null,2)+'\n');
  await button(detail,'关闭').click();
  console.log('PASS: external session history survives restart, same-name sessions isolated, original bound parameters and rows restored without SQL replay.');
}
