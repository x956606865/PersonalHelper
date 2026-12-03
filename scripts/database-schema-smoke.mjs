import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const shots=path.resolve('docs/plans/assets/database-postgres/schema-cache');
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const ddl=page=>page.getByRole('region',{name:'DDL 与索引'});
export async function verifyLive(page,psql,local,remote){
  await mkdir(shots,{recursive:true});
  for(const [id,marker] of [[local,'local'],[remote,'remote']]){
    psql(id,`CREATE TABLE ops.deployments (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      healthy boolean DEFAULT true NOT NULL, details jsonb, CONSTRAINT has_details CHECK (details IS NOT NULL));
      CREATE INDEX deployments_${marker}_idx ON ops.deployments(healthy) WHERE healthy;
      GRANT SELECT ON ops.deployments TO browser;
      INSERT INTO ops.deployments(details) VALUES ('{"env":"${marker}","attempt":9223372036854775807}');`);
  }
  // No UI action until the externally created table appears.
  await button(page,'deployments').dblclick({timeout:30000});
  await page.getByRole('cell',{name:'是',exact:true}).waitFor();
  await page.locator('.db-json summary').click();assert.match(await page.locator('.db-json pre').innerText(),/"env": "remote"/);
  await button(page,'列结构').click();await page.getByLabel('healthy 显示方式').selectOption('text');
  await button(page,'数据').click();await page.getByRole('cell',{name:'true',exact:true}).waitFor();
  await button(page,'DDL 与索引').click();
  await ddl(page).getByText(/CREATE INDEX deployments_remote_idx/).waitFor();
  assert.match(await ddl(page).innerText(),/GENERATED ALWAYS AS IDENTITY/);
  assert.match(await ddl(page).innerText(),/has_details/);
  psql(remote,'ALTER TABLE ops.deployments ADD COLUMN region text DEFAULT \'east\'; DROP INDEX ops.deployments_remote_idx; CREATE INDEX deployments_region_idx ON ops.deployments(region)');
  await ddl(page).getByText(/CREATE INDEX deployments_region_idx/).waitFor({timeout:30000});
  assert.match(await ddl(page).innerText(),/region text DEFAULT/);
  assert.doesNotMatch(await ddl(page).innerText(),/deployments_remote_idx/);
  await page.locator('.db-page').screenshot({path:path.join(shots,'remote.png')});
  await button(page,'本机开发库').click();await button(page,'deployments').dblclick();await button(page,'DDL 与索引').click();
  assert.match(await ddl(page).innerText(),/deployments_local_idx/);
  assert.doesNotMatch(await ddl(page).innerText(),/region text/);
  psql(local,'ALTER TABLE ops.deployments ADD COLUMN local_note text');
  await button(page,'刷新 Schema 结构').click();await ddl(page).getByText(/local_note text/).waitFor();
  await button(page,'数据').click();await page.getByRole('cell',{name:'是',exact:true}).waitFor();
  console.log('PASS: CREATE TABLE, ALTER TABLE, DROP/CREATE INDEX from a second session; manual refresh, local/SSH isolation, JSON expansion and field overrides');
}
export async function verifyRestart(page){
  await button(page,'deployments').dblclick();
  await page.getByRole('cell',{name:'true',exact:true}).waitFor();
  await page.locator('.db-json summary').click();await page.locator('.db-json pre').waitFor();
  assert.match(await page.locator('.db-json pre').innerText(),/9223372036854775807/);
  await page.locator('.db-page').screenshot({path:path.join(shots,'fields.png')});
}
export async function verifyOffline(page){
  const schemas=page.getByLabel('缓存的 Schema');
  await schemas.selectOption('ops');await button(page,'deployments').click();
  await ddl(page).getByText(/CREATE INDEX deployments_region_idx/).waitFor();
  assert.equal(await page.getByRole('table',{name:'数据预览'}).count(),0);
  await page.locator('.db-page').screenshot({path:path.join(shots,'offline.png')});
  console.log('PASS: persisted display preferences, offline SSH snapshot shows the correct DDL and index after relaunch and tunnel loss');
}
