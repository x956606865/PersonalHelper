import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const shots=path.resolve('docs/plans/assets/database-postgres/history');
const targets=['本机开发库','远端预发布库'];
const query=marker=>`  SELECT '${marker}' AS history_marker, origin
FROM ops."Service checks"
WHERE id = 1;\n`;
const slow="SELECT pg_sleep(30) /* REMOTE slow */";
const invalid='SELECT missing_history_column /* REMOTE invalid */';
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const editor=page=>page.getByRole('textbox',{name:'SQL 草稿'});
const result=page=>page.getByRole('table',{name:'SQL 查询结果'});
async function openSql(page,target){
  await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:target,exact:true}).click();
  await page.getByRole('heading',{name:target,exact:true}).waitFor();
  await button(page,'SQL 查询').click();
}
export async function recordHistory(page,psql,remote){
  for(const [i,marker] of ['LOCAL','REMOTE'].entries()){
    await openSql(page,targets[i]);await editor(page).fill(query(marker));
    await button(page,'查看计划').click();await page.getByRole('table',{name:'计划节点'}).waitFor();
    await editor(page).press('Meta+Enter');
    await result(page).getByRole('columnheader',{name:'history_marker'}).waitFor();
    assert.deepEqual(await result(page).locator('tbody td').allTextContents(),[marker,marker]);
  }
  await editor(page).fill(invalid);await editor(page).press('Meta+Enter');
  await page.getByRole('alert').filter({hasText:'missing_history_column'}).waitFor();
  await editor(page).fill(slow);await editor(page).press('Meta+Enter');
  let pid='';
  for(let i=0;i<50 && !pid;i++){
    pid=psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel SQL' AND state='active' AND query='${slow}'`);
    if(!pid)await delay(100);
  }
  assert.match(pid,/^\d+$/);await button(page,'取消查询').click();await page.getByText('查询已取消',{exact:true}).waitFor();
  assert.equal(psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+pid),'0');
}
export async function verifyHistory(page,psql,local,remote){
  await mkdir(shots,{recursive:true});
  const counts=()=>[local,remote].map(id=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND query ILIKE '%AS history_marker, origin%'`)));
  const dialog=page.getByRole('dialog',{name:'SQL 执行历史'});
  const rows=dialog.getByRole('table',{name:'SQL 执行记录'}).locator('tbody tr');
  const preview=dialog.getByRole('region',{name:'SQL 原文预览'}).locator('pre');
  const open=async target=>{
    await openSql(page,target);await button(page,'执行历史').click();
    await dialog.getByText(target+' · inventory',{exact:true}).waitFor();await rows.first().waitFor();
  };
  assert.deepEqual(counts(),[1,1]);
  await open(targets[0]);assert.equal(await rows.count(),1);await rows.first().getByRole('button').click();
  assert.equal(await preview.textContent(),query('LOCAL'));assert.equal(await rows.first().locator('td').last().innerText(),'成功');
  await dialog.screenshot({path:path.join(shots,'local.png')});await page.keyboard.press('Escape');
  await open(targets[1]);assert.equal(await rows.count(),3);
  assert.deepEqual(await rows.locator('td:last-child').allTextContents(),['已取消','失败','成功']);
  assert.ok((await rows.locator('td:nth-child(3)').allTextContents()).every(s=>/^\d+(?:\.\d+)? (?:ms|s)$/.test(s)));
  assert.equal(await rows.filter({hasText:'LOCAL'}).count(),0);
  await rows.first().getByRole('button').click();assert.equal(await preview.textContent(),slow);
  await dialog.screenshot({path:path.join(shots,'remote.png')});
  const find=dialog.getByRole('searchbox',{name:'搜索 SQL 原文'}),from=dialog.getByLabel('起始时间'),until=dialog.getByLabel('结束时间');
  await find.fill('local');await dialog.getByText('没有符合条件的执行记录。').waitFor();
  await find.fill('remote\' as history_marker');await rows.first().waitFor();assert.equal(await rows.count(),1);
  const minute=await rows.first().locator('time').evaluate(el=>{
    const date=new Date(el.dateTime);
    return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
  });
  await from.fill('2099-01-01T00:00');await dialog.getByText('没有符合条件的执行记录。').waitFor();
  await from.fill('');await until.fill('2000-01-01T00:00');await dialog.getByText('没有符合条件的执行记录。').waitFor();
  await from.fill(minute);await until.fill(minute);
  await rows.first().getByRole('button').click();assert.equal(await preview.textContent(),query('REMOTE'));
  await dialog.getByRole('button',{name:'填入草稿'}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(await editor(page).inputValue(),query('REMOTE'));assert.equal(await result(page).count(),0);
  assert.deepEqual(counts(),[1,1]);
  await editor(page).press('Meta+Enter');await result(page).waitFor();
  assert.deepEqual(await result(page).locator('tbody td').allTextContents(),['REMOTE','REMOTE']);
  assert.deepEqual(counts(),[1,2]);
  await button(page,'执行历史').click();await rows.first().waitFor();assert.equal(await rows.count(),4);
  await page.keyboard.press('Escape');await button(page,'表浏览').click();
  console.log('PASS: after packaged relaunch local=1 successful record; SSH=success, failure, cancelled. Local minute bounds, SQL search and exact multiline fill verified; server calls 1/1 → 1/1 → 1/2.');
}
