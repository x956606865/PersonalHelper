import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {ranking} from './database-readonly-sql.mjs';

const title='近一小时失败排行';
const shots=path.resolve('docs/plans/assets/database-postgres/saved-sql');
async function openSql(page,connection){
  await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:connection,exact:true}).click();
  await page.getByRole('heading',{name:connection,exact:true}).waitFor();
  await page.getByRole('button',{name:'SQL 查询',exact:true}).click();
}
export async function saveRanking(page){
  await mkdir(shots,{recursive:true});
  await openSql(page,'远端预发布库');
  await page.getByRole('textbox',{name:'SQL 草稿'}).fill(ranking);
  await page.getByRole('button',{name:'存为常用 SQL'}).click();
  const dialog=page.getByRole('dialog',{name:'存为常用 SQL'});
  await dialog.getByLabel('名称',{exact:true}).fill(title);
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await dialog.waitFor({state:'detached'});
}
export async function verifyRanking(page,psql,local,remote){
  const calls=id=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
    AND query ILIKE '%FROM ops.service_runs%' AND query ILIKE '%GROUP BY service%'`));
  const counts=()=>[calls(local),calls(remote)];
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const dialog=page.getByRole('dialog',{name:'常用 SQL',exact:true});
  const find=dialog.getByRole('searchbox',{name:'搜索常用 SQL'});
  const entry=dialog.getByRole('button',{name:'填入 '+title,exact:true});
  const library=page.getByRole('button',{name:'常用 SQL',exact:true});
  const result=page.getByRole('table',{name:'SQL 查询结果'});
  await openSql(page,'本机开发库');await library.click();await find.fill('失败排行');
  await dialog.getByText('当前连接和库还没有常用 SQL。').waitFor();assert.equal(await entry.count(),0);
  await dialog.getByRole('button',{name:'关闭'}).click();
  await openSql(page,'远端预发布库');await library.click();
  await find.fill('失败排行');await entry.waitFor();
  await find.fill('not-in-this-query');await dialog.getByText('没有匹配的 SQL。').waitFor();
  await find.fill('OPS.SERVICE_RUNS');await entry.waitFor();
  await page.screenshot({path:path.join(shots,'search.png')});
  await entry.click();assert.equal(await editor.inputValue(),ranking);
  await editor.fill(ranking.replace('1 hour','3 hours'));assert.equal(await result.count(),0);
  assert.deepEqual(counts(),[0,0]);
  await editor.press('Meta+Enter');await page.getByText('返回 3 行',{exact:true}).waitFor();
  assert.deepEqual(await result.locator('tbody tr').allTextContents(),['old-worker20','worker7','payments1']);
  assert.deepEqual(counts(),[0,1]);
  await page.locator('.db-page').screenshot({path:path.join(shots,'three-hours.png')});
  await library.click();await entry.click();assert.equal(await editor.inputValue(),ranking);
  assert.deepEqual(counts(),[0,1]);
  await page.getByRole('button',{name:'表浏览',exact:true}).click();
  console.log('PASS: saved SQL survived quit and relaunch, hidden from local inventory, found by name and SQL; before execution local=0 remote=0; after command-enter local=0 remote=1, original one-hour SQL retained');
}
