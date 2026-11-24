import assert from 'node:assert/strict';
import {mkdir,readFile,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chooseDestination,readCsv} from './database-csv-export.mjs';

export async function verifyFullCsv(app,page,psql,local,remote,root){
  const shots=path.resolve('docs/plans/assets/database-postgres/full-csv');
  await mkdir(shots,{recursive:true});
  psql(remote,`CREATE TABLE ops.full_events (id integer PRIMARY KEY);
    INSERT INTO ops.full_events SELECT generate_series(1,2507);
    CREATE TABLE ops.export_pause (enabled boolean);
    INSERT INTO ops.export_pause VALUES(false);
    GRANT SELECT ON ops.full_events,ops.export_pause TO browser`);
  const source=`SELECT id AS "序号", '事件,' || id || chr(10) || '"重试"' AS "说明",
  CASE WHEN id = 1500 AND (SELECT enabled FROM ops.export_pause)
       THEN pg_sleep(45)::text ELSE '' END AS "等待"
FROM ops.full_events ORDER BY id`;
  const draft='SELECT current_database() AS full_export_draft';
  const counts=(id,fragment)=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND query LIKE '%${fragment}%'`));
  const button=name=>page.getByRole('button',{name,exact:true});
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const table=page.getByRole('table',{name:'SQL 查询结果'});
  const full=button('重跑原查询并导出全部…');
  const tmpFiles=async()=> (await readdir(root)).filter(file=>file.startsWith('.reipanel-'));
  const filename='全部事件.csv',file=path.join(root,filename);

  await button('SQL 查询').click();await button('重命名查询标签').click();
  const name=page.getByRole('textbox',{name:'查询标签名称'});
  await name.fill('全部事件');await name.press('Enter');
  await page.getByLabel('最多返回').selectOption('500');
  await editor.fill(source);await editor.press('Meta+Enter');
  await button('导出这 500 行').waitFor();await editor.fill(draft);
  const baseline=counts(remote,'FROM ops.full_events');
  psql(remote,'INSERT INTO ops.full_events VALUES(2508)');
  await chooseDestination(app,'',filename);await full.click();
  await full.click({trial:true});
  assert.equal(counts(remote,'FROM ops.full_events'),baseline);
  await assert.rejects(stat(file),{code:'ENOENT'});

  const expected=Array.from({length:2508},(_,i)=>[String(i+1),'事件,'+(i+1)+'\n"重试"','']);
  const header=['序号','说明','等待'];

  await chooseDestination(app,file,filename);await full.click();
  await page.getByText('已导出全部 2508 行',{exact:true}).waitFor();
  assert.deepEqual(readCsv(file),[header,...expected]);
  const original=await readFile(file);
  assert.equal(await table.locator('tbody tr').count(),500);
  assert.equal(await editor.inputValue(),draft);
  assert.equal(counts(remote,'FROM ops.full_events'),baseline+1);
  assert.equal(counts(local,'FROM ops.full_events'),0);assert.equal(counts(remote,'AS full_export_draft'),0);
  await page.locator('.db-page').evaluate(el=>{el.scrollTop=0;});
  await page.locator('.db-page').screenshot({path:path.join(shots,'completed.png')});

  const snapshotFile=path.join(root,'preview.csv');
  await chooseDestination(app,snapshotFile,filename);await button('导出这 500 行').click();
  await page.getByText('已导出 500 行',{exact:true}).waitFor();
  assert.deepEqual(readCsv(snapshotFile),[header,...expected.slice(0,500)]);
  assert.equal(counts(remote,'FROM ops.full_events'),baseline+1);

  // Stall the second fetch, after the first batch has reached disk.
  psql(remote,'UPDATE ops.export_pause SET enabled=true');
  await chooseDestination(app,file,filename);await full.click();
  let pid='';
  for(let i=0;i<60 && !pid;i++){
    pid=psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel SQL' AND wait_event='PgSleep' AND query LIKE '%FROM ops.full_events%'");
    if(!pid)await delay(100);
  }
  assert.match(pid,/^\d+$/);
  const temp=await tmpFiles();assert.equal(temp.length,1);
  assert.equal(readCsv(path.join(root,temp[0])).length,1001);
  await page.locator('.db-page').screenshot({path:path.join(shots,'running.png')});
  await button('取消导出').click();await page.getByText('全量导出已取消',{exact:true}).waitFor();
  assert.deepEqual(await tmpFiles(),[]);assert.deepEqual(await readFile(file),original);
  assert.equal(psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+pid),'0');
  assert.equal(await editor.inputValue(),draft);
  for(const size of [1000,0]){
    await editor.fill('SELECT generate_series(1,'+size+') AS id');await editor.press('Meta+Enter');
    await table.getByRole('columnheader',{name:'id',exact:true}).waitFor();
    const output=path.join(root,'edge-'+size+'.csv');
    await chooseDestination(app,output,filename);await full.click();
    await page.getByText('已导出全部 '+size+' 行',{exact:true}).waitFor();
    assert.deepEqual(readCsv(output),[['id'],...Array.from({length:size},(_,i)=>[String(i+1)])]);
  }
  await button('表浏览').click();
  console.log(`PASS: SSH preview 500, full CSV 2508 rows verified in order; original SQL completed calls ${baseline} → ${baseline+1}, local 0, edited draft 0. Cancellation after 1000 rows released backend ${pid} and preserved the previous file byte-for-byte.`);
}
