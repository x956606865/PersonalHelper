import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';

export function seedComparison(psql,id){
  psql(id,`CREATE TABLE ops.deployments (id integer PRIMARY KEY, status text DEFAULT 'queued' NOT NULL,
    CONSTRAINT valid_status CHECK (status <> ''));
    GRANT SELECT ON ops.deployments TO browser`);
}
export async function verifyComparison(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/table-compare');
  await mkdir(shots,{recursive:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('本机开发库').click();await button('deployments').dblclick();
  await button('DDL 与索引').click();await button('对比表结构').click();
  const dialog=page.getByRole('dialog',{name:'对比表结构'});
  const left=dialog.getByRole('region',{name:'当前连接',exact:true});
  const right=dialog.getByRole('region',{name:'对比连接',exact:true});
  await dialog.getByLabel('选择对比连接').selectOption({label:'远端预发布库'});
  const equal=dialog.getByText('0 处差异 · 列、约束和索引一致',{exact:true});
  await equal.waitFor();
  await left.getByText('本机开发库',{exact:true}).waitFor();
  for(const side of [left,right])await side.getByText('inventory',{exact:true}).waitFor();
  const time=side=>side.locator('time').getAttribute('datetime');
  const startLeft=await time(left),startRight=await time(right);
  const align=`ALTER TABLE ops.deployments ADD COLUMN region text;
    CREATE INDEX deployments_region_idx ON ops.deployments(region);
    ALTER TABLE ops.deployments ALTER COLUMN status SET DEFAULT 'ready'`;
  psql(remote,align);
  await button('刷新对比连接').click();
  await dialog.getByText('3 处差异',{exact:true}).waitFor();
  const column=dialog.getByRole('region',{name:'列差异'}),index=dialog.getByRole('region',{name:'索引差异'});
  assert.deepEqual(await column.locator('header code').allTextContents(),['region','status']);
  assert.deepEqual(await column.locator('pre').allTextContents(),['—','region text',"status text DEFAULT 'queued'::text NOT NULL","status text DEFAULT 'ready'::text NOT NULL"]);
  assert.deepEqual(await index.locator('header code').allTextContents(),['deployments_region_idx']);
  assert.equal(await index.locator('pre').first().innerText(),'—');
  assert.match(await index.locator('pre').last().innerText(),/ON ops.deployments USING btree \(region\)/);
  assert.equal(await dialog.getByRole('region',{name:'约束差异'}).count(),0);
  assert.equal(await time(left),startLeft);const heldRight=await time(right);assert.notEqual(heldRight,startRight);
  await dialog.screenshot({path:path.join(shots,'differences.png')});

  const structureReads=id=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND (query LIKE '%pg_get_partkeydef(r.oid)%' OR query LIKE '%string_agg(row(k,id,sub,v)%')`));
  const remoteBefore=structureReads(remote),localBefore=structureReads(local);assert.ok(remoteBefore>0);
  await delay(13000); // Longer than the source browser's 12-second polling interval.
  assert.equal(structureReads(local),localBefore);assert.equal(structureReads(remote),remoteBefore);
  psql(local,align);await button('刷新当前连接').click();await equal.waitFor();
  assert.equal(await dialog.locator('.db-compare-change').count(),0);
  assert.notEqual(await time(left),startLeft);assert.equal(await time(right),heldRight);
  assert.equal(structureReads(remote),remoteBefore);
  await dialog.screenshot({path:path.join(shots,'aligned.png')});
  // Verify the constraint group independently after the three-change scenario.
  psql(remote,`ALTER TABLE ops.deployments DROP CONSTRAINT valid_status,
    ADD CONSTRAINT valid_status CHECK (length(status)>1)`);
  await button('刷新对比连接').click();await dialog.getByText('1 处差异',{exact:true}).waitFor();
  const constraint=dialog.getByRole('region',{name:'约束差异'});
  assert.deepEqual(await constraint.locator('header code').allTextContents(),['valid_status']);
  assert.match(await constraint.locator('pre').last().innerText(),/length\(status\)/);
  await button('关闭对比').click();
  console.log('PASS: 3 differences (region, status default, index) → 0 after local-only refresh; SSH catalog queries stayed at '+remoteBefore+'; both snapshots held for 13s; same-name CHECK change counted once');
}
