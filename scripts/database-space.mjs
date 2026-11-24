import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifySpace(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/space');
  await mkdir(shots,{recursive:true});
  const name='ops.request_events',large='request_events_payload_idx';
  for(const db of [local,remote]){
    psql(db,`CREATE TABLE ops.request_events(id integer PRIMARY KEY, payload text NOT NULL) WITH (autovacuum_enabled=false);
      INSERT INTO ops.request_events SELECT i,md5(i::text) FROM generate_series(1,150000) i;
      CREATE TABLE ops.archive WITH (autovacuum_enabled=false) AS SELECT * FROM ops.request_events;
      INSERT INTO ops.archive SELECT * FROM ops.request_events WHERE id<=95000;
      CREATE TABLE ops.internal_only(id integer);
      GRANT SELECT ON ops.request_events,ops.archive TO browser;`);
  }
  const sizes=db=>psql(db,`SELECT pg_table_size('${name}'),pg_indexes_size('${name}'),pg_total_relation_size('${name}')`).split('|');
  const indexList=db=>JSON.parse(psql(db,`SELECT json_agg(json_build_object('name',indexrelid::regclass::text,
    'bytes',pg_total_relation_size(indexrelid)::text,'definition',pg_get_indexdef(indexrelid)) ORDER BY pg_total_relation_size(indexrelid) DESC)
    FROM pg_index WHERE indrelid='${name}'::regclass`));
  const byteText=n=>BigInt(n).toLocaleString('zh-CN')+' B';
  const baseline=sizes(local);assert.deepEqual(sizes(remote),baseline);
  const panel=page.getByRole('region',{name:'表与索引空间占用排行'});
  const rank=panel.getByRole('table',{name:'空间占用排行'});
  const select=name=>rank.getByRole('button',{name,exact:true});
  const row=()=>rank.getByRole('row').filter({has:page.getByRole('button',{name,exact:true})});
  const detail=panel.getByRole('region',{name:name+' 的索引',exact:true});
  const switchTo=async name=>{
    await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
  };
  const checkSizes=async expected=>{
    await select(name).waitFor();
    assert.deepEqual(await row().locator('td[title]').evaluateAll(cells=>cells.map(c=>c.title)),expected.map(byteText));
  };
  const checkDetails=async db=>{
    const entries=indexList(db);
    await detail.locator('pre').first().waitFor();
    assert.deepEqual(await detail.locator('pre').allTextContents(),entries.map(i=>i.definition));
    assert.deepEqual(await detail.locator('header strong').allTextContents(),entries.map(i=>i.name.replace('ops.','')));
    assert.deepEqual(await detail.locator('header span').allTextContents(),entries.map(i=>byteText(i.bytes)));
  };
  await switchTo('本机开发库');
  await page.getByRole('button',{name:'空间占用',exact:true}).click();
  await checkSizes(baseline);assert.equal(await select('ops.internal_only').count(),0);
  await select('ops.archive').click();await panel.getByText('此表没有索引。').waitFor();
  await switchTo('远端预发布库');await checkSizes(baseline);
  assert.equal(await rank.getByRole('button').first().innerText(),'ops.archive');
  await select(name).click();await checkDetails(remote);
  psql(remote,`CREATE INDEX ${large} ON ${name} (payload) INCLUDE (id)`);
  const updated=sizes(remote);
  assert.equal(updated[0],baseline[0]);
  const indexBytes=psql(remote,`SELECT pg_relation_size('ops.${large}')`);
  assert.equal(BigInt(updated[2])-BigInt(baseline[2]),BigInt(indexBytes));
  await checkSizes(baseline);
  await panel.getByRole('button',{name:'刷新'}).click();
  await detail.getByText(large,{exact:true}).waitFor();await checkDetails(remote);
  assert.equal(await rank.getByRole('button').first().innerText(),name);await checkSizes(updated);
  await detail.getByText(byteText(indexBytes),{exact:true}).waitFor();
  await page.locator('.db-page').screenshot({path:path.join(shots,'remote.png')});
  await switchTo('本机开发库');await checkSizes(baseline);
  await select(name).click();await checkDetails(local);
  assert.deepEqual(sizes(local),baseline);assert.equal(await detail.getByText(large,{exact:true}).count(),0);
  await page.locator('.db-page').screenshot({path:path.join(shots,'local.png')});
  await page.getByRole('button',{name:'表浏览',exact:true}).click();
  console.log('PASS: table data/indexes/total (bytes), local before and after='+baseline.join('/')+
    ', SSH after refresh='+updated.join('/')+', SSH-only index='+indexBytes+
    '; rank changed 2 → 1, definitions and bytes match PostgreSQL, no-index and privilege filtering verified');
}
