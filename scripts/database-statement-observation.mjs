import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyObservation(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/observation');
  await mkdir(shots,{recursive:true});
  for(const id of [local,remote])psql(id,`CREATE EXTENSION pg_stat_statements;
    CREATE TABLE ops.order_events(id int); CREATE TABLE ops.stock_snapshot(id int);
    INSERT INTO ops.order_events VALUES (1); INSERT INTO ops.stock_snapshot VALUES (1);
    GRANT SELECT ON ops.order_events,ops.stock_snapshot TO browser`);
  const a='SELECT count(*) FROM ops.order_events, pg_sleep(0.23);';
  const b=seconds=>'SELECT count(*) FROM ops.stock_snapshot, pg_sleep('+seconds+');';
  const run=(id,sql,n)=>psql(id,'SET ROLE browser; '+Array(n).fill(sql).join('\n'));
  run(remote,a,6);run(remote,b(0.002),2);
  // The baseline must include B even though it falls outside the cumulative top 50.
  const filler=Array.from({length:52},(_,i)=>'SELECT '+Array(i+1).fill('1').join(',')+' FROM pg_sleep(0.012);');
  psql(remote,'SET ROLE browser; '+filler.join('\n'));
  const metrics=(id,table)=>JSON.parse(psql(id,`SELECT json_build_object('calls',calls,'total',total_exec_time)
    FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND userid='browser'::regrole
    AND query LIKE 'SELECT count(*) FROM ops.${table}, pg_sleep%'`));
  const before=metrics(remote,'stock_snapshot'),history=metrics(remote,'order_events');
  const panel=page.getByRole('region',{name:'SQL 耗时排行',exact:true});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const switchTo=name=>page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
  const table=panel.getByRole('table'),rows=table.locator('tbody tr');
  const shot=name=>page.locator('.db-page').screenshot({path:path.join(shots,name+'.png')});
  await page.getByRole('button',{name:'SQL 耗时排行',exact:true}).click();
  await rows.first().getByRole('button',{name:/ops.order_events/}).waitFor();
  assert.equal(await rows.count(),50);assert.equal(await rows.filter({hasText:'ops.stock_snapshot'}).count(),0);
  await shot('cumulative');
  await button('开始观测').click();await panel.getByText(/观测中 ·/).waitFor();
  run(remote,b(0.15),3);
  await switchTo('本机开发库');await button('开始观测').waitFor();run(local,b(0.18),5);
  run(local,'SELECT pg_sleep(0.07) AS local_only_probe;',3);
  await switchTo('远端预发布库');await panel.getByText(/观测中 ·/).waitFor();await button('结束观测').click();
  await panel.getByText(/区间排行 ·/).waitFor();await rows.first().getByRole('button',{name:/ops.stock_snapshot/}).waitFor();
  const after=metrics(remote,'stock_snapshot'),expected=after.total-before.total;
  const cells=await rows.first().locator('td').allTextContents();
  assert.equal(cells[2],'3');assert.equal(after.calls-before.calls,3);
  const millis=v=>v.endsWith(' ms')?parseFloat(v):1000*parseFloat(v);
  assert.ok(Math.abs(millis(cells[3])-expected)<(expected>=1000?5.1:0.01));
  assert.ok(Math.abs(millis(cells[4])-expected/3)<0.01);
  assert.equal(await rows.filter({hasText:/order_events|local_only_probe/}).count(),0);
  assert.deepEqual(metrics(remote,'order_events'),history);assert.equal(history.calls,6);
  assert.equal(after.calls,5);assert.equal(metrics(local,'stock_snapshot').calls,5);
  await shot('interval');
  await button('查看累计排行').click();await rows.first().getByRole('button',{name:/ops.order_events/}).waitFor();
  assert.equal(await rows.first().locator('td').nth(2).innerText(),'6');
  await page.getByRole('button',{name:'表浏览',exact:true}).click();
  console.log('PASS: A first cumulatively (6); SSH B entered interval rank 1 from outside baseline top 50: '+cells.slice(2).join(', ')+
    '; remote cumulative B=5, local B=5 excluded; switched connections while observing; counts and interval mean verified against server counters');
}
