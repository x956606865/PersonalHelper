import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifySqlTabs(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/sql-tabs');
  await mkdir(shots,{recursive:true});
  psql(remote,`CREATE TABLE ops.request_log(service text, failed boolean);
    INSERT INTO ops.request_log SELECT 'service-'||lpad(i::text,2,'0'),true
      FROM generate_series(1,80) i, LATERAL generate_series(1,i) j;
    GRANT SELECT ON ops.request_log TO browser`);
  const ranking=`SELECT service, count(*) AS failed_requests
FROM ops.request_log
WHERE failed
GROUP BY service
ORDER BY failed_requests DESC, service;`;
  const draft=ranking+'\n-- 下次排查时缩小时间范围';
  const slow='SELECT pg_sleep(90) AS detail_wait';
  const detailSql='SELECT current_database() AS detail_database';
  const probeSql='SELECT current_user AS concurrent_user';
  const count=(container,fragment)=>Number(psql(container,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND query LIKE '%${fragment}%'`));
  const slowPid=()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel SQL'
    AND state='active' AND query='${slow}'`);
  const button=name=>page.getByRole('button',{name,exact:true});
  const panel=page.getByRole('tabpanel');
  const tab=name=>page.getByRole('tab',{name,exact:true});
  const editor=panel.getByRole('textbox',{name:'SQL 草稿'});
  const table=panel.getByRole('table',{name:'SQL 查询结果'});
  const rename=async name=>{
    await button('重命名查询标签').click();
    const field=page.getByRole('textbox',{name:'查询标签名称'});
    await field.fill(name);await field.press('Enter');
    await tab(name).waitFor();
  };
  const shoot=async name=>{
    const module=page.locator('.db-page');
    await module.evaluate(el=>{el.scrollTop=0;});
    await module.screenshot({path:path.join(shots,name+'.png')});
  };
  await button('SQL 查询').click();await rename('失败排行');
  await editor.fill(ranking);await editor.press('Meta+Enter');
  await panel.getByText('返回 80 行',{exact:true}).waitFor();
  const rows=table.locator('tbody tr');
  const original=await rows.allTextContents();
  assert.equal(original.length,80);
  assert.deepEqual(await rows.first().locator('td').allTextContents(),['service-80','80']);
  await editor.fill(draft);
  const scroll=panel.locator('.db-scroll');
  const top=await scroll.evaluate(el=>{el.scrollTop=612;return el.scrollTop;});
  assert.ok(top>0);assert.equal(count(remote,'AS failed_requests'),1);
  await button('新建查询标签').click();await rename('请求明细');
  assert.equal(await editor.inputValue(),'');assert.equal(await table.count(),0);
  await editor.fill(slow);await editor.press('Meta+Enter');
  let pid='';
  for(let n=0;n<60 && !pid;n++){pid=slowPid();if(!pid)await delay(100);}
  assert.match(pid,/^\d+$/);
  await tab('失败排行').click();
  assert.equal(await editor.inputValue(),draft);
  assert.deepEqual(await rows.allTextContents(),original);
  assert.equal(await scroll.evaluate(el=>el.scrollTop),top);
  assert.equal(count(remote,'AS failed_requests'),1);assert.equal(slowPid(),pid);
  await shoot('ranking');

  // A third tab can complete a query while the slow backend is still running.
  await button('新建查询标签').click();
  await editor.fill(probeSql);await editor.press('Meta+Enter');
  await table.getByRole('cell',{name:'browser',exact:true}).waitFor();
  assert.equal(count(remote,'AS concurrent_user'),1);assert.equal(slowPid(),pid);
  await button('关闭查询标签').click();
  await page.getByRole('tab',{name:/请求明细/}).click();
  assert.equal(await editor.inputValue(),slow);
  await button('取消查询').click();await panel.getByText('查询已取消',{exact:true}).waitFor();
  assert.equal(slowPid(),'');assert.equal(count(remote,'AS failed_requests'),1);
  await shoot('cancelled');
  await tab('失败排行').click();
  assert.equal(await editor.inputValue(),draft);assert.deepEqual(await rows.allTextContents(),original);
  assert.equal(await scroll.evaluate(el=>el.scrollTop),top);
  await tab('请求明细').click();await editor.fill(detailSql);
  await tab('请求明细').focus();await page.keyboard.press('ArrowLeft');
  assert.equal(await tab('失败排行').evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('ArrowRight');await page.keyboard.press('Meta+Enter');
  await table.getByRole('cell',{name:'inventory',exact:true}).waitFor();
  assert.deepEqual([count(remote,'AS failed_requests'),count(remote,'AS detail_database')],[1,1]);
  assert.deepEqual([count(local,'AS failed_requests'),count(local,'AS detail_database')],[0,0]);
  await button('执行历史').click();
  const history=page.getByRole('table',{name:'SQL 执行记录'}).locator('tbody tr');
  await history.filter({hasText:'detail_wait'}).getByText('已取消',{exact:true}).waitFor();
  assert.equal(await history.filter({hasText:'已取消'}).count(),1);
  await page.keyboard.press('Escape');await button('表浏览').click();
  console.log(`PASS: SSH inventory rank 80 rows, draft and scrollTop=${top} retained; detail PID=${pid} ran concurrently with a third query and was the only cancellation. Remote rank/detail calls=1/1, local=0/0.`);
}
