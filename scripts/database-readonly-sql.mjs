import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export function seed(psql,id,leader){
  const counts=leader==='payments'?[5,2]:[1,7];
  psql(id,`CREATE TABLE ops.service_runs(service text, status text, started_at timestamptz);
    INSERT INTO ops.service_runs
    SELECT service,'failed',now()-interval '15 minutes'
    FROM (VALUES ('payments',${counts[0]}),('worker',${counts[1]})) d(service,n),generate_series(1,n);
    INSERT INTO ops.service_runs SELECT 'old-worker','failed',now()-interval '2 hours' FROM generate_series(1,20);
    INSERT INTO ops.service_runs SELECT 'healthy','passed',now() FROM generate_series(1,20);
    GRANT SELECT,UPDATE ON ops.service_runs TO browser;`);
}
export const ranking=`SELECT service, count(*) AS failures
FROM ops.service_runs
WHERE status = 'failed' AND started_at >= now() - interval '1 hour'
GROUP BY service
ORDER BY failures DESC, service;`;
export async function verifySql(page,psql,local,remote){
  const shots=path.resolve(process.env.REI_SQL_SHOTS??'docs/plans/assets/database-postgres/sql');
  await mkdir(shots,{recursive:true});
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const result=page.getByRole('table',{name:'SQL 查询结果'});
  const screenshot=name=>page.locator('.db-page').screenshot({path:path.join(shots,name+'.png')});
  const open=async name=>{
    await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByRole('button',{name:'SQL 查询',exact:true}).click();
    await editor.waitFor();
  };
  const run=async sql=>{await editor.fill(sql);await editor.press('Meta+Enter');};
  const rows=()=>result.locator('tbody tr').allTextContents();
  const localName='本机开发库',remoteName='远端预发布库';
  for(const [name,expected,draft] of [[localName,['payments5','worker2'],'-- 本机草稿'],[remoteName,['worker7','payments1'],'-- 远端草稿']]){
    await open(name);assert.equal(await editor.inputValue(),'');assert.equal(await result.count(),0);
    await run(ranking);await page.getByText('返回 2 行',{exact:true}).waitFor();assert.deepEqual(await rows(),expected);
    await screenshot(name===localName?'local':'remote');
    await editor.fill(ranking+'\n'+draft);
  }
  await open(localName);assert.equal(await editor.inputValue(),ranking+'\n-- 本机草稿');assert.equal(await result.count(),0);
  await open(remoteName);assert.equal(await editor.inputValue(),ranking+'\n-- 远端草稿');assert.equal(await result.count(),0);

  const snapshot=id=>psql(id,"SELECT service,status,started_at FROM ops.service_runs ORDER BY 1,2,3");
  const before=[snapshot(local),snapshot(remote)];
  assert.equal(psql(remote,"SELECT has_table_privilege('browser','ops.service_runs','UPDATE')"),'t');
  await run("UPDATE ops.service_runs SET status = 'passed' WHERE service = 'worker';");
  await page.getByText('UPDATE 已执行 · 影响 7 行').waitFor();
  assert.equal(psql(remote,"SELECT count(*) FROM ops.service_runs WHERE service='worker' AND status='passed'"),'7');
  await screenshot('manual-update');
  const after=snapshot(remote);
  await run('DELETE FROM ops.service_runs');
  await page.getByRole('alert').filter({hasText:/permission denied/i}).waitFor();
  await editor.fill("COMMIT; UPDATE ops.service_runs SET status = 'passed';");
  await editor.press('Meta+a');await editor.press('Meta+Enter');
  await page.getByRole('alert').filter({hasText:/事务控制|syntax|multiple/i}).waitFor();
  assert.deepEqual([snapshot(local),snapshot(remote)],[before[0],after]);

  psql(remote,'GRANT CREATE ON SCHEMA ops TO browser');
  await run('CREATE TABLE ops.editor_check (id integer UNIQUE DEFERRABLE INITIALLY DEFERRED)');
  await page.getByText('CREATE 已执行',{exact:true}).waitFor();
  await run('INSERT INTO ops.editor_check SELECT n FROM generate_series(1,121) n RETURNING id');
  await page.getByText('仅显示前 100 行',{exact:true}).waitFor();
  assert.equal(psql(remote,'SELECT count(*) FROM ops.editor_check'),'121');
  await run('INSERT INTO ops.editor_check VALUES (1)');
  await page.getByRole('alert').filter({hasText:/duplicate key/i}).waitFor();
  assert.equal(psql(remote,'SELECT count(*) FROM ops.editor_check'),'121');
  psql(remote,"ALTER ROLE browser SET default_transaction_read_only='on'");
  await run('UPDATE ops.editor_check SET id=200 WHERE id=121');
  await page.getByRole('alert').filter({hasText:'25006'}).waitFor();
  psql(remote,'ALTER ROLE browser RESET default_transaction_read_only');
  await run('DROP TABLE ops.editor_check');
  await page.getByText('DROP 已执行',{exact:true}).waitFor();
  const slow='SELECT pg_sleep(15)';
  await run(slow);
  let pid='';
  for(let n=0;n<50 && !pid;n++){
    pid=psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel SQL' AND state='active' AND query='SELECT pg_sleep(15)'");
    if(!pid)await delay(100);
  }
  assert.match(pid,/^\d+$/);
  await page.getByRole('button',{name:'取消查询'}).click();
  await page.getByText('查询已取消',{exact:true}).waitFor({timeout:5000});
  assert.equal(psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+pid),'0');
  await page.getByLabel('最多返回').selectOption('50');
  await run('SELECT n FROM generate_series(1, 200) AS n;');
  await page.getByText('仅显示前 50 行',{exact:true}).waitFor();const limited=await rows();
  assert.equal(limited.length,50);assert.equal(limited[0],'1');assert.equal(limited.at(-1),'50');
  await run("SELECT CASE WHEN n=2 THEN repeat('好',400000) ELSE 'ok' END AS sample FROM generate_series(1,3) n");
  await page.getByText(/仅显示前 1 行.*预览大小上限/).waitFor();assert.deepEqual(await rows(),['ok']);
  await run("SELECT repeat('x',600000) AS sample FROM generate_series(1,8)");
  await page.getByText(/仅显示前 6 行.*预览大小上限/).waitFor();
  assert.equal(await result.locator('tbody tr').count(),6);
  await run('SELECT 1 AS empty WHERE false;');
  await page.getByText('返回 0 行',{exact:true}).waitFor();assert.equal(await result.getByRole('columnheader').innerText(),'empty');
  await run(slow);
  const activeRemote=()=>psql(remote,"SELECT count(*) FROM pg_stat_activity WHERE application_name='reiPanel SQL' AND state='active' AND query='SELECT pg_sleep(15)'");
  for(let n=0;n<30 && activeRemote()==='0';n++)await delay(100);
  assert.equal(activeRemote(),'1');
  await open(localName);
  assert.equal(await editor.inputValue(),ranking+'\n-- 本机草稿');assert.equal(await result.count(),0);
  for(let n=0;n<30 && activeRemote()!=='0';n++)await delay(100);
  assert.equal(activeRemote(),'0');
  await run(ranking);await page.getByText('返回 2 行',{exact:true}).waitFor();assert.deepEqual(await rows(),['payments5','worker2']);
  console.log('PASS: same SQL, local payments=5 vs SSH worker=7; drafts isolated; authorized UPDATE committed only remotely, DELETE denied; remote backend '+pid+' cancelled; 50/200 rows; empty result columns');
}
