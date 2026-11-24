import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyExplain(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/explain');
  await mkdir(shots,{recursive:true});
  const query=`SELECT sum(duration_ms) AS total_ms
FROM ops.request_log
WHERE request_key = 74618;`;
  for(const id of [local,remote]){
    psql(id,`CREATE TABLE ops.request_log AS
      SELECT i AS request_key, i%1000 AS duration_ms FROM generate_series(1,120000) i;
      GRANT SELECT ON ops.request_log TO browser;`);
    if(id===remote)psql(id,'CREATE INDEX request_log_key_idx ON ops.request_log (request_key)');
    psql(id,'ANALYZE ops.request_log');
  }
  const counts=()=>[local,remote].map(id=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND query ILIKE '%SELECT sum(duration_ms)%FROM ops.request_log%'`)));
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const plan=page.getByRole('region',{name:'预计执行计划'});
  const result=page.getByRole('table',{name:'SQL 查询结果'});
  const explain=page.getByRole('button',{name:'查看计划',exact:true});
  const open=async name=>{
    await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByRole('button',{name:'SQL 查询',exact:true}).click();await editor.waitFor();
    assert.equal(await plan.count(),0);
  };
  assert.deepEqual(counts(),[0,0]);
  for(const [name,scan,index,shot] of [
    ['本机开发库','Seq Scan','—','local'],['远端预发布库','Index Scan','request_log_key_idx','remote'],
  ]){
    await open(name);await editor.fill(query);await explain.click();await plan.waitFor();
    const rows=plan.locator('tbody tr');
    const scanCells=await rows.nth(1).getByRole('cell').allTextContents();
    assert.equal(await rows.count(),2);assert.match(await rows.first().innerText(),/Aggregate/);
    assert.deepEqual(scanCells,['↳ '+scan,'ops.request_log',index,'1']);
    assert.equal(await editor.inputValue(),query);assert.equal(await result.count(),0);
    assert.deepEqual(counts(),[0,0]);await page.locator('.db-page').screenshot({path:path.join(shots,shot+'.png')});
  }
  const parameterized=query.replace('74618','$1');
  await editor.fill(parameterized);await explain.click();
  const parameters=page.getByRole('form',{name:'计划参数'});
  await parameters.getByRole('textbox',{name:'$1 示例值'}).fill('74618');
  await parameters.getByRole('button',{name:'生成计划'}).click();
  await plan.getByRole('cell',{name:'request_log_key_idx',exact:true}).waitFor();
  assert.equal(await editor.inputValue(),parameterized);assert.deepEqual(counts(),[0,0]);
  await editor.fill(query+' SELECT 2;');await editor.press('Meta+a');assert.equal(await plan.count(),0);await explain.click();
  await page.getByRole('alert').waitFor();assert.deepEqual(counts(),[0,0]);
  await editor.fill(query);await editor.press('Meta+Enter');await result.waitFor();
  assert.equal(await result.locator('tbody td').innerText(),'618');
  assert.deepEqual(counts(),[0,1],psql(remote,"SELECT calls,query FROM pg_stat_statements WHERE userid='browser'::regrole AND query ILIKE '%request_log%'"));
  await page.getByRole('button',{name:'表浏览',exact:true}).click();
  console.log('PASS: same draft, local Aggregate → Seq Scan, SSH Aggregate → Index Scan on request_log_key_idx, estimated rows 1; explain 0/0 calls, explicit run 0/1, result 618');
}
