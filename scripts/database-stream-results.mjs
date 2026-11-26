import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from 'pg';
import Cursor from 'pg-cursor';

const cli=promisify(execFile);
const sql='SELECT id FROM ops.batch_orders ORDER BY id';
const purpose='批量读取订单';
const dir=path.resolve('docs/plans/assets/database-stream-results');
const button=(node,name)=>node.getByRole('button',{name,exact:true});
const op=(page,operation)=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
const sequence=(start,count)=>Array.from({length:count},(_,i)=>i+start);
function stats(psql,remote){
  return psql(remote,`SELECT calls,rows FROM pg_stat_statements
    WHERE query LIKE 'SELECT "id" FROM "ops"."batch_orders" ORDER BY %'`);
}

export async function record(app,page,psql,remote){
  psql(remote,`REVOKE SELECT ON public.pg_stat_statements,public.pg_stat_statements_info FROM PUBLIC;
    CREATE TABLE ops.batch_orders(id integer PRIMARY KEY);
    INSERT INTO ops.batch_orders SELECT generate_series(1,2500);
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.batch_orders TO browser WITH GRANT OPTION`);
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'创建临时连接').click();
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  await form.getByLabel('用途').fill(purpose);
  await form.getByLabel('ops.batch_orders',{exact:true}).check();
  await button(form,'签发只读连接').click();
  await button(manager,'复制只读连接串').click();
  const uri=await app.evaluate(({clipboard})=>clipboard.readText());
  const url=new URL(uri);
  const {stdout}=await cli(process.env.REI_PSQL??'psql',['-XAtqw','-v','ON_ERROR_STOP=1','-c',sql],{
    env:{...process.env,PGHOST:url.hostname,PGPORT:url.port,PGUSER:url.username,PGPASSWORD:url.password,
      PGDATABASE:'inventory',PGSSLMODE:'disable',PGAPPNAME:'psql'},timeout:15000});
  assert.deepEqual(stdout.trim().split('\n').map(Number),sequence(1,2500));
  const first=stats(psql,remote);assert.equal(first,'1|2500');
  const client=new Client({connectionString:uri,application_name:'订单游标'});
  await client.connect();
  try{
    const cursor=client.query(new Cursor(sql));
    for(let page=0;page<3;page++){
      const rows=await cursor.read(200);
      assert.deepEqual(rows.map(r=>r.id),sequence(1+page*200,200));
    }
    await cursor.close();
    assert.deepEqual((await client.query('SELECT id FROM ops.batch_orders WHERE id=$1',[2499])).rows,[{id:2499}]);
  }finally{await client.end();}
  const second=stats(psql,remote);assert.equal(second,'2|3100');
  const {grants}=await op(page,{action:'state'});
  assert.equal(grants.length,1);
  const grant=grants[0].id;
  const {entries}=await op(page,{action:'history',id:grant});
  const queries=entries.filter(e=>e.operation==='query');
  assert.equal(queries.length,3);
  const partial=queries.find(e=>e.outcome==='cancelled'),complete=queries.find(e=>e.rows===2500);
  assert.equal(partial.rows,600);assert.equal(complete.outcome,'success');
  assert.equal(partial.session.id,queries.find(e=>e.rows===1).session.id);
  await button(manager,'关闭').click();
  return {grant,partial:partial.id,complete:complete.id,first,second};
}

export async function verify(page,psql,remote,record){
  await mkdir(dir,{recursive:true});
  await page.setViewportSize({width:1280,height:1240});
  for(const [id,total] of [[record.complete,2500],[record.partial,600]]){
    const rows=[];
    for(let offset=0;offset<total;offset+=100){
      const {result}=await op(page,{action:'result',id,offset});
      assert.equal(result.total,total);assert.equal(result.offset,offset);
      rows.push(...result.rows.map(row=>Number(row[0])));
    }
    assert.deepEqual(rows,sequence(1,total));
  }
  await button(page,'临时授权总览').click();
  await button(page.getByRole('dialog',{name:'临时授权总览'}),purpose).click();
  const detail=page.getByRole('dialog',{name:'授权详情'});
  const partial=detail.getByRole('article').filter({has:page.getByText('已取消 · 600 行',{exact:true})});
  await button(partial,'查看留档结果').click();
  for(let start=101;start<=501;start+=100){
    await button(partial,'下一页').click();
    await partial.getByText(start+'–'+(start+99)+' / 600 行',{exact:true}).waitFor();
  }
  const table=partial.getByRole('table',{name:'留档结果'});
  await table.getByRole('cell',{name:'600',exact:true}).scrollIntoViewIfNeeded();
  await partial.evaluate(el=>el.scrollIntoView({block:'center'}));
  await detail.screenshot({path:path.join(dir,'cursor-600.png')});
  assert.equal(await button(partial,'下一页').isDisabled(),true);
  const complete=detail.getByRole('article').filter({has:page.getByText('2500 行',{exact:true})});
  await button(complete,'查看留档结果').click();
  await complete.getByText('1–100 / 2500 行',{exact:true}).waitFor();
  await complete.evaluate(el=>el.scrollIntoView({block:'center'}));
  await detail.screenshot({path:path.join(dir,'psql-2500.png')});
  assert.equal(stats(psql,remote),record.second);
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({sql,psql:{rows:2500,first:1,last:2500},cursor:{
    batchSizes:[200,200,200],first:1,last:600,outcome:'cancelled',sameSessionLookup:2499},approvedGrants:1,
    postgresCallsAndRows:[record.first,record.second],afterRestartAndArchiveReview:stats(psql,remote),archivePageSize:100},null,2)+'\n');
  await button(detail,'关闭').click();
}
